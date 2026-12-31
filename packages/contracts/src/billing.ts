import { z } from "zod";
import type { OrganizationPlan } from "./plans.ts";

/** The plans a customer can buy without talking to anyone. Free needs no payment and Enterprise is a contract. */
export const paidPlanIds = ["starter", "business"] as const;

export type PaidPlanId = (typeof paidPlanIds)[number];

/** The provider's name for each state; only these keep the paid plan. `past_due` is still being retried. */
export const liveSubscriptionStatuses = ["active", "trialing", "past_due", "scheduled_cancel"] as const;

export type LiveSubscriptionStatus = (typeof liveSubscriptionStatuses)[number];

export type BillingSubscription = {
	id: string;
	plan: PaidPlanId;
	status: LiveSubscriptionStatus;
	/** When it renews, or ends once a cancellation is scheduled. */
	currentPeriodEnd: string | null;
	/** The higher plan that was already paid for and stays until `until`. */
	kept: { plan: PaidPlanId; until: string } | null;
};

export type BillingPrice = {
	/** In the smallest unit of the currency, such as cents. */
	amount: number;
	currency: string;
	taxIncluded: boolean;
};

/** Extra events are bought in packs of this many. */
export const eventPackSize = 100_000;

export const maxEventPacks = 100;

export type BillingState = {
	/** What the organization has now; null means no plan and no limits. */
	plan: OrganizationPlan | null;
	subscriptions: BillingSubscription[];
	/** Monthly prices; null while the payment provider can't be reached. */
	prices: Record<PaidPlanId, BillingPrice | null>;
	/** Events bought on top of the plan. `offer` is null where none are sold; its price is for one pack. */
	extraEvents: { left: number; offer: { price: BillingPrice | null } | null };
	supportEmail: string;
};

const remoteId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);

const subscriptionId = remoteId;

export const billingCommand = z.discriminatedUnion("action", [
	z.object({ action: z.literal("checkout"), plan: z.enum(paidPlanIds) }).strict(),
	z.object({ action: z.literal("change"), subscriptionId, plan: z.enum(paidPlanIds) }).strict(),
	z.object({ action: z.literal("cancel"), subscriptionId }).strict(),
	z.object({ action: z.literal("resume"), subscriptionId }).strict(),
	z.object({ action: z.literal("portal"), subscriptionId }).strict(),
	z.object({ action: z.literal("refresh"), subscriptionId }).strict(),
	z.object({ action: z.literal("buy_events"), packs: z.number().int().min(1).max(maxEventPacks) }).strict(),
	z.object({ action: z.literal("confirm_events"), checkoutId: remoteId }).strict(),
]);

export type BillingCommand = z.infer<typeof billingCommand>;
