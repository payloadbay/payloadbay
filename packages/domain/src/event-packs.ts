import type { Pool } from "pg";
import { eventPackSize, paidPlanIds, type BillingState, type PaidPlanId } from "../../contracts/src/billing.ts";
import type { OrganizationPlan } from "../../contracts/src/plans.ts";
import { AppError } from "../../contracts/src/errors.ts";
import type { BillingConfig } from "./config.ts";
import { createCheckout, readCheckout, readPrice } from "./creem.ts";
import { transaction } from "./db.ts";
import { extraEventsLeft } from "./organization-policy.ts";

/** The product for the organization's plan, or null where extra events aren't sold. */
function packProduct(billing: BillingConfig, plan: OrganizationPlan | null) {
	const id = paidPlanIds.find((paid): paid is PaidPlanId => paid === plan?.id);

	return (id && billing.eventPacks?.[id]) ?? null;
}

export async function readExtraEvents(pool: Pool, billing: BillingConfig, organizationId: string, plan: OrganizationPlan | null): Promise<BillingState["extraEvents"]> {
	const product = packProduct(billing, plan);
	const [left, price] = await Promise.all([extraEventsLeft(pool, organizationId), product ? readPrice(billing, product) : null]);

	return { left, offer: product ? { price } : null };
}

/** Remembers the checkout before anyone can pay it, so a payment always finds its organization. */
export async function startEventCheckout(
	pool: Pool,
	billing: BillingConfig,
	input: {
		plan: OrganizationPlan | null;
		packs: number;
		organizationId: string;
		email: string;
		successUrl: string;
	},
) {
	const productId = packProduct(billing, input.plan);
	if (!productId) throw new AppError("events_unavailable", 409, "Extra events need the Starter or Business plan");
	const checkout = await createCheckout(billing, {
		productId,
		units: input.packs,
		organizationId: input.organizationId,
		email: input.email,
		successUrl: input.successUrl,
	});
	await pool.query("INSERT INTO payloadbay.organization_event_pack(checkout_id,organization_id) VALUES($1,$2)", [checkout.id, input.organizationId]);

	return checkout.url;
}

/** Adds the events of a paid checkout exactly once. The provider's own answer decides. False while it is unknown or unpaid. */
export async function settleEventCheckout(pool: Pool, billing: BillingConfig, checkoutId: string) {
	const known = (await pool.query<{ organization_id: string; paid_at: Date | null }>("SELECT organization_id,paid_at FROM payloadbay.organization_event_pack WHERE checkout_id=$1", [checkoutId])).rows[0];
	if (!known) return false;
	if (known.paid_at) return true;
	const checkout = await readCheckout(billing, checkoutId);
	if (!checkout?.paid) return false;
	const events = checkout.units * eventPackSize;
	await transaction(pool, async (db) => {
		if (!(await db.query("UPDATE payloadbay.organization_event_pack SET events=$2,paid_at=clock_timestamp() WHERE checkout_id=$1 AND paid_at IS NULL", [checkoutId, events])).rowCount) return;
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES('system:billing','organization',$1::uuid,'billing.events.added',($1::uuid)::text,$2)", [known.organization_id, JSON.stringify({ events })]);
	});

	return true;
}

export async function confirmEventCheckout(pool: Pool, billing: BillingConfig, organizationId: string, checkoutId: string) {
	if (!(await pool.query("SELECT 1 FROM payloadbay.organization_event_pack WHERE checkout_id=$1 AND organization_id=$2", [checkoutId, organizationId])).rowCount) throw new AppError("not_found", 404, "This purchase doesn't exist");
	if (!(await settleEventCheckout(pool, billing, checkoutId))) throw new AppError("payment_pending", 409, "The payment isn't confirmed yet. The events are added as soon as it is.");
}

/** Asks about checkouts whose notification may have been lost. A checkout nobody paid within a week is left alone. */
export async function reconcileEventCheckouts(pool: Pool, billing: BillingConfig) {
	const open = (await pool.query<{ checkout_id: string }>("SELECT checkout_id FROM payloadbay.organization_event_pack WHERE paid_at IS NULL AND started_at>clock_timestamp()-interval '7 days' AND checked_at<clock_timestamp()-interval '1 hour' ORDER BY checked_at LIMIT 20")).rows;
	for (const { checkout_id: checkoutId } of open) {
		await settleEventCheckout(pool, billing, checkoutId);
		await pool.query("UPDATE payloadbay.organization_event_pack SET checked_at=clock_timestamp() WHERE checkout_id=$1", [checkoutId]);
	}
}
