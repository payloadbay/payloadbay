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

const targetCommon = {
	name,
	deliveryHeaders: headers.optional(),
	position: z.number().int().min(1).max(1000).optional(),
	enabled: z.boolean().optional(),
	healthIntervalSeconds: z.number().int().min(2).max(3600).optional(),
	deliveryTimeoutMs: z.number().int().min(1000).max(60000).optional(),
};

/**
 * An application reached over HTTP, with a health check the prober runs. Without `healthUrl` the delivery URL is checked:
 * any answer below 500 keeps the target in rotation. A separate health URL must answer 2xx.
 */
export const httpTargetInput = z
	.object({
		...targetCommon,
		kind: z.literal("http").optional(),
		deliveryUrl: url,
		healthUrl: url.optional(),
		healthHeaders: headers.optional(),
		healthTimeoutMs: z.number().int().min(200).max(30000).optional(),
	})
	.strict();

/**
 * A private receiver reached through a Crane. `deliveryUrl` is the local address the Crane sends to, as the Crane
 * sees it (for example `http://app:3000/webhooks/stripe` inside a compose network); without one the Crane uses its own
 * `PAYLOADBAY_CRANE_TARGET`. There is no health URL: the target is healthy while its Crane is connected.
 * `healthIntervalSeconds` is how long the target is held out of rotation after
 * a failed delivery.
 */
export const craneTargetInput = z
	.object({
		...targetCommon,
		kind: z.literal("crane"),
		deliveryUrl: url.nullable().optional(),
	})
	.strict();

export const targetInput = z.union([httpTargetInput, craneTargetInput]);

/** A new group; `target` creates its first target in the same step, so the group is never left without it. */
export const targetGroupInput = targetGroupFields.extend({ target: targetInput.optional() }).strict().superRefine(checkActions);

export const targetGroupUpdateInput = targetGroupFields.partial().strict().superRefine(checkActions);

/** The kind of a target cannot change; a Crane target accepts only the fields it has, and `null` clears its local URL. */
export const targetUpdateInput = httpTargetInput.omit({ kind: true }).extend({ deliveryUrl: url.nullable() }).partial();

export const forwardEndpointInput = z
	.object({
		name,
		slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
		groupId: z.uuid(),
		priority: z.union([z.literal(0), z.literal(50)]).optional(),
	})
	.strict();
