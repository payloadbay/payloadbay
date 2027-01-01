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
	/** Events beyond the plan: how many since `since`, and the most the customer wants in a month. Null when they are refused. */
	extraEvents: { used: number; since: string | null; limit: number | null } | null;
};

export type BillingPrice = {
	/** In the smallest unit of the currency, such as cents. */
	amount: number;
	currency: string;
	taxIncluded: boolean;
	/** For one event beyond the plan, in the same unit and always without tax; null when they aren't sold. */
	extraEvent: number | null;
};

export type BillingState = {
	/** What the organization has now; null means no plan and no limits. */
	plan: OrganizationPlan | null;
	subscriptions: BillingSubscription[];
	/** Monthly prices; null while the payment provider can't be reached. */
	prices: Record<PaidPlanId, BillingPrice | null>;
	supportEmail: string;
};

/** Extra events are charged one by one; their price is shown for this many. */
export const extraEventsUnit = 100_000;

const subscriptionId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);

export const billingCommand = z.discriminatedUnion("action", [
	z.object({ action: z.literal("checkout"), plan: z.enum(paidPlanIds) }).strict(),
	z.object({ action: z.literal("change"), subscriptionId, plan: z.enum(paidPlanIds) }).strict(),
	z.object({ action: z.literal("cancel"), subscriptionId }).strict(),
	z.object({ action: z.literal("resume"), subscriptionId }).strict(),
	z.object({ action: z.literal("limit_extra_events"), subscriptionId, limit: z.number().int().min(0).max(1_000_000_000).nullable() }).strict(),
	z.object({ action: z.literal("portal"), subscriptionId }).strict(),
	z.object({ action: z.literal("refresh"), subscriptionId }).strict(),
]);

export type BillingCommand = z.infer<typeof billingCommand>;
