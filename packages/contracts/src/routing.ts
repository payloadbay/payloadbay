import { z } from "zod";

/**
 * Declarative routing for a target group: an ordered rule list and a default action, no scripting. The first rule whose
 * condition matches decides where an event goes; when none matches the default action applies. The limits are part of
 * the contract: they bound what the evaluator reads from a request.
 */
export const routingLimits = {
	maxRules: 20,
	maxCopies: 5,
	maxPoolTargets: 50,
	maxPathLength: 200,
	maxPathSegments: 10,
	maxValueLength: 1000,
	maxNameLength: 100,
} as const;

const headerToken = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,100}$/;
const pathSegment = /^(?:[A-Za-z0-9_$@-]+|\[[0-9]{1,4}\])$/;

/** Split `a.b[0].c` into `["a","b","[0]","c"]`; undefined when the path is not valid. */
export function parseBodyPath(path: string) {
	if (!path || path.length > routingLimits.maxPathLength) return undefined;
	const segments: string[] = [];
	for (const part of path.split(".")) {
		if (!part) return undefined;
		const found = part.match(/^([^[\]]*)((?:\[[0-9]+\])*)$/);
		if (!found) return undefined;
		if (found[1]) segments.push(found[1]);
		else if (!found[2]) return undefined;
		for (const index of found[2].match(/\[[0-9]+\]/g) ?? []) segments.push(index);
	}

	if (!segments.length || segments.length > routingLimits.maxPathSegments || !segments.every((segment) => pathSegment.test(segment))) return undefined;

	return segments;
}

const value = z.string().min(1).max(routingLimits.maxValueLength);

const valueOperator = z.enum(["equals", "not_equals", "contains"]);

/** One condition: a request header, the route the event arrived on, or a field of the JSON body. */
export const routingCondition = z.discriminatedUnion("source", [
	z
		.object({
			source: z.literal("header"),
			field: z.string().regex(headerToken, "Use a valid HTTP header name"),
			operator: z.union([valueOperator, z.literal("exists")]),
			value: value.optional(),
		})
		.strict(),
	z.object({ source: z.literal("route"), operator: valueOperator, value }).strict(),
	z
		.object({
			source: z.literal("body"),
			field: z.string().refine((path) => parseBodyPath(path) !== undefined, `Use a JSON path such as pull_request.number or items[0].id (up to ${routingLimits.maxPathLength} characters and ${routingLimits.maxPathSegments} parts)`),
			operator: z.union([valueOperator, z.literal("exists")]),
			value: value.optional(),
		})
		.strict(),
]);

const targetId = z.uuid();

const kind = z.enum(["runner", "http"]);

/** What to do with an event that matched. */
export const routingAction = z.discriminatedUnion("type", [
	/** The first healthy target by position (today's failover); `preferKind` tries that kind of target first. */
	z.object({ type: z.literal("first_healthy"), preferKind: kind.optional() }).strict(),
	/** Exactly one named target; the event waits for it, it never moves to another target. */
	z.object({ type: z.literal("target"), target: targetId }).strict(),
	/** Every enabled target, each with its own delivery state and retries. */
	z.object({ type: z.literal("all") }).strict(),
	/** One target picked at random among the healthy ones (optionally only among `targets`). */
	z.object({ type: z.literal("random_healthy"), targets: z.array(targetId).min(1).max(routingLimits.maxPoolTargets).optional() }).strict(),
	/** The primary decides the event's outcome; each copy is an independent best-effort delivery. */
	z.object({ type: z.literal("primary_copy"), primary: targetId, copies: z.array(targetId).min(1).max(routingLimits.maxCopies) }).strict(),
]);

export const routingRule = z
	.object({
		name: z.string().trim().min(1).max(routingLimits.maxNameLength).optional(),
		when: routingCondition,
		then: routingAction,
	})
	.strict()
	.superRefine((rule, context) => {
		const { when } = rule;
		if (when.source !== "route" && when.operator === "exists" && when.value !== undefined) context.addIssue({ code: "custom", path: ["when", "value"], message: "The exists operator takes no value" });
		if (when.source !== "route" && when.operator !== "exists" && when.value === undefined) context.addIssue({ code: "custom", path: ["when", "value"], message: "Provide a value to compare with" });
	});

export const routingRules = z.array(routingRule).max(routingLimits.maxRules);

export type RoutingCondition = z.infer<typeof routingCondition>;

export type RoutingAction = z.infer<typeof routingAction>;

export type RoutingRule = z.infer<typeof routingRule>;

/** The target ids an action refers to, in order. */
export function actionTargets(action: RoutingAction) {
	switch (action.type) {
		case "target":
			return [action.target];
		case "random_healthy":
			return action.targets ?? [];
		case "primary_copy":
			return [action.primary, ...action.copies];
		default:
			return [];
	}
}

/** Cross-field checks that need no database: a primary is not its own copy, copies are distinct. */
export function actionProblem(action: RoutingAction) {
	if (action.type === "primary_copy") {
		if (action.copies.includes(action.primary)) return "A target cannot be both the primary and a copy";
		if (new Set(action.copies).size !== action.copies.length) return "List each copy target once";
	}

	if (action.type === "random_healthy" && action.targets && new Set(action.targets).size !== action.targets.length) return "List each target once";

	return undefined;
}
