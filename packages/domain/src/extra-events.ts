import type { Pool, PoolClient } from "pg";
import type { BillingConfig } from "./config.ts";
import { reportUsage } from "./creem.ts";

/**
 * The subscription that pays for events beyond the plan, with the most the customer wants in a month. Null when nobody
 * does: no such price, or the last payment failed, so an unpaid bill doesn't keep growing.
 */
export async function extraEventTerms(db: Pool | PoolClient, organizationId: string) {
	const row = (await db.query<{ subscription_id: string; extra_events_limit: string | null }>("SELECT subscription_id,extra_events_limit FROM payloadbay.organization_subscription WHERE organization_id=$1 AND charges_extra_events AND status IN ('active','scheduled_cancel') ORDER BY plan='business' DESC,subscription_id LIMIT 1", [organizationId])).rows[0];

	return row ? { subscriptionId: row.subscription_id, limit: row.extra_events_limit === null ? null : BigInt(row.extra_events_limit) } : null;
}

/** The caller holds the organization's row lock and stores the event in the same transaction. */
export async function countExtraEvent(db: PoolClient, subscriptionId: string) {
	await db.query(
		`INSERT INTO payloadbay.organization_extra_usage AS u(subscription_id,window_start,first_at,quantity)
 SELECT $1,date_trunc('hour',now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',now,1 FROM clock_timestamp() AS now
 ON CONFLICT(subscription_id,window_start) DO UPDATE SET quantity=u.quantity+1`,
		[subscriptionId],
	);
}

/** Extra events since the paid period began; the provider charges them together after it ends. */
export async function extraEventsSince(db: Pool, subscriptionId: string, since: Date | null) {
	return Number((await db.query("SELECT COALESCE(sum(quantity),0)::text AS used FROM payloadbay.organization_extra_usage WHERE subscription_id=$1 AND first_at>=COALESCE($2,'-infinity'::timestamptz)", [subscriptionId, since])).rows[0].used);
}

/**
 * Tells the payment provider about every full hour once. Requests of an hour can still be finishing shortly after it, so
 * it is reported five minutes later. The row's id makes a repeated report count only once.
 */
export async function reportExtraEvents(pool: Pool, billing: BillingConfig) {
	const rows = (
		await pool.query<{
			id: string;
			subscription_id: string;
			customer_id: string;
			first_at: Date;
			quantity: string;
		}>(
			`SELECT u.id,u.subscription_id,s.customer_id,u.first_at,u.quantity FROM payloadbay.organization_extra_usage u
 JOIN payloadbay.organization_subscription s ON s.subscription_id=u.subscription_id
 WHERE u.reported_at IS NULL AND u.window_start<clock_timestamp()-interval '65 minutes' ORDER BY u.window_start LIMIT 1000`,
		)
	).rows;
	for (const subscriptionId of new Set(rows.map((row) => row.subscription_id))) {
		// One subscription the provider refuses must not hold back the others.
		const own = rows.filter((row) => row.subscription_id === subscriptionId).slice(0, 100);
		try {
			const counted = await reportUsage(
				billing,
				own.map((row) => ({
					id: row.id,
					customerId: row.customer_id,
					subscriptionId,
					at: row.first_at,
					count: Number(row.quantity),
				})),
			);
			if (!counted) console.error("The payment provider stored extra events but may not charge them. Check the meter and the prices of the products");
			await pool.query("UPDATE payloadbay.organization_extra_usage SET reported_at=clock_timestamp() WHERE id=ANY($1)", [own.map((row) => row.id)]);
		} catch {
			console.error("Extra events could not be reported to the payment provider");
		}
	}
}
