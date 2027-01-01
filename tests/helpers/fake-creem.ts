import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { BillingConfig } from "../../packages/domain/src/config.ts";

type Remote = {
	id: string;
	product: { id: string };
	customer: { id: string; email: string };
	status: string;
	current_period_start_date: string;
	current_period_end_date: string;
	updated_at: string;
	metadata: Record<string, string>;
};

type UsageEvent = {
	name: string;
	event_id: string;
	customer_id: string;
	timestamp: string;
	properties: { count: number; subscription_id: string };
};

const usageEventFields = ["name", "event_id", "customer_id", "timestamp", "properties"];

type License = {
	id: string;
	key: string;
	product_id: string;
	status: string;
	limit: number;
	instances: { id: string; status: string }[];
};

/** A stand-in for the payment provider that keeps subscriptions and licenses in memory and records what it was asked to do. */
export async function fakeCreem(
	run: (creem: {
		billing: BillingConfig;
		subscriptions: Map<string, Remote>;
		/** By key. */
		licenses: Map<string, License>;
		addLicense: (key: string, product: string, change?: Partial<License>) => License;
		calls: { path: string; body: Record<string, unknown> }[];
		/** For one event beyond the plan, by product; empty it to sell none. */
		extraEventPrices: Map<string, number>;
		/** Counted usage by event id, as the provider keeps it. */
		usage: Map<string, UsageEvent>;
		/** Customers whose usage the provider refuses. */
		refusedCustomers: Set<string>;
		add: (
			id: string,
			input: {
				organizationId?: string;
				plan?: string;
				email?: string;
				periodEnd?: Date;
			},
		) => Remote;
		touch: (remote: Remote, change: Partial<Remote>) => void;
		down: (value: boolean) => void;
		event: (id: string, type?: string) => { body: string; signature: string };
	}) => Promise<void>,
) {
	const subscriptions = new Map<string, Remote>();
	const licenses = new Map<string, License>();
	const calls: { path: string; body: Record<string, unknown> }[] = [];
	const products = { starter: "prod_starter", business: "prod_business" };
	const extraEventPrices = new Map([
		[products.starter, 0.003],
		[products.business, 0.002],
	]);
	const usage = new Map<string, UsageEvent>();
	const refusedCustomers = new Set<string>();
	let clock = Date.parse("2026-01-01T00:00:00Z");
	let unreachable = false;
	let instances = 0;

	const describe = ({ instances: used, limit, ...license }: License, instance?: License["instances"][number]) => ({
		...license,
		activation: used.filter((item) => item.status === "active").length,
		activation_limit: limit,
		instance,
	});

	const touch = (remote: Remote, change: Partial<Remote>) => {
		Object.assign(remote, change, { updated_at: new Date((clock += 1000)).toISOString() });
	};

	const server = createServer(async (request, response) => {
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);

		const reply = (status: number, value: unknown) => {
			response.writeHead(status, { "content-type": "application/json" });
			response.end(JSON.stringify(value));
		};

		if (unreachable) return reply(500, {});
		const url = new URL(request.url!, "http://creem.test");
		const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
		if (request.method === "POST") calls.push({ path: url.pathname, body });
		// Applications check their key without an API key.
		const licenseAction = url.pathname.match(/^\/v1\/client\/licenses\/(\w+)$/)?.[1];
		if (licenseAction) {
			const license = licenses.get(body.key);
			if (!license) return reply(404, { message: ["License key not found"] });
			if (licenseAction === "activate") {
				if (license.status !== "active") return reply(400, { message: ["License key is " + license.status] });
				if (license.instances.filter((item) => item.status === "active").length >= license.limit) return reply(400, { message: ["License key activation limit reached"] });
				const added = { id: "lki_" + ++instances, status: "active" };
				license.instances.push(added);

				return reply(200, describe(license, added));
			}

			const instance = license.instances.find((item) => item.id === body.instance_id);
			if (!instance) return reply(404, { message: ["License key instance not found"] });
			if (licenseAction === "deactivate") instance.status = "deactivated";

			return reply(200, describe(license, instance));
		}

		if (request.headers["x-api-key"] !== "creem_test_fixture") return reply(403, {});
		if (url.pathname.startsWith("/v1/products/")) {
			const product = url.pathname.split("/").at(-1)!;
			const extra = extraEventPrices.get(product);

			return reply(200, {
				price: product === products.starter ? 1900 : 7900,
				currency: "EUR",
				tax_mode: "exclusive",
				usage_prices: extra === undefined ? [] : [{ unit_price: extra, free_allowance: 0, settlement_mode: "postpaid" }],
			});
		}

		if (url.pathname === "/v1/events/ingest") {
			const events = body.events as UsageEvent[];
			// Like the provider, one bad event or one unknown field refuses the whole report.
			if (events.some((event) => refusedCustomers.has(event.customer_id) || Object.keys(event).some((field) => !usageEventFields.includes(field)))) return reply(422, {});
			for (const event of events) if (!usage.has(event.event_id)) usage.set(event.event_id, event);

			return reply(202, { accepted: events.length, warnings: events.every((event) => event.name === "extra_events") && extraEventPrices.size ? [] : [{ code: "no_matching_meter" }] });
		}

		if (url.pathname === "/v1/checkouts") return reply(200, { id: "ch_1", checkout_url: "https://checkout.creem.test/ch_1" });
		if (url.pathname === "/v1/customers/billing") return reply(200, { customer_portal_link: "https://portal.creem.test/" + body.customer_id });
		const [, id, action] = url.pathname.match(/^\/v1\/subscriptions\/([^/]+)\/(\w+)$/) ?? [];
		const remote = subscriptions.get(id ?? url.searchParams.get("subscription_id") ?? "");
		if (!remote) return reply(404, {});
		if (action === "upgrade") touch(remote, { product: { id: body.product_id } });
		if (action === "cancel") touch(remote, { status: "scheduled_cancel" });
		if (action === "resume") touch(remote, { status: "active" });

		return reply(200, remote);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const billing: BillingConfig = {
		apiKey: "creem_test_fixture",
		webhookSecret: "fixture-webhook-secret",
		apiUrl: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
		products,
		supportEmail: "support@example.test",
	};

	try {
		await run({
			billing,
			subscriptions,
			licenses,
			calls,
			extraEventPrices,
			usage,
			refusedCustomers,
			touch,
			down: (value) => {
				unreachable = value;
			},
			addLicense(key, product, change) {
				const license: License = {
					id: "lk_" + key.slice(0, 5),
					key,
					product_id: product,
					status: "active",
					limit: 2,
					instances: [],
					...change,
				};
				licenses.set(key, license);

				return license;
			},
			add(id, { organizationId, plan = "starter", email = "owner@example.test", periodEnd = new Date(Date.now() + 20 * 86400000) }) {
				const remote: Remote = {
					id,
					product: { id: plan in products ? products[plan as keyof typeof products] : plan },
					customer: { id: "cust_" + id, email },
					status: "active",
					current_period_start_date: new Date(periodEnd.getTime() - 30 * 86400000).toISOString(),
					current_period_end_date: periodEnd.toISOString(),
					updated_at: new Date((clock += 1000)).toISOString(),
					metadata: organizationId ? { organizationId } : {},
				};
				subscriptions.set(id, remote);

				return remote;
			},
			event(id, type = "subscription.active") {
				const body = JSON.stringify({ id: "evt_1", eventType: type, object: type.startsWith("subscription.") ? { id } : { id: "ch_1", subscription: { id } } });

				return { body, signature: createHmac("sha256", billing.webhookSecret).update(body).digest("hex") };
			},
		});
	} finally {
		server.closeAllConnections();
		server.close();
	}
}
