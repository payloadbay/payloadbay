import { z } from "zod";

/** Operational counters, not a pricing or billable-event definition. */
export const usageMetrics = ["ingress.recorded", "ingress.accepted", "execution.created", "execution.replayed", "processing.attempt.started", "delivery.attempt.started", "execution.succeeded", "execution.failed"] as const;

export type UsageMetric = (typeof usageMetrics)[number];

export const usageFactInput = z
	.object({
		organizationId: z.uuid(),
		workspaceId: z.uuid().optional(),
		projectId: z.uuid().optional(),
		metric: z.enum(usageMetrics),
		sourceKey: z.string().min(1).max(256),
	})
	.strict();

export const usageWindowInput = z.object({ from: z.iso.datetime(), to: z.iso.datetime() }).strict();

export type UsageReport = {
	organizationId: string;
	from: string;
	to: string;
	metrics: Record<UsageMetric, { lifetime: string; window: string }>;
	/** Current non-archived resources, measured against the organization's workspace and project limits. */
	resources: { workspaces: number; projects: number };
	/** Accepted requests counted in the configured acceptance window; null when no window is configured. */
	admission: { from: string; to: string; used: string } | null;
};

/** Response contract published in the OpenAPI document. */
export const usageReportSchema = z.object({
	organizationId: z.uuid(),
	from: z.iso.datetime(),
	to: z.iso.datetime(),
	metrics: z.object(Object.fromEntries(usageMetrics.map((metric) => [metric, z.object({ lifetime: z.string().regex(/^\d+$/), window: z.string().regex(/^\d+$/) }).strict()]))),
	resources: z.object({ workspaces: z.number().int().min(0), projects: z.number().int().min(0) }).strict(),
	admission: z
		.object({ from: z.iso.datetime(), to: z.iso.datetime(), used: z.string().regex(/^\d+$/) })
		.strict()
		.nullable(),
});
