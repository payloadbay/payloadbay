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
	current_period_end_date: string;
	updated_at: string;
	metadata: Record<string, string>;
};

type Checkout = {
	id: string;
	product: string;
	units: number;
	status: string;
	order?: { status: string };
};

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
		checkouts: Map<string, Checkout>;
		/** By key. */
		licenses: Map<string, License>;
		addLicense: (key: string, product: string, change?: Partial<License>) => License;
		calls: { path: string; body: Record<string, unknown> }[];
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
	const checkouts = new Map<string, Checkout>();
	const licenses = new Map<string, License>();
	const calls: { path: string; body: Record<string, unknown> }[] = [];
	const products = { starter: "prod_starter", business: "prod_business" };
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
		if (url.pathname.startsWith("/v1/products/")) return reply(200, { price: { prod_starter: 1900, prod_events_starter: 300, prod_events_business: 200 }[url.pathname.split("/").at(-1)!] ?? 7900, currency: "EUR", tax_mode: "exclusive" });
		if (url.pathname === "/v1/checkouts") {
			if (request.method === "GET") {
				const checkout = checkouts.get(url.searchParams.get("checkout_id")!);

				return checkout ? reply(200, checkout) : reply(404, {});
			}

			const id = "ch_" + (checkouts.size + 1);
			checkouts.set(id, {
				id,
				product: body.product_id,
				units: body.units ?? 1,
				status: "pending",
			});

			return reply(200, { id, checkout_url: "https://checkout.creem.test/" + id });
		}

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
		eventPacks: { starter: "prod_events_starter", business: "prod_events_business" },
		supportEmail: "support@example.test",
	};

	try {
		await run({
			billing,
			subscriptions,
			checkouts,
			licenses,
			calls,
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
					current_period_end_date: periodEnd.toISOString(),
					updated_at: new Date((clock += 1000)).toISOString(),
					metadata: organizationId ? { organizationId } : {},
				};
				subscriptions.set(id, remote);

				return remote;
			},
			event(id, type = "subscription.active") {
				const body = JSON.stringify({ id: "evt_1", eventType: type, object: type.startsWith("subscription.") || checkouts.has(id) ? { id } : { id: "ch_1", subscription: { id } } });

				return { body, signature: createHmac("sha256", billing.webhookSecret).update(body).digest("hex") };
			},
		});
	} finally {
		server.closeAllConnections();
		server.close();
	}
}
