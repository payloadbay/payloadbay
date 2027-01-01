import { createHmac, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { liveSubscriptionStatuses, paidPlanIds, type BillingCommand, type BillingState, type BillingSubscription, type LiveSubscriptionStatus, type PaidPlanId } from "../../contracts/src/billing.ts";
import { AppError } from "../../contracts/src/errors.ts";
import type { Actor } from "./authorization.ts";
import type { BillingConfig } from "./config.ts";
import { cancelAtPeriodEnd, changeProduct, createCheckout, customerPortal, readPrice, readSubscription, resumeSubscription, type CreemSubscription } from "./creem.ts";
import { transaction } from "./db.ts";
import { extraEventsSince, reportExtraEvents } from "./extra-events.ts";
import { requirePermission } from "./membership.ts";
import { assignPlan, resolveOrganizationPolicy } from "./organization-policy.ts";

type Row = {
	subscription_id: string;
	customer_id: string;
	plan: PaidPlanId;
	status: string;
	current_period_start: Date | null;
	current_period_end: Date | null;
	charges_extra_events: boolean;
	extra_events_limit: string | null;
	kept_plan: PaidPlanId | null;
	kept_until: Date | null;
};

const rank = (plan: PaidPlanId) => paidPlanIds.indexOf(plan);

const isLive = (status: string): status is LiveSubscriptionStatus => (liveSubscriptionStatuses as readonly string[]).includes(status);

async function subscriptions(db: Pool | PoolClient, organizationId: string) {
	return (await db.query<Row>("SELECT subscription_id,customer_id,plan,status,current_period_start,current_period_end,charges_extra_events,extra_events_limit,kept_plan,kept_until FROM payloadbay.organization_subscription WHERE organization_id=$1 ORDER BY current_period_end DESC NULLS LAST,subscription_id", [organizationId])).rows;
}

/** The higher plan someone already paid for, for as long as it was paid. */
function keptPlan(row: Row) {
	if (!row.kept_plan || !row.kept_until || row.kept_until.getTime() <= Date.now() || rank(row.kept_plan) <= rank(row.plan)) return null;

	return { plan: row.kept_plan, until: row.kept_until.toISOString() };
}

/** Sets the plan the organization's subscriptions pay for. Without any subscription record the plan is not ours to change. */
async function settlePlan(db: PoolClient, organizationId: string) {
	const rows = await subscriptions(db, organizationId);
	if (!rows.length) return;
	const paid = rows.filter((row) => isLive(row.status)).map((row) => keptPlan(row)?.plan ?? row.plan);
	await assignPlan(db, organizationId, paid.sort((a, b) => rank(b) - rank(a))[0] ?? "free");
}

/** Stores what the provider says. False when it isn't one of our hosted subscriptions, such as a self-hosted license. */
async function store(pool: Pool, billing: BillingConfig, remote: CreemSubscription) {
	const product = paidPlanIds.find((id) => billing.products[id] === remote.productId);
	const price = product && (await readPrice(billing, product));
	// Unknown while the provider can't be asked for the product; then the last answer stays.
	const chargesExtra = price ? price.extraEvent !== null : null;

	return transaction(pool, async (db) => {
		const known = (await db.query<{ organization_id: string; plan: PaidPlanId }>("SELECT organization_id,plan FROM payloadbay.organization_subscription WHERE subscription_id=$1", [remote.id])).rows[0];
		const organizationId = known?.organization_id ?? remote.organizationId;
		const reported = product ?? known?.plan;
		if (!organizationId || !reported) return false;
		// An upgrade counts once it is paid. While its payment is open, the smaller plan that was paid for stays.
		const plan = remote.status === "past_due" && known && rank(reported) > rank(known.plan) ? known.plan : reported;
		if (!(await db.query("SELECT id FROM payloadbay.organization WHERE id=$1 FOR UPDATE", [organizationId])).rowCount) return false;
		// Two answers can arrive in the wrong order; the older one must not win.
		await db.query(
			`INSERT INTO payloadbay.organization_subscription AS s(subscription_id,organization_id,customer_id,plan,status,current_period_end,remote_updated_at,current_period_start,charges_extra_events) VALUES($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9,false))
 ON CONFLICT(subscription_id) DO UPDATE SET customer_id=EXCLUDED.customer_id,plan=EXCLUDED.plan,status=EXCLUDED.status,current_period_end=EXCLUDED.current_period_end,remote_updated_at=EXCLUDED.remote_updated_at,current_period_start=EXCLUDED.current_period_start,charges_extra_events=COALESCE($9,s.charges_extra_events),synced_at=clock_timestamp()
 WHERE s.remote_updated_at<=EXCLUDED.remote_updated_at`,
			[remote.id, organizationId, remote.customerId, plan, remote.status, remote.currentPeriodEnd, remote.updatedAt, remote.currentPeriodStart, chargesExtra],
		);
		await settlePlan(db, organizationId);

		return true;
	});
}

/** Fetches a subscription and stores it. The provider's own answer decides, never the content of a notification. */
export async function syncSubscription(pool: Pool, billing: BillingConfig, subscriptionId: string) {
	const remote = await readSubscription(billing, subscriptionId);

	return remote ? store(pool, billing, remote) : false;
}

/** The subscription an event is about, or null when the event is about something else. */
function subscriptionOf(event: unknown) {
	const { eventType, object } = (event ?? {}) as { eventType?: unknown; object?: { id?: unknown; subscription?: unknown } | null };
	const related = typeof eventType === "string" && eventType.startsWith("subscription.") ? object?.id : object?.subscription;
	const id = typeof related === "object" && related !== null && "id" in related ? related.id : related;

	return typeof id === "string" && id ? id : null;
}

/** The signature proves the sender. The body only says which subscription to look up, so a repeated or late event does no harm. */
export async function receiveBillingEvent(pool: Pool, billing: BillingConfig, body: Uint8Array, signature: string | null) {
	const expected = createHmac("sha256", billing.webhookSecret).update(body).digest();
	const given = Buffer.from(signature ?? "", "hex");
	if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new AppError("invalid_signature", 401, "The signature doesn't match");
	let event: unknown;
	try {
		event = JSON.parse(Buffer.from(body).toString("utf8"));
	} catch {
		throw new AppError("invalid_json", 400, "Request body must contain valid JSON");
	}

	const subscriptionId = subscriptionOf(event);

	return { handled: subscriptionId ? await syncSubscription(pool, billing, subscriptionId) : false };
}

function required(billing: BillingConfig | undefined) {
	if (!billing) throw new AppError("billing_disabled", 404, "This instance doesn't sell plans");

	return billing;
}

/** Whoever can hand the organization to someone else can also spend its money; an API key can't. */
async function requireOwner(pool: Pool, actor: Actor, organizationId: string) {
	if (actor.token) throw new AppError("forbidden", 403, "Manage the plan from the dashboard");
	await requirePermission(pool, actor, { type: "organization", id: organizationId }, "ownership.transfer");
}

export async function readBilling(pool: Pool, config: BillingConfig | undefined, actor: Actor, organizationId: string): Promise<BillingState> {
	const billing = required(config);
	await requireOwner(pool, actor, organizationId);
	const [rows, policy, starter, business] = await Promise.all([subscriptions(pool, organizationId), resolveOrganizationPolicy(pool, organizationId), readPrice(billing, "starter"), readPrice(billing, "business")]);

	const live = rows.flatMap((row) => (isLive(row.status) ? [{ ...row, status: row.status }] : []));

	return {
		plan: policy.plan,
		subscriptions: await Promise.all(
			live.map(async (row): Promise<BillingSubscription> => ({
				id: row.subscription_id,
				plan: row.plan,
				status: row.status,
				currentPeriodEnd: row.current_period_end?.toISOString() ?? null,
				kept: keptPlan(row),
				extraEvents: row.charges_extra_events
					? {
							used: await extraEventsSince(pool, row.subscription_id, row.current_period_start),
							since: row.current_period_start?.toISOString() ?? null,
							limit: row.extra_events_limit === null ? null : Number(row.extra_events_limit),
						}
					: null,
			})),
		),
		prices: { starter, business },
		supportEmail: billing.supportEmail,
	};
}

/** One change per organization at a time, across processes. No transaction stays open while the provider answers. */
async function exclusively<T>(pool: Pool, organizationId: string, run: () => Promise<T>) {
	const client = await pool.connect();
	const key = "billing:" + organizationId;
	let broken = false;
	try {
		if (!(await client.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked", [key])).rows[0].locked) throw new AppError("billing_busy", 409, "Another change to this plan is still running. Try again in a moment.");
		try {
			return await run();
		} finally {
			await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [key]).catch(() => {
				broken = true;
			});
		}
	} finally {
		// Closing the connection releases the lock when unlocking failed.
		client.release(broken);
	}
}

async function record(pool: Pool, actor: Actor, organizationId: string, operation: string, details: Record<string, unknown> = {}) {
	await pool.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'organization',$2::uuid,$3,($2::uuid)::text,$4)", [actor.userId, organizationId, operation, JSON.stringify(details)]);
}

async function changePlan(pool: Pool, billing: BillingConfig, row: Row, plan: PaidPlanId) {
	if (row.status === "past_due") throw new AppError("payment_due", 409, "Pay the open amount first, then change the plan");
	if (row.status === "scheduled_cancel") throw new AppError("cancellation_scheduled", 409, "Keep the subscription first, then change the plan");
	if (plan === row.plan) throw new AppError("plan_unchanged", 409, "The subscription is already on this plan");
	if (rank(plan) < rank(row.plan)) {
		if (!row.current_period_end) throw new AppError("billing_unavailable", 503, "Payments can't be reached right now. Try again in a few minutes.");
		// Recorded before the change, because the provider may report the smaller plan before this request ends.
		await pool.query("UPDATE payloadbay.organization_subscription SET kept_plan=plan,kept_until=current_period_end WHERE subscription_id=$1", [row.subscription_id]);

		return changeProduct(billing, row.subscription_id, plan, false);
	}

	const kept = keptPlan(row);

	// Going back to a plan that is still paid for costs nothing now.
	return changeProduct(billing, row.subscription_id, plan, !kept || rank(kept.plan) < rank(plan));
}

export async function runBillingCommand(pool: Pool, config: BillingConfig | undefined, publicUrl: string, actor: Actor, organizationId: string, command: BillingCommand): Promise<{ url?: string }> {
	const billing = required(config);
	await requireOwner(pool, actor, organizationId);

	return exclusively(pool, organizationId, async () => {
		if (command.action === "checkout") {
			const policy = await resolveOrganizationPolicy(pool, organizationId);
			if (policy.plan?.id === "enterprise") throw new AppError("plan_by_contract", 409, "This organization has an Enterprise contract");
			if ((await subscriptions(pool, organizationId)).some((row) => isLive(row.status))) throw new AppError("subscription_exists", 409, "This organization already has a subscription. Change its plan instead.");
			const url = await createCheckout(billing, {
				plan: command.plan,
				organizationId,
				email: await emailOf(pool, actor),
				successUrl: `${publicUrl}/organizations/${organizationId}/billing`,
			});
			await record(pool, actor, organizationId, "billing.checkout.started", { plan: command.plan });

			return { url };
		}

		const remote = await readSubscription(billing, command.subscriptionId);
		if (remote) await store(pool, billing, remote);
		const row = (await subscriptions(pool, organizationId)).find((item) => item.subscription_id === command.subscriptionId);
		if (!remote || !row) throw new AppError("not_found", 404, "This subscription no longer exists");
		if (command.action === "refresh") return {};
		if (command.action === "portal") {
			// The portal shows every purchase of that email address, so only its owner may open it.
			if (!remote.customerEmail || remote.customerEmail.toLowerCase() !== (await emailOf(pool, actor)).toLowerCase()) throw new AppError("other_payer", 403, "Someone else pays for this subscription. Only they can open invoices and payment details.");

			return { url: await customerPortal(billing, remote.customerId, remote.id) };
		}

		if (!isLive(row.status)) throw new AppError("subscription_ended", 409, "This subscription has ended");
		if (command.action === "limit_extra_events") {
			await pool.query("UPDATE payloadbay.organization_subscription SET extra_events_limit=$2 WHERE subscription_id=$1", [row.subscription_id, command.limit]);
			await record(pool, actor, organizationId, "billing.extra_events.limited", { limit: command.limit });

			return {};
		}

		if (command.action === "change") await changePlan(pool, billing, row, command.plan);
		else if (command.action === "cancel") {
			if (row.status !== "scheduled_cancel") await cancelAtPeriodEnd(billing, row.subscription_id);
		} else if (row.status === "scheduled_cancel") await resumeSubscription(billing, row.subscription_id);
		await record(pool, actor, organizationId, { change: "billing.plan.changed", cancel: "billing.cancellation.scheduled", resume: "billing.cancellation.withdrawn" }[command.action], command.action === "change" ? { plan: command.plan } : {});
		await syncSubscription(pool, billing, row.subscription_id).catch((error) => {
			// The change itself went through; the provider's notification or the worker brings the new state.
			if (!(error instanceof AppError)) throw error;
		});

		return {};
	});
}

async function emailOf(pool: Pool, actor: Actor): Promise<string> {
	return (await pool.query('SELECT email FROM auth."user" WHERE id=$1', [actor.userId])).rows[0].email;
}

/** Ends paid plans whose time is over and asks about subscriptions whose notification may have been lost. */
export async function reconcileBilling(pool: Pool, billing: BillingConfig) {
	const ended = (await pool.query<{ organization_id: string }>("SELECT DISTINCT organization_id FROM payloadbay.organization_subscription WHERE kept_until<=clock_timestamp()")).rows;
	for (const { organization_id: organizationId } of ended)
		await transaction(pool, async (db) => {
			await db.query("SELECT id FROM payloadbay.organization WHERE id=$1 FOR UPDATE", [organizationId]);
			await db.query("UPDATE payloadbay.organization_subscription SET kept_plan=NULL,kept_until=NULL WHERE organization_id=$1 AND kept_until<=clock_timestamp()", [organizationId]);
			await settlePlan(db, organizationId);
		});

	await reportExtraEvents(pool, billing);

	const due = (await pool.query<{ subscription_id: string }>("SELECT subscription_id FROM payloadbay.organization_subscription WHERE status=ANY($1) AND synced_at<clock_timestamp()-CASE WHEN current_period_end<clock_timestamp() THEN interval '1 hour' ELSE interval '1 day' END ORDER BY synced_at LIMIT 20", [[...liveSubscriptionStatuses]])).rows;
	for (const { subscription_id: subscriptionId } of due) {
		if (!(await syncSubscription(pool, billing, subscriptionId))) console.error("A stored subscription is unknown to the payment provider");
		// Also counts an unknown one as asked, so it can't keep the others from their turn.
		await pool.query("UPDATE payloadbay.organization_subscription SET synced_at=clock_timestamp() WHERE subscription_id=$1", [subscriptionId]);
	}
}

/** An organization can't disappear while it is still being charged. */
export async function assertNotCharged(db: PoolClient, organizationId: string) {
	await db.query("SELECT id FROM payloadbay.organization WHERE id=$1 FOR UPDATE", [organizationId]);
	if ((await subscriptions(db, organizationId)).some((row) => !["canceled", "expired", "scheduled_cancel"].includes(row.status))) throw new AppError("subscription_active", 409, "Cancel the subscription under Plan and billing first");
}
