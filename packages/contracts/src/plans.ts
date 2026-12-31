import { z } from "zod";
import type { Edition } from "./editions.ts";

export const planIds = ["free", "starter", "business", "enterprise"] as const;

export type PlanId = (typeof planIds)[number];

export const planNames: Record<PlanId, string> = {
	free: "Free",
	starter: "Starter",
	business: "Business",
	enterprise: "Enterprise",
};

/** The features a plan opens. Starter adds volume, not features. */
export const planEditions: Record<PlanId, Edition> = {
	free: "free",
	starter: "free",
	business: "business",
	enterprise: "enterprise",
};

/**
 * The plan of one organization on a hosted instance. The numbers are stored with the organization, so a later change to
 * the presets never changes what someone already has, and an Enterprise contract can have its own.
 */
export const organizationPlan = z
	.object({
		id: z.enum(planIds),
		/** Accepted events per calendar month in UTC; null is unlimited. */
		monthlyEvents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
		/** Days a completed event is kept; null follows the instance setting. */
		retentionDays: z.number().int().min(1).max(36500).nullable(),
	})
	.strict();

export type OrganizationPlan = z.infer<typeof organizationPlan>;

export const planPresets: Record<PlanId, OrganizationPlan> = {
	free: { id: "free", monthlyEvents: 10_000, retentionDays: 3 },
	starter: { id: "starter", monthlyEvents: 250_000, retentionDays: 7 },
	business: { id: "business", monthlyEvents: 2_000_000, retentionDays: 30 },
	enterprise: { id: "enterprise", monthlyEvents: null, retentionDays: null },
};

/** Share of the monthly events at which the organization is warned before anything is rejected. */
export const planWarningPercent = 80;

/** Events an organization can use this month. Bought ones only count once the monthly ones are used up. */
export function eventCapacity(monthlyEvents: number, used: number, extraLeft: number) {
	return extraLeft > 0 ? Math.max(monthlyEvents, used) + extraLeft : monthlyEvents;
}

/** The UTC calendar month a moment belongs to: the period a plan counts, and when it starts again. */
export function planMonth(at: Date) {
	return { from: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString(), to: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)).toISOString() };
}
