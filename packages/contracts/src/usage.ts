import { z } from "zod";

/** Operational counters, not a pricing or billable-event definition. */
export const usageMetrics = ["ingress.recorded", "ingress.accepted", "execution.created", "execution.replayed", "processing.attempt.started", "delivery.attempt.started", "execution.succeeded", "execution.failed"] as const;

export type UsageMetric = (typeof usageMetrics)[number];

/** What one script run used. CPU time has the kernel's 10 ms resolution; memory is resident memory over time. */
export const scriptUsageSchema = z.object({
	cpuMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
	wallMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
	/** Mebibytes multiplied by milliseconds: 64 MiB held for 100 ms is 6400. */
	memoryMibMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

export type ScriptUsage = z.infer<typeof scriptUsageSchema>;

/** Why scripts ran: a request arrived, its event was processed, or someone tested a flow. */
export const computeSources = ["ingress", "processing", "test"] as const;

export type ComputeSource = (typeof computeSources)[number];

/** Compute totals share the counters with the usage metrics but come from script runs, not from countable facts. */
export const computeMetrics = {
	runs: "compute.runs",
	cpuMs: "compute.cpu_ms",
	wallMs: "compute.wall_ms",
	memoryMibMs: "compute.memory_mib_ms",
} as const;

export type ComputeTotals = Record<keyof typeof computeMetrics, string>;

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
	/** Measured script compute. */
	compute: { lifetime: ComputeTotals; window: ComputeTotals };
	/** The last twelve UTC calendar months with activity, newest first; independent of the requested window. */
	months: { month: string; metrics: Record<UsageMetric, string>; compute: ComputeTotals }[];
	/** Current non-archived resources, measured against the organization's workspace and project limits. */
	resources: { workspaces: number; projects: number };
	/** Accepted requests counted in the configured acceptance window; null when no window is configured. */
	admission: { from: string; to: string; used: string } | null;
	/** Accepted requests in the current UTC calendar month, which a plan's monthly events are measured against. */
	currentMonth: {
		from: string;
		to: string;
		used: string;
		/** Set when requests beyond the plan are accepted and charged; `limit` is the most of them in a month, if the customer set one. */
		extra: { limit: string | null } | null;
	};
};

const quantity = z.string().regex(/^\d+$/);

const computeTotalsSchema = z
	.object({
		runs: quantity,
		cpuMs: quantity,
		wallMs: quantity,
		memoryMibMs: quantity,
	})
	.strict();

/** Response contract published in the OpenAPI document. */
export const usageReportSchema = z.object({
	organizationId: z.uuid(),
	from: z.iso.datetime(),
	to: z.iso.datetime(),
	metrics: z.object(Object.fromEntries(usageMetrics.map((metric) => [metric, z.object({ lifetime: quantity, window: quantity }).strict()]))),
	compute: z.object({ lifetime: computeTotalsSchema, window: computeTotalsSchema }).strict(),
	months: z.array(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), metrics: z.object(Object.fromEntries(usageMetrics.map((metric) => [metric, quantity]))), compute: computeTotalsSchema }).strict()).max(12),
	resources: z.object({ workspaces: z.number().int().min(0), projects: z.number().int().min(0) }).strict(),
	admission: z.object({ from: z.iso.datetime(), to: z.iso.datetime(), used: quantity }).strict().nullable(),
	currentMonth: z
		.object({
			from: z.iso.datetime(),
			to: z.iso.datetime(),
			used: quantity,
			extra: z.object({ limit: quantity.nullable() }).strict().nullable(),
		})
		.strict(),
});
