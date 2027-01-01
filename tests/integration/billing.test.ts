import test from "node:test";
import assert from "node:assert/strict";
import type { Pool, PoolClient } from "pg";
import { billingCommand, type BillingCommand } from "../../packages/contracts/src/billing.ts";
import { rolePermissions } from "../../packages/domain/src/authorization.ts";
import { readBilling, receiveBillingEvent, reconcileBilling, runBillingCommand } from "../../packages/domain/src/billing.ts";
import { bootstrapOwner } from "../../packages/domain/src/bootstrap.ts";
import { readBillingConfig } from "../../packages/domain/src/config.ts";
import { provisionCustomerOrganization } from "../../packages/domain/src/onboarding.ts";
import { admissionRefusal, admissionUsedUp, resolveOrganizationPolicy, setOrganizationPolicy } from "../../packages/domain/src/organization-policy.ts";
import { archiveResource, createResource } from "../../packages/domain/src/resources.ts";
import { transaction } from "../../packages/domain/src/db.ts";
import { readOrganizationUsage, recordUsage } from "../../packages/domain/src/usage.ts";
import { startBillingProducer } from "../../apps/worker/src/billing.ts";
import { authFixture, identity, setupSecret } from "../helpers/auth-fixtures.ts";
import { fakeCreem } from "../helpers/fake-creem.ts";
import { nextFixture } from "../helpers/next-fixture.ts";

type Creem = Parameters<Parameters<typeof fakeCreem>[0]>[0];

const owner = { userId: "owner" };

type Shop = {
	pool: Pool;
	db: PoolClient;
	creem: Creem;
	organizationId: string;
	installationId: string;
	command: (command: BillingCommand) => Promise<{ url?: string }>;
	plan: () => Promise<string | null>;
};

async function shop(run: (f: Shop) => Promise<void>) {
	await fakeCreem((creem) =>
		authFixture(async ({ pool, db }) => {
			await identity(db, "owner");
			const { organizationId, installationId } = await bootstrapOwner(pool, { userId: "owner", providedSecret: setupSecret, expectedSecret: setupSecret });
			await run({
				pool,
				db,
				creem,
				organizationId,
				installationId,
				command: (command) => runBillingCommand(pool, creem.billing, "https://app.example.test", owner, organizationId, command),
				plan: async () => (await resolveOrganizationPolicy(pool, organizationId)).plan?.id ?? null,
			});
		}),
	);
}

const deliver = (pool: Pool, creem: Creem, id: string, type?: string) => {
	const { body, signature } = creem.event(id, type);

	return receiveBillingEvent(pool, creem.billing, Buffer.from(body), signature);
};

test("BI01 billing is off without a key, refuses half a configuration and picks the host from the key", () => {
	assert.equal(readBillingConfig({ CREEM_WEBHOOK_SECRET: "fixture-webhook-secret" }), undefined);
	assert.throws(() => readBillingConfig({ CREEM_API_KEY: "creem_test_x" }), { code: "configuration_required" });
	const complete = {
		CREEM_API_KEY: "creem_test_x",
		CREEM_WEBHOOK_SECRET: "fixture-webhook-secret",
		CREEM_PRODUCT_STARTER: "prod_a",
		CREEM_PRODUCT_BUSINESS: "prod_b",
		PAYLOADBAY_SUPPORT_EMAIL: "support@example.test",
	};
	assert.equal(readBillingConfig(complete)?.apiUrl, "https://test-api.creem.io");
	assert.equal(readBillingConfig({ ...complete, CREEM_API_KEY: "creem_x" })?.apiUrl, "https://api.creem.io");
	assert.throws(() => readBillingConfig({ ...complete, CREEM_PRODUCT_BUSINESS: "prod_a" }), { code: "configuration_required" });
	assert.equal(billingCommand.safeParse({ action: "checkout", plan: "enterprise" }).success, false);
	assert.equal(billingCommand.safeParse({ action: "cancel", subscriptionId: "../products" }).success, false);
});

test("BI02 a signed event gives the plan, and a wrong signature or a foreign product changes nothing", async () => {
	await shop(async ({ pool, db, creem, organizationId, plan }) => {
		creem.add("sub_1", { organizationId });
		const { body, signature } = creem.event("sub_1");
		for (const wrong of [null, "", "00", signature.replace(/^./, (digit) => (digit === "0" ? "1" : "0"))]) await assert.rejects(receiveBillingEvent(pool, creem.billing, Buffer.from(body), wrong), { code: "invalid_signature", status: 401 });
		await assert.rejects(receiveBillingEvent(pool, creem.billing, Buffer.from(body + " "), signature), { code: "invalid_signature" });
		assert.equal(await plan(), null);

		creem.add("sub_license", { organizationId, plan: "prod_self_hosted" });
		creem.add("sub_foreign", { organizationId: "11111111-1111-4111-8111-111111111111" });
		creem.add("sub_bare", {});
		for (const id of ["sub_license", "sub_foreign", "sub_bare", "sub_missing"]) assert.deepEqual(await deliver(pool, creem, id), { handled: false });
		assert.equal(await plan(), null);

		assert.deepEqual(await deliver(pool, creem, "sub_1", "checkout.completed"), { handled: true });
		assert.deepEqual(await deliver(pool, creem, "sub_1"), { handled: true });
		assert.equal(await plan(), "starter");
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.audit WHERE operation='organization.policy.updated' AND actor='system:billing'")).rows[0].n, 1, "a repeated event changes nothing");
	});
});

test("BI03 the provider's current answer counts, a failed lookup is retried and an ended subscription leads to Free", async () => {
	await shop(async ({ pool, db, creem, organizationId, plan }) => {
		const remote = creem.add("sub_1", { organizationId, plan: "business" });
		creem.down(true);
		await assert.rejects(deliver(pool, creem, "sub_1"), { code: "billing_unavailable", status: 503 });
		creem.down(false);
		await deliver(pool, creem, "sub_1");
		assert.equal(await plan(), "business");

		const old = { ...remote };
		creem.touch(remote, { status: "past_due" });
		await deliver(pool, creem, "sub_1", "subscription.past_due");
		assert.equal(await plan(), "business", "the payment is still being retried");
		creem.touch(remote, { status: "canceled" });
		await deliver(pool, creem, "sub_1", "subscription.canceled");
		assert.equal(await plan(), "free");

		creem.subscriptions.set("sub_1", old);
		await deliver(pool, creem, "sub_1", "subscription.active");
		assert.equal(await plan(), "free", "an older answer never wins");
		assert.equal((await db.query("SELECT status FROM payloadbay.organization_subscription")).rows[0].status, "canceled");
	});
});

test("BI04 only an owner in the dashboard can buy, and an organization never gets two subscriptions", async () => {
	await shop(async ({ pool, db, creem, organizationId, installationId, command, plan }) => {
		await identity(db, "admin");
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'admin')", [installationId]);
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('admin','organization',$1,'admin',$2)", [organizationId, rolePermissions.admin]);
		const buy = { action: "checkout", plan: "starter" } as const;
		await assert.rejects(runBillingCommand(pool, creem.billing, "https://app.example.test", { userId: "admin" }, organizationId, buy), { code: "forbidden" });
		await assert.rejects(readBilling(pool, creem.billing, { userId: "admin" }, organizationId), { code: "forbidden" });
		const token = { id: "11111111-1111-4111-8111-111111111111", scope: { type: "organization" as const, id: organizationId }, permissions: rolePermissions.owner };
		await assert.rejects(runBillingCommand(pool, creem.billing, "https://app.example.test", { userId: "owner", token }, organizationId, buy), { code: "forbidden" });
		await assert.rejects(runBillingCommand(pool, undefined, "https://app.example.test", owner, organizationId, buy), { code: "billing_disabled" });
		assert.equal(creem.calls.length, 0);

		assert.deepEqual(await command(buy), { url: "https://checkout.creem.test/ch_1" });
		assert.deepEqual(creem.calls[0].body, {
			product_id: "prod_starter",
			success_url: `https://app.example.test/organizations/${organizationId}/billing`,
			customer: { email: "owner@example.test" },
			metadata: { organizationId },
		});
		assert.equal(await plan(), null, "nothing is granted before the payment");

		creem.add("sub_1", { organizationId });
		await command({ action: "refresh", subscriptionId: "sub_1" });
		assert.equal(await plan(), "starter");
		await assert.rejects(command(buy), { code: "subscription_exists" });

		const state = await readBilling(pool, creem.billing, owner, organizationId);
		assert.deepEqual(state.prices.business, {
			amount: 7900,
			currency: "EUR",
			taxIncluded: false,
			extraEvent: 0.002,
		});
		assert.equal(state.subscriptions[0].status, "active");
		assert.equal(state.supportEmail, "support@example.test");
	});
});

test("BI05 an upgrade is charged now, a downgrade keeps what was paid, and going back costs nothing", async () => {
	await shop(async ({ pool, db, creem, organizationId, command, plan }) => {
		creem.add("sub_1", { organizationId });
		await deliver(pool, creem, "sub_1");
		await command({ action: "change", subscriptionId: "sub_1", plan: "business" });
		assert.equal(await plan(), "business");
		await assert.rejects(command({ action: "change", subscriptionId: "sub_1", plan: "business" }), { code: "plan_unchanged" });

		await command({ action: "change", subscriptionId: "sub_1", plan: "starter" });
		assert.equal(await plan(), "business", "already paid until the period ends");
		assert.equal((await readBilling(pool, creem.billing, owner, organizationId)).subscriptions[0].kept?.plan, "business");
		await command({ action: "change", subscriptionId: "sub_1", plan: "business" });
		assert.equal((await readBilling(pool, creem.billing, owner, organizationId)).subscriptions[0].kept, null);

		await command({ action: "change", subscriptionId: "sub_1", plan: "starter" });
		await db.query("UPDATE payloadbay.organization_subscription SET kept_until=clock_timestamp()-interval '1 second'");
		await reconcileBilling(pool, creem.billing);
		assert.equal(await plan(), "starter");
		assert.deepEqual(
			creem.calls.map((call) => call.body.update_behavior),
			["proration-charge-immediately", "proration-none", "proration-none", "proration-none"],
		);
	});
});

test("BI06 a cancellation waits for the period end and can be withdrawn; changes wait for an open payment", async () => {
	await shop(async ({ pool, creem, organizationId, command, plan }) => {
		const remote = creem.add("sub_1", { organizationId });
		await deliver(pool, creem, "sub_1");
		await assert.rejects(archiveResource(pool, owner, { type: "organization", id: organizationId }), { code: "subscription_active" });
		await command({ action: "cancel", subscriptionId: "sub_1" });
		assert.deepEqual(creem.calls.at(-1)?.body, { mode: "scheduled", onExecute: "cancel" });
		assert.equal(await plan(), "starter");
		await assert.rejects(command({ action: "change", subscriptionId: "sub_1", plan: "business" }), { code: "cancellation_scheduled" });
		await command({ action: "resume", subscriptionId: "sub_1" });
		assert.equal((await readBilling(pool, creem.billing, owner, organizationId)).subscriptions[0].status, "active");

		creem.touch(remote, { status: "past_due" });
		await assert.rejects(command({ action: "change", subscriptionId: "sub_1", plan: "business" }), { code: "payment_due" });
		creem.touch(remote, { status: "canceled" });
		await assert.rejects(command({ action: "resume", subscriptionId: "sub_1" }), { code: "subscription_ended" });
		assert.equal(await plan(), "free");
		await archiveResource(pool, owner, { type: "organization", id: organizationId });
	});
});

test("BI07 only the payer opens the portal, and another organization's subscription stays out of reach", async () => {
	await shop(async ({ pool, creem, organizationId, installationId, command }) => {
		creem.add("sub_1", { organizationId, email: "Owner@example.test" });
		assert.deepEqual(await command({ action: "portal", subscriptionId: "sub_1" }), { url: "https://portal.creem.test/cust_sub_1" });
		creem.add("sub_2", { organizationId, email: "colleague@example.test" });
		await assert.rejects(command({ action: "portal", subscriptionId: "sub_2" }), { code: "other_payer" });

		const other = await createResource(pool, owner, {
			type: "organization",
			parentId: installationId,
			name: "Other",
			slug: "other",
		});
		creem.add("sub_3", { organizationId: other.id });
		await assert.rejects(command({ action: "cancel", subscriptionId: "sub_3" }), { code: "not_found" });
		assert.equal(
			creem.calls.some((call) => call.path.includes("sub_3")),
			false,
		);
	});
});

test("BI08 a lost notification is caught up, one unknown subscription doesn't block the rest, and two changes can't overlap", async () => {
	await shop(async ({ pool, db, creem, organizationId, command, plan }) => {
		const remote = creem.add("sub_1", { organizationId });
		creem.add("sub_gone", { organizationId });
		await deliver(pool, creem, "sub_1");
		await deliver(pool, creem, "sub_gone");
		creem.touch(remote, { status: "canceled" });
		await reconcileBilling(pool, creem.billing);
		assert.equal(await plan(), "starter", "asked only when it is due");
		creem.subscriptions.delete("sub_gone");
		await db.query("UPDATE payloadbay.organization_subscription SET synced_at=clock_timestamp()-interval '2 days'");
		await reconcileBilling(pool, creem.billing);
		assert.equal((await db.query("SELECT status FROM payloadbay.organization_subscription WHERE subscription_id='sub_1'")).rows[0].status, "canceled");
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.organization_subscription WHERE synced_at<clock_timestamp()-interval '1 day'")).rows[0].n, 0);

		await db.query("SELECT pg_advisory_lock(hashtextextended($1,0))", ["billing:" + organizationId]);
		await assert.rejects(command({ action: "refresh", subscriptionId: "sub_1" }), { code: "billing_busy" });
		await db.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", ["billing:" + organizationId]);
	});
});

test("BI09 new organizations start on Free where plans are sold, and a contract is never replaced", async () => {
	await shop(async ({ pool, db, creem, organizationId, installationId, command, plan }) => {
		await identity(db, "customer");
		await db.query("UPDATE payloadbay.installation SET deployment_mode='hosted'");
		const customer = await provisionCustomerOrganization(pool, { userId: "customer", name: "Customer", slug: "customer" }, "organization", { freePlan: true });
		assert.equal((await resolveOrganizationPolicy(pool, customer.organizationId)).plan?.monthlyEvents, 10_000);
		await db.query("UPDATE payloadbay.installation SET deployment_mode='self_hosted'");
		const created = await createResource(pool, owner, {
			type: "organization",
			parentId: installationId,
			name: "Second",
			slug: "second",
			freePlan: true,
		});
		assert.equal((await resolveOrganizationPolicy(pool, created.id)).plan?.id, "free");
		assert.equal(await plan(), null, "existing organizations keep what they have");

		await setOrganizationPolicy(pool, owner, {
			organizationId,
			expectedVersion: 0,
			limits: { workspaces: null, projects: null, admission: null },
			processingConcurrency: 4,
			plan: { id: "enterprise", monthlyEvents: null, retentionDays: 90 },
		});
		await assert.rejects(command({ action: "checkout", plan: "business" }), { code: "plan_by_contract" });
		creem.add("sub_1", { organizationId });
		await deliver(pool, creem, "sub_1");
		assert.equal(await plan(), "enterprise");
	});
});

test("BI10 the running server takes signed events only and says nothing where no plans are sold", async () => {
	await fakeCreem(async (creem) => {
		const { body, signature } = creem.event("sub_missing");

		const post = (url: string, headers: Record<string, string>) => fetch(url + "/api/v1/billing/webhook", { method: "POST", headers, body });

		const environment = {
			CREEM_API_KEY: creem.billing.apiKey,
			CREEM_API_URL: creem.billing.apiUrl,
			CREEM_WEBHOOK_SECRET: creem.billing.webhookSecret,
			CREEM_PRODUCT_STARTER: "prod_starter",
			CREEM_PRODUCT_BUSINESS: "prod_business",
			PAYLOADBAY_SUPPORT_EMAIL: creem.billing.supportEmail,
		};
		await nextFixture(
			async ({ url }) => {
				assert.equal((await post(url, {})).status, 401);
				const accepted = await post(url, { "creem-signature": signature });
				assert.equal(accepted.status, 200);
				assert.deepEqual(await accepted.json(), { handled: false });
				creem.down(true);
				assert.equal((await post(url, { "creem-signature": signature })).status, 503);
				const large = await fetch(url + "/api/v1/billing/webhook", { method: "POST", headers: { "creem-signature": signature }, body: "x".repeat(300_000) });
				assert.equal(large.status, 413);
			},
			{ environment },
		);
		await nextFixture(async ({ url }) => assert.equal((await post(url, { "creem-signature": signature })).status, 404));
	});
});

test("BI11 the worker keeps checking subscriptions, also after a failed round", async (context) => {
	await shop(async ({ pool, db, creem, organizationId, plan }) => {
		const remote = creem.add("sub_1", { organizationId });
		await deliver(pool, creem, "sub_1");
		creem.touch(remote, { status: "canceled" });
		await db.query("UPDATE payloadbay.organization_subscription SET synced_at=clock_timestamp()-interval '2 days'");
		const reported = context.mock.method(console, "error", () => undefined);
		let failures = 1;

		const flaky = new Proxy(pool, {
			get(target, key) {
				if (key === "query" && failures-- > 0) return () => Promise.reject(new Error("connection lost"));
				const value = Reflect.get(target, key);

				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		const producer = startBillingProducer(flaky, creem.billing, 20);
		try {
			for (let attempt = 0; attempt < 100 && (await plan()) !== "free"; attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
		} finally {
			await producer.stop();
		}

		assert.equal(await plan(), "free");
		assert.deepEqual(
			reported.mock.calls.map((call) => call.arguments),
			[["Subscriptions could not be checked"]],
		);
	});
});

test("BI12 an upgrade counts once its payment went through", async () => {
	await shop(async ({ pool, db, creem, organizationId, plan }) => {
		const remote = creem.add("sub_1", { organizationId });
		await deliver(pool, creem, "sub_1");
		creem.touch(remote, { product: { id: creem.billing.products.business }, status: "past_due" });
		await deliver(pool, creem, "sub_1", "subscription.past_due");
		assert.equal(await plan(), "starter", "the bigger plan isn't paid yet");
		await deliver(pool, creem, "sub_1", "subscription.update");
		assert.equal(await plan(), "starter");
		creem.touch(remote, { status: "active" });
		await deliver(pool, creem, "sub_1", "subscription.active");
		assert.equal(await plan(), "business");
		assert.equal((await db.query("SELECT plan FROM payloadbay.organization_subscription")).rows[0].plan, "business");
	});
});

/** Sends one event the way a request does: refused, or stored and counted in one transaction. */
function sender({ pool, organizationId }: Shop) {
	let sent = 0;

	return () =>
		transaction(pool, async (client) => {
			const refusal = await admissionRefusal(client, organizationId);
			if (!refusal) await recordUsage(client, { organizationId, metric: "ingress.accepted", sourceKey: `event-${sent++}` });

			return refusal;
		});
}

const includeEvents = (db: PoolClient, count: number) => db.query("UPDATE payloadbay.organization_policy SET plan=jsonb_set(plan,'{monthlyEvents}',to_jsonb($1::int))", [count]);

const endHour = (db: PoolClient) => db.query("UPDATE payloadbay.organization_extra_usage SET window_start=window_start-interval '2 hours',first_at=first_at-interval '2 hours' WHERE reported_at IS NULL");

test("BI13 events beyond a paid plan are accepted, counted once and reported once the hour is over", async () => {
	await shop(async (f) => {
		const { pool, db, creem, organizationId } = f;
		const remote = creem.add("sub_1", { organizationId });
		await deliver(pool, creem, "sub_1");
		await includeEvents(db, 2);
		const send = sender(f);

		const billed = async () => (await readBilling(pool, creem.billing, owner, organizationId)).subscriptions[0].extraEvents;

		for (let index = 0; index < 2; index++) assert.equal(await send(), null);
		assert.deepEqual(await billed(), { used: 0, since: remote.current_period_start_date, limit: null }, "the plan covers its own events");
		for (let index = 0; index < 3; index++) assert.equal(await send(), null);
		assert.equal(await admissionUsedUp(pool, organizationId), null);
		assert.equal((await billed())?.used, 3);
		assert.equal((await readBilling(pool, creem.billing, owner, organizationId)).prices.business?.extraEvent, 0.002);

		await reconcileBilling(pool, creem.billing);
		assert.equal(creem.usage.size, 0, "the hour isn't over");
		await endHour(db);
		creem.down(true);
		await reconcileBilling(pool, creem.billing);
		creem.down(false);
		await reconcileBilling(pool, creem.billing);
		await reconcileBilling(pool, creem.billing);
		const reports = creem.calls.filter((call) => call.path === "/v1/events/ingest");
		assert.equal(reports.length, 1, "a failed report is repeated, a good one isn't");
		const counted = [...creem.usage.values()];
		assert.equal(
			counted.reduce((sum, event) => sum + event.properties.count, 0),
			3,
		);
		assert.ok(counted.every((event) => event.name === "extra_events" && event.customer_id === "cust_sub_1" && event.properties.subscription_id === "sub_1"));
		assert.equal((await billed())?.used, 3, "what was reported still shows until the paid period ends");

		creem.touch(remote, { current_period_start_date: new Date().toISOString() });
		await deliver(pool, creem, "sub_1");
		assert.equal((await billed())?.used, 0, "a new paid period starts at zero");
	});
});

test("BI14 a customer can limit extra events or turn them off, and an unpaid bill doesn't grow", async () => {
	await shop(async (f) => {
		const { pool, db, creem, organizationId, command } = f;
		const remote = creem.add("sub_1", { organizationId });
		await deliver(pool, creem, "sub_1");
		await includeEvents(db, 1);
		const send = sender(f);

		const limit = (value: number | null) => command({ action: "limit_extra_events", subscriptionId: "sub_1", limit: value });

		const allowed = async () => {
			const now = new Date();

			return (await readOrganizationUsage(pool, owner, organizationId, { from: new Date(now.getTime() - 1000).toISOString(), to: now.toISOString() })).currentMonth.extra;
		};

		await limit(1);
		assert.deepEqual(await allowed(), { limit: "1" });
		for (const expected of [null, null, "organization_plan_limit"]) assert.equal(await send(), expected);
		assert.equal(await admissionUsedUp(pool, organizationId), "organization_plan_limit");
		await deliver(pool, creem, "sub_1");
		assert.deepEqual(await allowed(), { limit: "1" }, "news from the provider keeps the customer's limit");
		await limit(null);
		assert.equal(await send(), null);
		await limit(0);
		assert.equal(await send(), "organization_plan_limit");
		await limit(null);
		creem.touch(remote, { status: "past_due" });
		await deliver(pool, creem, "sub_1", "subscription.past_due");
		assert.equal(await allowed(), null);
		assert.equal(await send(), "organization_plan_limit");
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.audit WHERE operation='billing.extra_events.limited'")).rows[0].n, 4);
		assert.equal(billingCommand.safeParse({ action: "limit_extra_events", subscriptionId: "sub_1", limit: -1 }).success, false);
	});
});

test("BI15 without a price for them extra events are refused", async () => {
	await shop(async (f) => {
		const { pool, db, creem, organizationId } = f;
		creem.extraEventPrices.clear();
		creem.add("sub_1", { organizationId });
		await deliver(pool, creem, "sub_1");
		await includeEvents(db, 1);
		const send = sender(f);
		assert.equal(await send(), null);
		assert.equal(await send(), "organization_plan_limit");
		const state = await readBilling(pool, creem.billing, owner, organizationId);
		assert.equal(state.subscriptions[0].extraEvents, null);
		assert.equal(state.prices.starter?.extraEvent, null);
	});
});

test("BI16 a refused report doesn't hold back other customers, and usage nobody charges is noticed", async (t) => {
	await shop(async ({ pool, db, creem, organizationId }) => {
		for (const id of ["sub_1", "sub_2"]) {
			creem.add(id, { organizationId });
			await deliver(pool, creem, id);
			await db.query("INSERT INTO payloadbay.organization_extra_usage(subscription_id,window_start,first_at,quantity) VALUES($1,clock_timestamp()-interval '3 hours',clock_timestamp()-interval '3 hours',7)", [id]);
		}

		const logged = t.mock.method(console, "error", () => undefined);
		creem.refusedCustomers.add("cust_sub_1");
		await reconcileBilling(pool, creem.billing);
		assert.deepEqual(
			[...creem.usage.values()].map((event) => event.properties.subscription_id),
			["sub_2"],
		);
		creem.refusedCustomers.clear();
		creem.extraEventPrices.clear();
		await reconcileBilling(pool, creem.billing);
		assert.equal(creem.usage.size, 2);
		assert.deepEqual(
			logged.mock.calls.map((call) => call.arguments[0]),
			["Extra events could not be reported to the payment provider", "The payment provider stored extra events but may not charge them. Check the meter and the prices of the products"],
		);
	});
});
