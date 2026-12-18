import type { Pool, PoolClient } from "pg";
import { randomInt } from "node:crypto";
import { parseBodyPath, routingAction, routingRules, type RoutingAction, type RoutingCondition, type RoutingRule } from "../../contracts/src/routing.ts";
import { healthSql } from "./target-kinds.ts";
import { recordEndpointUsage } from "./usage.ts";
import { scheduleDispatch } from "./execution-lease.ts";

/**
 * Routing decides, once per event, which targets of a group receive it. The decision is a plain JSON record stored with
 * the event so it can be shown, replayed and audited; delivery only follows it. Evaluation is declarative: no scripts,
 * one condition per rule, the first matching rule wins.
 */

export type DecisionTarget = {
	id: string;
	name: string;
	kind: "http" | "crane";
	role: "primary" | "copy" | "target";
};

export type RoutingDecision = {
	version: 1;
	/** The group's version when the decision was made. */
	groupVersion: number;
	/** `rule` when a rule matched, `default` for the group's default action, `mode` when the group mode decided, `script` when the ingress script named the targets. */
	source: "rule" | "default" | "mode" | "script" | "connection";
	ruleIndex: number | null;
	ruleName: string | null;
	action: RoutingAction["type"] | "copy";
	/** `failover` delivers to the first healthy target of `targets`; `fanout` delivers to every target of `targets`. */
	delivery: "failover" | "fanout";
	preferKind?: "crane" | "http";
	/** The targets that decide the event; null means every enabled target of the group, in position order, when it runs. */
	targets: DecisionTarget[] | null;
	/** Copy targets: each is delivered independently and never changes the event's outcome. */
	copies: DecisionTarget[];
	/** A random pick found no healthy target at accept time; the worker picks (once) from `pool` when one is healthy. */
	unresolved?: true;
	pool?: string[] | null;
	/** Target names the script asked for; kept while none of them exists yet, so the worker can look them up again. */
	names?: string[];
	/** The flow sends a message through this connection; the route's targets take no part. `name` is the one at that time. */
	connection?: { id: string; name: string };
};

/** The decision of a flow that sends a message through a connection. Only its id and name: the decision is shown with the event. */
export function connectionDecision({ id, name }: { id: string; name: string }): RoutingDecision {
	return {
		version: 1,
		groupVersion: 0,
		source: "connection",
		ruleIndex: null,
		ruleName: null,
		action: "target",
		delivery: "failover",
		targets: [],
		copies: [],
		connection: { id, name },
	};
}

export type RoutingContext = {
	headers: Record<string, string>;
	/** The route key: the endpoint's slug. */
	route: string;
	body: Buffer;
};

type GroupTarget = {
	id: string;
	name: string;
	kind: "http" | "crane";
	position: number;
	enabled: boolean;
	healthy: boolean;
};

type GroupRouting = {
	version: number;
	mode: "single" | "broadcast";
	rules: RoutingRule[];
	defaultAction: RoutingAction | null;
};

/** The text form a body value is compared as; undefined when the value is absent. */
function comparable(value: unknown): string | string[] | undefined {
	if (value === undefined) return undefined;
	if (Array.isArray(value)) return value.map((item) => (typeof item === "string" ? item : JSON.stringify(item)));
	if (typeof value === "string") return value;
	if (value !== null && typeof value === "object") return JSON.stringify(value);

	return String(value);
}

/** Read `a.b[0].c` from parsed JSON without ever reaching inherited properties. */
export function readPath(document: unknown, path: string) {
	const segments = parseBodyPath(path);
	if (!segments) return undefined;
	let current: unknown = document;
	for (const segment of segments) {
		if (segment.startsWith("[")) {
			if (!Array.isArray(current)) return undefined;
			current = current[Number(segment.slice(1, -1))];
		} else {
			if (current === null || typeof current !== "object" || Array.isArray(current) || !Object.hasOwn(current, segment)) return undefined;
			current = (current as Record<string, unknown>)[segment];
		}
	}

	return current;
}

/** Parses the body at most once, and only when a body condition is reached. */
function lazyJson(body: Buffer) {
	let parsed: { value: unknown } | undefined;

	return () => {
		if (!parsed) {
			try {
				parsed = { value: JSON.parse(body.toString("utf8")) };
			} catch {
				parsed = { value: undefined };
			}
		}

		return parsed.value;
	};
}

function compare(operator: RoutingCondition["operator"], actual: string | string[] | undefined, expected: string | undefined) {
	if (operator === "exists") return actual !== undefined;
	if (operator === "equals") return Array.isArray(actual) ? actual.includes(expected!) : actual === expected;
	if (operator === "not_equals") return Array.isArray(actual) ? !actual.includes(expected!) : actual !== expected;

	return Array.isArray(actual) ? actual.some((item) => item.includes(expected!)) : actual !== undefined && actual.includes(expected!);
}

/**
 * Whether a condition holds. A missing header or field never equals or contains anything; `not_equals` is true for it,
 * and `exists` is true for any present value other than JSON null.
 */
export function conditionMatches(condition: RoutingCondition, context: RoutingContext, json: () => unknown = lazyJson(context.body)) {
	if (condition.source === "route") return compare(condition.operator, context.route, condition.value);
	if (condition.source === "header") return compare(condition.operator, context.headers[condition.field.toLowerCase()], condition.value);
	const found = readPath(json(), condition.field);

	return compare(condition.operator, condition.operator === "exists" ? (found === undefined || found === null ? undefined : "") : comparable(found), condition.value);
}

const asTarget = (target: GroupTarget, role: DecisionTarget["role"]): DecisionTarget => ({
	id: target.id,
	name: target.name,
	kind: target.kind,
	role,
});

/** Pure evaluation: the first matching rule, else the default action, else the group mode. `pick(n)` returns 0..n-1. */
export function evaluateRouting(group: GroupRouting, context: RoutingContext, targets: GroupTarget[], pick: (limit: number) => number = (limit) => randomInt(limit)): RoutingDecision {
	const json = lazyJson(context.body);
	let matched: { index: number; rule: RoutingRule } | undefined;
	for (const [index, rule] of group.rules.entries()) {
		if (conditionMatches(rule.when, context, json)) {
			matched = { index, rule };
			break;
		}
	}

	const fallback: RoutingAction = group.defaultAction ?? (group.mode === "broadcast" ? { type: "all" } : { type: "first_healthy" });
	const action = matched?.rule.then ?? fallback;
	const base = {
		version: 1 as const,
		groupVersion: group.version,
		source: matched ? ("rule" as const) : group.defaultAction ? ("default" as const) : ("mode" as const),
		ruleIndex: matched?.index ?? null,
		ruleName: matched?.rule.name ?? null,
	};
	const byId = new Map(targets.map((target) => [target.id, target]));

	const named = (id: string, role: DecisionTarget["role"]): DecisionTarget => {
		const target = byId.get(id);

		return target
			? asTarget(target, role)
			: {
					id,
					name: "removed target",
					kind: "http",
					role,
				};
	};

	switch (action.type) {
		case "first_healthy":
			return {
				...base,
				action: action.type,
				delivery: "failover",
				...(action.preferKind ? { preferKind: action.preferKind } : {}),
				targets: null,
				copies: [],
			};
		case "target":
			return {
				...base,
				action: action.type,
				delivery: "failover",
				targets: [named(action.target, "primary")],
				copies: [],
			};
		case "all":
			return {
				...base,
				action: action.type,
				delivery: "fanout",
				targets: targets.filter((target) => target.enabled).map((target) => asTarget(target, "target")),
				copies: [],
			};
		case "random_healthy": {
			const pool = action.targets ?? null;
			const candidates = targets.filter((target) => target.enabled && target.healthy && (!pool || pool.includes(target.id)));
			if (!candidates.length)
				return {
					...base,
					action: action.type,
					delivery: "failover",
					targets: [],
					copies: [],
					unresolved: true,
					pool,
				};

			return {
				...base,
				action: action.type,
				delivery: "failover",
				targets: [asTarget(candidates[pick(candidates.length)], "primary")],
				copies: [],
				pool,
			};
		}

		case "primary_copy":
			return {
				...base,
				action: action.type,
				delivery: "failover",
				targets: [named(action.primary, "primary")],
				// A disabled target is skipped rather than waited for: a copy is optional.
				copies: action.copies.filter((id) => byId.get(id)?.enabled !== false).map((id) => named(id, "copy")),
			};
	}
}

/** A group with no rules, no default action and the default mode needs no target data: it behaves as before routing existed. */
const plainFailover = (group: GroupRouting) => !group.rules.length && !group.defaultAction && group.mode === "single";

export async function loadGroupRouting(db: Pool | PoolClient, groupId: string): Promise<GroupRouting | undefined> {
	const row = (await db.query("SELECT version,mode,routing_rules,default_action FROM payloadbay.target_group WHERE id=$1", [groupId])).rows[0];
	if (!row) return undefined;

	return {
		version: row.version,
		mode: row.mode,
		rules: routingRules.parse(row.routing_rules),
		defaultAction: row.default_action ? routingAction.parse(row.default_action) : null,
	};
}

export async function loadGroupTargets(db: Pool | PoolClient, groupId: string): Promise<GroupTarget[]> {
	return (await db.query(`SELECT t.id,t.name,t.kind,t.position,t.enabled,${healthSql("t")} AS healthy FROM payloadbay.target t WHERE t.group_id=$1 ORDER BY t.position,t.id`, [groupId])).rows;
}

/** Decide where an event of this group goes, now. */
export async function decideRouting(db: Pool | PoolClient, groupId: string, context: RoutingContext, pick?: (limit: number) => number) {
	const group = await loadGroupRouting(db, groupId);
	if (!group) return undefined;
	const targets = plainFailover(group) ? [] : await loadGroupTargets(db, groupId);

	return evaluateRouting(group, context, targets, pick);
}

/**
 * The decision when the ingress script named its targets with `setTarget`: the group's rules are skipped and delivery is
 * a failover among the named targets that exist. When none exists yet the decision stays unresolved and the worker looks
 * the names up again, so an event never moves to a target the script did not name.
 */
export async function scriptDecision(db: Pool | PoolClient, groupId: string, names: string[]): Promise<RoutingDecision | undefined> {
	const group = await loadGroupRouting(db, groupId);
	if (!group) return undefined;
	const wanted = [...new Set(names.map((name) => name.trim()))];
	const base = {
		version: 1 as const,
		groupVersion: group.version,
		source: "script" as const,
		ruleIndex: null,
		ruleName: null,
		action: "target" as const,
		delivery: "failover" as const,
		copies: [],
		names: wanted,
	};
	const found = namedTargets(await loadGroupTargets(db, groupId), wanted);
	if (!found.length) return { ...base, targets: [], unresolved: true };

	return { ...base, targets: found };
}

/** The group's targets with one of these names, in the order the names were given. */
function namedTargets(targets: GroupTarget[], names: string[]) {
	return names.flatMap((name) => targets.filter((target) => target.name === name)).map((target) => asTarget(target, "primary"));
}

/** Look up the named targets of an unresolved script decision again. Undefined while none of them exists. */
export async function resolveNamed(db: Pool | PoolClient, groupId: string, decision: RoutingDecision): Promise<RoutingDecision | undefined> {
	const found = namedTargets(await loadGroupTargets(db, groupId), decision.names ?? []);
	if (!found.length) return undefined;
	const resolved: RoutingDecision = { ...decision, targets: found };
	delete resolved.unresolved;

	return resolved;
}

/** The decision for one copy of a primary decision: a single target, delivered like a failover of one. */
export function copyDecision(decision: RoutingDecision, copy: DecisionTarget): RoutingDecision {
	return {
		...decision,
		action: "copy",
		delivery: "failover",
		targets: [{ ...copy, role: "copy" }],
		copies: [],
	};
}

/** Pick, once, among the healthy targets of an unresolved random decision. Undefined while none is healthy. */
export async function resolveRandom(db: Pool | PoolClient, groupId: string, decision: RoutingDecision, pick: (limit: number) => number = (limit) => randomInt(limit)): Promise<RoutingDecision | undefined> {
	const candidates = (await loadGroupTargets(db, groupId)).filter((target) => target.enabled && target.healthy && (!decision.pool || decision.pool.includes(target.id)));
	if (!candidates.length) return undefined;
	const chosen = candidates[pick(candidates.length)];
	const resolved: RoutingDecision = { ...decision, targets: [asTarget(chosen, "primary")] };
	delete resolved.unresolved;

	return resolved;
}

/**
 * Create the primary execution of an event and one execution per copy, and schedule them. Copies are separate
 * executions with their own lease, attempts and retries, so a failing or hanging copy cannot touch the primary.
 */
export async function createExecutions(
	db: PoolClient,
	input: {
		eventId: string;
		endpointId: string;
		publicationId: string;
		maxAttempts: number;
		priority: number;
		replayOfId?: string | null;
		decision: RoutingDecision | null;
	},
) {
	const primary = (await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id,replay_of_id,max_attempts,routing_decision) VALUES($1,$2,$3,$4,$5,$6) RETURNING *", [input.eventId, input.endpointId, input.publicationId, input.replayOfId ?? null, input.maxAttempts, input.decision && JSON.stringify(input.decision)])).rows[0];
	await recordEndpointUsage(db, input.endpointId, "execution.created", primary.id);
	await scheduleDispatch(db, primary, input.priority);
	for (const copy of input.decision?.copies ?? []) {
		const row = (await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id,role,copy_of_id,max_attempts,routing_decision) VALUES($1,$2,$3,'copy',$4,$5,$6) RETURNING *", [input.eventId, input.endpointId, input.publicationId, primary.id, input.maxAttempts, JSON.stringify(copyDecision(input.decision!, copy))])).rows[0];
		await recordEndpointUsage(db, input.endpointId, "execution.created", row.id);
		await scheduleDispatch(db, row, input.priority);
	}

	return primary;
}
