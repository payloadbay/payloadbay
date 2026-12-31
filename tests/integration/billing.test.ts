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
import { reconcilePlanUsage } from "../../packages/domain/src/plan-notices.ts";
import { archiveResource, createResource } from "../../packages/domain/src/resources.ts";
import { readOrganizationUsage, recordUsage } from "../../packages/domain/src/usage.ts";
import { transaction } from "../../packages/domain/src/db.ts";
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
	assert.equal(readBillingConfig({ ...complete, CREEM_PRODUCT_EVENTS_STARTER: "", CREEM_PRODUCT_EVENTS_BUSINESS: "" })?.eventPacks, undefined);
	assert.throws(() => readBillingConfig({ ...complete, CREEM_PRODUCT_EVENTS_STARTER: "prod_c" }), { code: "configuration_required" });
	assert.deepEqual(readBillingConfig({ ...complete, CREEM_PRODUCT_EVENTS_STARTER: "prod_c", CREEM_PRODUCT_EVENTS_BUSINESS: "prod_d" })?.eventPacks, { starter: "prod_c", business: "prod_d" });
	for (const packs of [0, 1.5, 101]) assert.equal(billingCommand.safeParse({ action: "buy_events", packs }).success, false);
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
		assert.deepEqual(state.prices.business, { amount: 7900, currency: "EUR", taxIncluded: false });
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

const pay = (creem: Creem, id: string) => Object.assign(creem.checkouts.get(id)!, { status: "completed", order: { status: "paid" } });

test("BI13 extra events are priced by plan and added once, only after the provider confirms the payment", async () => {
	await shop(async ({ pool, db, creem, organizationId, installationId, command }) => {
		const extra = async () => (await readBilling(pool, creem.billing, owner, organizationId)).extraEvents;

		await assert.rejects(command({ action: "buy_events", packs: 1 }), { code: "events_unavailable" });
		assert.deepEqual(await extra(), { left: 0, offer: null });
		creem.add("sub_1", { organizationId });
		await deliver(pool, creem, "sub_1");
		assert.deepEqual(await extra(), { left: 0, offer: { price: { amount: 300, currency: "EUR", taxIncluded: false } } });

		assert.deepEqual(await command({ action: "buy_events", packs: 3 }), { url: "https://checkout.creem.test/ch_1" });
		assert.deepEqual(creem.calls.at(-1)?.body, {
			product_id: "prod_events_starter",
			units: 3,
			success_url: `https://app.example.test/organizations/${organizationId}/billing`,
			customer: { email: "owner@example.test" },
			metadata: { organizationId },
		});
		assert.deepEqual(await deliver(pool, creem, "ch_1", "checkout.completed"), { handled: false }, "a signed event alone adds nothing");
		await assert.rejects(command({ action: "confirm_events", checkoutId: "ch_1" }), { code: "payment_pending" });
		creem.checkouts.get("ch_1")!.status = "completed";
		await assert.rejects(command({ action: "confirm_events", checkoutId: "ch_1" }), { code: "payment_pending" }, "a finished checkout without a paid order isn't enough");
		assert.equal((await extra()).left, 0);

		pay(creem, "ch_1");
		creem.checkouts.set("ch_foreign", {
			id: "ch_foreign",
			product: "prod_other",
			units: 5,
			status: "completed",
			order: { status: "paid" },
		});
		assert.deepEqual(await deliver(pool, creem, "ch_foreign", "checkout.completed"), { handled: false });
		await Promise.all([deliver(pool, creem, "ch_1", "checkout.completed"), deliver(pool, creem, "ch_1", "checkout.completed"), command({ action: "confirm_events", checkoutId: "ch_1" })]);
		assert.equal((await extra()).left, 300_000);
		assert.deepEqual((await db.query("SELECT redacted_diff FROM payloadbay.audit WHERE operation='billing.events.added'")).rows, [{ redacted_diff: { events: 300_000 } }]);

		const other = await createResource(pool, owner, {
			type: "organization",
			parentId: installationId,
			name: "Other",
			slug: "other",
		});
		await assert.rejects(runBillingCommand(pool, creem.billing, "https://app.example.test", owner, other.id, { action: "confirm_events", checkoutId: "ch_1" }), { code: "not_found" });

		await command({ action: "change", subscriptionId: "sub_1", plan: "business" });
		assert.equal((await extra()).offer?.price?.amount, 200);
		creem.billing.eventPacks = undefined;
		assert.deepEqual(await extra(), { left: 300_000, offer: null }, "bought events stay when no more are sold");
	});
});

test("BI14 bought events are used after the monthly ones, exactly once each, and keep the notices away", async () => {
	await shop(async ({ pool, db, organizationId }) => {
		await setOrganizationPolicy(pool, owner, {
			organizationId,
			expectedVersion: 0,
			limits: { workspaces: null, projects: null, admission: null },
			processingConcurrency: 4,
			plan: { id: "starter", monthlyEvents: 2, retentionDays: 7 },
		});
		// The older purchase is used first.
		await db.query("INSERT INTO payloadbay.organization_event_pack(checkout_id,organization_id,events,paid_at) VALUES('ch_new',$1,2,now()),('ch_old',$1,1,now()-interval '1 day')", [organizationId]);

		const accept = (key: string, fails = false) =>
			transaction(pool, async (client) => {
				const refusal = await admissionRefusal(client, organizationId);
				if (!refusal) await recordUsage(client, { organizationId, metric: "ingress.accepted", sourceKey: key });
				if (fails) throw new Error("rolled back");

				return refusal;
			});

		const used = async () => (await db.query("SELECT checkout_id,used::int FROM payloadbay.organization_event_pack ORDER BY checkout_id")).rows.map((row) => row.used);

		const usage = async () => {
			const { from, to } = { from: new Date(Date.now() - 3600000).toISOString(), to: new Date().toISOString() };

			return readOrganizationUsage(pool, owner, organizationId, { from, to });
		};

		assert.deepEqual([await accept("a"), await accept("b")], [null, null]);
		assert.deepEqual(await used(), [0, 0]);
		assert.equal(await admissionUsedUp(pool, organizationId), null);
		assert.equal((await reconcilePlanUsage(pool)).length, 0, "two of five events are used");
		await assert.rejects(accept("lost", true), /rolled back/);
		assert.deepEqual(await used(), [0, 0]);
		assert.equal(await accept("c"), null);
		assert.deepEqual(await used(), [0, 1]);
		assert.equal((await usage()).extraEvents, "2");

		const raced = await Promise.all(["d", "e", "f", "g"].map((key) => accept(key)));
		assert.equal(raced.filter((refusal) => refusal === null).length, 2);
		assert.deepEqual(await used(), [2, 1]);
		assert.equal(await admissionUsedUp(pool, organizationId), "organization_plan_limit");
		assert.equal((await usage()).extraEvents, "0");
		assert.equal((await reconcilePlanUsage(pool)).length, 1);
	});
});

test("BI15 a lost payment notice is caught up, and an open checkout is asked about only for a week", async () => {
	await shop(async ({ pool, db, creem, organizationId, command }) => {
		creem.add("sub_1", { organizationId });
		await deliver(pool, creem, "sub_1");
		for (let index = 0; index < 3; index++) await command({ action: "buy_events", packs: 1 });
		pay(creem, "ch_1");
		pay(creem, "ch_3");

		const paid = async () => (await db.query("SELECT checkout_id FROM payloadbay.organization_event_pack WHERE paid_at IS NOT NULL ORDER BY checkout_id")).rows.map((row) => row.checkout_id);

		await reconcileBilling(pool, creem.billing);
		assert.deepEqual(await paid(), [], "asked only when it is due");
		await db.query("UPDATE payloadbay.organization_event_pack SET checked_at=clock_timestamp()-interval '2 hours'");
		await db.query("UPDATE payloadbay.organization_event_pack SET started_at=clock_timestamp()-interval '8 days' WHERE checkout_id='ch_3'");
		await reconcileBilling(pool, creem.billing);
		assert.deepEqual(await paid(), ["ch_1"]);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.organization_event_pack WHERE checkout_id='ch_2' AND checked_at>clock_timestamp()-interval '1 hour'")).rows[0].n, 1);
		await deliver(pool, creem, "ch_3", "checkout.completed");
		assert.deepEqual(await paid(), ["ch_1", "ch_3"], "a late payment still counts");
	});
});
