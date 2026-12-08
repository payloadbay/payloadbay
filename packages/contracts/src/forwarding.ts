import { z } from "zod";
import { actionProblem, routingAction, routingRules } from "./routing.ts";

const headers = z.record(z.string().min(1).max(100), z.string().max(8192));
const url = z.url().max(2048);
const name = z.string().trim().min(1).max(100);

/**
 * How a group delivers an event. `single` (the default) sends it to exactly one healthy target in priority order;
 * `broadcast` sends it to every target, each with its own delivery state and retries.
 */
export const targetGroupMode = z.enum(["single", "broadcast"]);

const targetGroupFields = z.object({
	name,
	mode: targetGroupMode.optional(),
	maxWaitSeconds: z.number().int().min(60).max(2592000).optional(),
	/** Ordered routing rules; the first matching rule wins. */
	routingRules: routingRules.optional(),
	/** Applied when no rule matches; `null` (or unset) means the group `mode` decides, as before rules existed. */
	defaultAction: routingAction.nullable().optional(),
});

function checkActions(input: { routingRules?: { then: Parameters<typeof actionProblem>[0] }[]; defaultAction?: Parameters<typeof actionProblem>[0] | null }, context: z.RefinementCtx) {
	for (const [index, rule] of (input.routingRules ?? []).entries()) {
		const problem = actionProblem(rule.then);
		if (problem) context.addIssue({ code: "custom", path: ["routingRules", index, "then"], message: problem });
	}

	const problem = input.defaultAction ? actionProblem(input.defaultAction) : undefined;
	if (problem) context.addIssue({ code: "custom", path: ["defaultAction"], message: problem });
}

export const targetGroupInput = targetGroupFields.strict().superRefine(checkActions);

export const targetGroupUpdateInput = targetGroupFields.partial().strict().superRefine(checkActions);

const targetCommon = {
	name,
	deliveryHeaders: headers.optional(),
	position: z.number().int().min(1).max(1000).optional(),
	enabled: z.boolean().optional(),
	healthIntervalSeconds: z.number().int().min(2).max(3600).optional(),
	deliveryTimeoutMs: z.number().int().min(1000).max(60000).optional(),
};

/** An application reached over HTTP, with a health check the prober runs. */
export const httpTargetInput = z
	.object({
		...targetCommon,
		kind: z.literal("http").optional(),
		deliveryUrl: url,
		healthUrl: url,
		healthHeaders: headers.optional(),
		healthTimeoutMs: z.number().int().min(200).max(30000).optional(),
	})
	.strict();

/**
 * How a Runner tells its targets apart: the Runner maps each key to a local route from its own environment
 * (`PAYLOADBAY_RUNNER_TARGET_<KEY>`), so Core never stores or sends a local address. Unique within a project.
 */
export const runnerKey = z.string().regex(/^[a-z0-9_-]{1,64}$/);

/**
 * A private receiver reached through a Runner. It has no URL: the Runner holds the local address, and the target is
 * healthy while that Runner is connected. `healthIntervalSeconds` is how long the target is held out of rotation after
 * a failed delivery.
 */
export const runnerTargetInput = z
	.object({
		...targetCommon,
		kind: z.literal("runner"),
		runnerKey: runnerKey.nullable().optional(),
	})
	.strict();

export const targetInput = z.union([httpTargetInput, runnerTargetInput]);

/** The kind of a target cannot change; a Runner target accepts only the fields it has. */
export const targetUpdateInput = httpTargetInput.omit({ kind: true }).extend({ runnerKey: runnerKey.nullable() }).partial();

export const forwardEndpointInput = z
	.object({
		name,
		slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
		groupId: z.uuid(),
		priority: z.union([z.literal(0), z.literal(50)]).optional(),
	})
	.strict();
