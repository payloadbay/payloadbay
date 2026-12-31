import type { Pool, PoolClient } from "pg";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { transaction } from "./db.ts";
import { requirePermission } from "./membership.ts";
import type { Actor } from "./authorization.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { decryptPrivate, encryptPrivate } from "./private-crypto.ts";
import { healthSql, craneStateSql, storedDeliveryHeaders, targetKinds, type TargetRecord } from "./target-kinds.ts";
import { assertAuthority, scheduleDispatch, type Authority } from "./execution-lease.ts";
import { appendChange } from "./changes.ts";
import { assertTargetUrl, isBlockedTarget, logBlockedTarget, targetFetch, readLimited } from "./target-fetch.ts";
import { limitRequests } from "./request-limits.ts";
import { assertTargetCapacity } from "./organization-policy.ts";
import { actionProblem, actionTargets, routingAction, routingRules, type RoutingAction, type RoutingRule } from "../../contracts/src/routing.ts";
import type { TargetTestInput } from "../../contracts/src/flow-test.ts";
import { resolveNamed, resolveRandom, type RoutingDecision } from "./routing.ts";
import { ensureGroupDrafts, insertNativeRevision } from "./publication.ts";
import { recordEndpointUsage } from "./usage.ts";
import { postMessage, projectConnections } from "./flow-connections.ts";

/** Forwarding is native: the stored request is delivered as-is, with no sandbox script in the path. */

const hopHeaders = new Set(["host", "content-length", "connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade", "proxy-authorization", "proxy-connection", "expect"]);

export const forwardMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);

type CommonTargetInput = {
	name: string;
	deliveryHeaders?: Record<string, string>;
	position?: number;
	enabled?: boolean;
	healthIntervalSeconds?: number;
	deliveryTimeoutMs?: number;
};

export type HttpTargetInput = CommonTargetInput & {
	kind?: "http";
	deliveryUrl: string;
	/** Defaults to the delivery URL, checked for reachability (any answer below 500). */
	healthUrl?: string;
	healthHeaders?: Record<string, string>;
	healthTimeoutMs?: number;
};

export type CraneTargetInput = CommonTargetInput & { kind: "crane"; deliveryUrl?: string | null };

export type TargetInput = HttpTargetInput | CraneTargetInput;

/**
 * A stored target URL. The deployment's address policy covers the URLs this server connects to. A Crane target's local URL is only
 * reached by the Crane, from its own host, so private addresses are fine there; metadata and reserved ranges stay refused.
 */
function httpUrl(value: string, label: "delivery" | "health check" | "local") {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new AppError("invalid_target", 400, `Provide an HTTP or HTTPS ${label} URL`);
	}

	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new AppError("invalid_target", 400, `Provide an HTTP or HTTPS ${label} URL without embedded credentials`);

	if (label === "local") assertTargetUrl(url, label, true);
	else assertTargetUrl(url, label);

	return url.toString();
}

function headerMap(value: Record<string, string> | undefined) {
	if (!value || !Object.keys(value).length) return null;
	let headers: Headers;
	try {
		headers = new Headers(value);
	} catch {
		throw new AppError("invalid_headers", 400, "Provide valid HTTP headers");
	}

	const normalized = Object.fromEntries(headers);
	if (Buffer.byteLength(JSON.stringify(normalized)) > 8192) throw new AppError("invalid_headers", 400, "Headers exceed 8 KiB");

	return normalized;
}

export type GroupMode = "single" | "broadcast";

function groupMode(value: string) {
	if (value !== "single" && value !== "broadcast") throw new AppError("invalid_input", 400, "Delivery mode must be single or broadcast");

	return value;
}

type GroupRoutingInput = { routingRules?: RoutingRule[]; defaultAction?: RoutingAction | null };

/**
 * Strict write-side validation of routing: the contract schema (limits, shapes, operators) and then the data it cannot
 * know: every referenced target must belong to this group.
 */
async function validatedRouting(db: Pool | PoolClient, groupId: string | null, input: GroupRoutingInput) {
	const parsedRules = input.routingRules === undefined ? undefined : routingRules.safeParse(input.routingRules);
	if (parsedRules && !parsedRules.success) throw new AppError("invalid_routing", 400, parsedRules.error.issues[0].message);
	const parsedDefault = input.defaultAction ? routingAction.safeParse(input.defaultAction) : undefined;
	if (parsedDefault && !parsedDefault.success) throw new AppError("invalid_routing", 400, parsedDefault.error.issues[0].message);
	const rules = parsedRules?.data;
	const defaultAction = parsedDefault?.data;
	for (const action of [...(rules ?? []).map((rule) => rule.then), ...(defaultAction ? [defaultAction] : [])]) {
		const problem = actionProblem(action);
		if (problem) throw new AppError("invalid_routing", 400, problem);
	}

	const referenced = [...new Set([...(rules ?? []).flatMap((rule) => actionTargets(rule.then)), ...(defaultAction ? actionTargets(defaultAction) : [])])];
	if (referenced.length) {
		const found = groupId ? (await db.query("SELECT id FROM payloadbay.target WHERE group_id=$1 AND id=ANY($2::uuid[])", [groupId, referenced])).rows.length : 0;
		if (found !== referenced.length) throw new AppError("invalid_routing", 400, "Routing rules can only refer to targets of this group");
	}

	return { rules, defaultAction };
}

/** Every target id the stored routing of a group refers to. */
function referencedTargets(row: Record<string, unknown>) {
	const rules = (row.routing_rules as RoutingRule[] | null) ?? [];
	const fallback = row.default_action as RoutingAction | null;

	return new Set([...rules.flatMap((rule) => actionTargets(rule.then)), ...(fallback ? actionTargets(fallback) : [])]);
}

const groupView = (row: Record<string, unknown>) => ({
	maxWaitSeconds: row.max_wait_seconds as number,
	mode: row.mode as GroupMode,
	routingRules: (row.routing_rules as RoutingRule[]) ?? [],
	defaultAction: (row.default_action as RoutingAction | null) ?? null,
	version: row.version as number,
});

function bounded(value: number | undefined, fallback: number, min: number, max: number, label: string) {
	const next = value ?? fallback;
	if (!Number.isInteger(next) || next < min || next > max) throw new AppError("invalid_input", 400, `${label} must be a whole number from ${min} to ${max}`);

	return next;
}

/** Columns for a target as clients see it: the stored row plus health as it is right now, which for a Crane target is derived. */
const targetColumns = `t.*,${healthSql("t")} AS effective_healthy,${craneStateSql("t")} AS crane_state,
 (SELECT b.credential_id FROM payloadbay.runner_credential_target b WHERE b.target_id=t.id) AS crane_credential_id`;

function targetView(row: Record<string, unknown>) {
	const crane = row.kind === "crane";
	const state = row.crane_state as string | null;

	return {
		id: row.id as string,
		groupId: row.group_id as string,
		name: row.name as string,
		kind: row.kind as "http" | "crane",
		position: row.position as number,
		enabled: row.enabled as boolean,
		deliveryUrl: (row.delivery_url as string | null) ?? null,
		healthUrl: (row.health_url as string | null) ?? null,
		hasDeliveryHeaders: row.delivery_headers !== null,
		hasHealthHeaders: row.health_headers !== null,
		healthIntervalSeconds: row.health_interval_seconds as number,
		healthTimeoutMs: row.health_timeout_ms as number,
		deliveryTimeoutMs: row.delivery_timeout_ms as number,
		...(crane
			? {
					crane: {
						hasCredential: row.crane_credential_id !== null,
						credentialId: (row.crane_credential_id as string | null) ?? null,
						state: state as "never_connected" | "connected" | "disconnected" | "delivery_failed",
						lastSeenAt: (row.runner_seen_at as Date | null)?.toISOString() ?? null,
					},
				}
			: {}),
		health: {
			healthy: row.effective_healthy as boolean,
			lastCheckedAt: ((crane ? row.runner_seen_at : row.last_checked_at) as Date | null)?.toISOString() ?? null,
			lastStatus: (row.last_status as number | null) ?? null,
			lastError: crane ? (row.effective_healthy ? null : ((row.last_error as string | null) ?? "crane_" + state)) : ((row.last_error as string | null) ?? null),
			consecutiveFailures: row.consecutive_failures as number,
			changedAt: (row.health_changed_at as Date).toISOString(),
		},
	};
}

async function loadTarget(db: Pool | PoolClient, targetId: string) {
	return targetView((await db.query(`SELECT ${targetColumns} FROM payloadbay.target t WHERE t.id=$1`, [targetId])).rows[0]);
}

async function groupFor(db: Pool | PoolClient, actor: Actor, groupId: string, permission: "metadata.read" | "destinations.configure") {
	const group = (await db.query("SELECT * FROM payloadbay.target_group WHERE id=$1", [groupId])).rows[0];
	if (!group) throw new AppError("not_found", 404, "Target group unavailable");
	await requirePermission(db, actor, { type: "project", id: group.project_id }, permission);

	return group;
}

/**
 * Create a group. With `target`, its first target is created in the same transaction, so a destination never exists
 * without the target it was created for when that target is refused.
 */
export async function createTargetGroup(
	pool: Pool,
	actor: Actor,
	input: {
		projectId: string;
		name: string;
		maxWaitSeconds?: number;
		mode?: GroupMode;
		target?: TargetInput;
	} & GroupRoutingInput,
	encryptionKey?: string,
) {
	if (!input.name.trim() || input.name.length > 100) throw new AppError("invalid_input", 400, "Provide a target group name");
	const mode = groupMode(input.mode ?? "single");
	const maxWaitSeconds = bounded(input.maxWaitSeconds, 86400, 60, 2592000, "Time limit");
	if (input.target && encryptionKey === undefined) throw Error("Creating a target needs the encryption key");
	const target = input.target ? targetValues(input.target) : null;

	return transaction(pool, async (db) => {
		await requirePermission(db, actor, { type: "project", id: input.projectId }, "destinations.configure");
		// A new group has no targets yet, so only rules that need none (or a default that needs none) can be stored.
		const routing = await validatedRouting(db, null, input);
		const group = (await db.query("INSERT INTO payloadbay.target_group(project_id,name,max_wait_seconds,mode,routing_rules,default_action) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,project_id,name,max_wait_seconds,mode,routing_rules,default_action,version", [input.projectId, input.name.trim(), maxWaitSeconds, mode, JSON.stringify(routing.rules ?? []), routing.defaultAction ? JSON.stringify(routing.defaultAction) : null])).rows[0];
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'target_group.created',$3)", [actor.userId, input.projectId, group.id]);
		const targets = target ? [await insertTarget(db, actor, encryptionKey!, input.projectId, group.id, target, target.position ?? 1)] : [];

		return {
			id: group.id as string,
			projectId: group.project_id as string,
			name: group.name as string,
			...groupView(group),
			targets,
		};
	}).catch((error) => {
		if (error?.code === "23505") throw new AppError("name_conflict", 409, "A target group with this name already exists in the project");
		throw error;
	});
}

export async function listTargetGroups(pool: Pool, actor: Actor, projectId: string) {
	await requirePermission(pool, actor, { type: "project", id: projectId }, "metadata.read");
	const groups = (await pool.query("SELECT id,name,max_wait_seconds,mode,routing_rules,default_action,version FROM payloadbay.target_group WHERE project_id=$1 ORDER BY name,id LIMIT 200", [projectId])).rows;
	const targets = (await pool.query(`SELECT ${targetColumns} FROM payloadbay.target t JOIN payloadbay.target_group g ON g.id=t.group_id WHERE g.project_id=$1 ORDER BY t.group_id,t.position,t.id`, [projectId])).rows;

	return groups.map((group) => ({
		id: group.id as string,
		name: group.name as string,
		...groupView(group),
		targets: targets.filter((t) => t.group_id === group.id).map(targetView),
	}));
}

export async function getTargetGroup(pool: Pool, actor: Actor, groupId: string) {
	const group = await groupFor(pool, actor, groupId, "metadata.read");
	const targets = (await pool.query(`SELECT ${targetColumns} FROM payloadbay.target t WHERE t.group_id=$1 ORDER BY t.position,t.id`, [groupId])).rows;

	return {
		id: group.id as string,
		projectId: group.project_id as string,
		name: group.name as string,
		...groupView(group),
		targets: targets.map(targetView),
	};
}

export async function updateTargetGroup(
	pool: Pool,
	actor: Actor,
	input: {
		id: string;
		name?: string;
		maxWaitSeconds?: number;
		mode?: GroupMode;
	} & GroupRoutingInput,
) {
	return transaction(pool, async (db) => {
		const group = await groupFor(db, actor, input.id, "destinations.configure");
		const name = input.name === undefined ? group.name : input.name.trim();
		if (!name || name.length > 100) throw new AppError("invalid_input", 400, "Provide a target group name");
		const maxWaitSeconds = bounded(input.maxWaitSeconds, group.max_wait_seconds, 60, 2592000, "Time limit");
		const mode = input.mode === undefined ? (group.mode as GroupMode) : groupMode(input.mode);
		const routing = await validatedRouting(db, input.id, input);
		const rules = routing.rules ?? group.routing_rules;
		const defaultAction = input.defaultAction === undefined ? group.default_action : (routing.defaultAction ?? null);
		const updated = (await db.query("UPDATE payloadbay.target_group SET name=$2,max_wait_seconds=$3,mode=$4,routing_rules=$5,default_action=$6,version=version+1 WHERE id=$1 RETURNING id,name,max_wait_seconds,mode,routing_rules,default_action,version", [input.id, name, maxWaitSeconds, mode, JSON.stringify(rules), defaultAction ? JSON.stringify(defaultAction) : null])).rows[0];
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'target_group.updated',$3)", [actor.userId, group.project_id, group.id]);

		return {
			id: updated.id as string,
			name: updated.name as string,
			...groupView(updated),
		};
	}).catch((error) => {
		if (error?.code === "23505") throw new AppError("name_conflict", 409, "A target group with this name already exists in the project");
		throw error;
	});
}

export async function deleteTargetGroup(pool: Pool, actor: Actor, groupId: string) {
	await transaction(pool, async (db) => {
		const group = await groupFor(db, actor, groupId, "destinations.configure");
		if ((await db.query("SELECT 1 FROM payloadbay.endpoint WHERE forward_group_id=$1 LIMIT 1", [groupId])).rowCount) throw new AppError("group_in_use", 409, "Detach or delete the forwarding endpoints before deleting this group");
		await db.query("DELETE FROM payloadbay.target_group WHERE id=$1", [groupId]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'target_group.deleted',$3)", [actor.userId, group.project_id, groupId]);
	});
}

/** Checks a new target's input and normalizes it into the values to store. */
function targetValues(input: TargetInput) {
	if (!input.name.trim() || input.name.length > 100) throw new AppError("invalid_input", 400, "Provide a target name");
	const kind = input.kind ?? "http";
	if (kind !== "http" && kind !== "crane") throw new AppError("invalid_target", 400, "Provide a supported target kind");
	const http = kind === "http" ? (input as HttpTargetInput) : undefined;
	if (kind === "crane" && ["healthUrl", "healthHeaders", "healthTimeoutMs"].some((field) => field in input)) throw new AppError("invalid_target", 400, "A Crane target has no health check; it is healthy while its Crane is connected");
	const craneUrl = kind === "crane" ? (input as CraneTargetInput).deliveryUrl : undefined;
	const deliveryUrl = http ? httpUrl(http.deliveryUrl, "delivery") : craneUrl ? httpUrl(craneUrl, "local") : null;
	const position = input.position;
	if (position !== undefined && (!Number.isInteger(position) || position < 1 || position > 1000)) throw new AppError("invalid_input", 400, "Position must be a whole number from 1 to 1000");

	return {
		name: input.name.trim(),
		kind,
		position,
		enabled: input.enabled ?? true,
		deliveryUrl,
		healthUrl: http ? (http.healthUrl ? httpUrl(http.healthUrl, "health check") : deliveryUrl) : null,
		deliveryHeaders: headerMap(input.deliveryHeaders),
		healthHeaders: headerMap(http?.healthHeaders),
		interval: bounded(input.healthIntervalSeconds, 15, 2, 3600, "Health interval"),
		healthTimeout: bounded(http?.healthTimeoutMs, 5000, 200, 30000, "Health timeout"),
		deliveryTimeout: bounded(input.deliveryTimeoutMs, 15000, 1000, 60000, "Delivery timeout"),
	};
}

async function insertTarget(db: PoolClient, actor: Actor, encryptionKey: string, projectId: string, groupId: string, values: ReturnType<typeof targetValues>, position: number) {
	await assertTargetCapacity(db, projectId);
	const row = (
		await db.query(
			`INSERT INTO payloadbay.target(group_id,name,kind,position,enabled,delivery_url,delivery_headers,health_url,health_headers,health_interval_seconds,health_timeout_ms,delivery_timeout_ms)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
			[groupId, values.name, values.kind, position, values.enabled, values.deliveryUrl, values.deliveryHeaders && encryptPrivate(values.deliveryHeaders, encryptionKey), values.healthUrl, values.healthHeaders && encryptPrivate(values.healthHeaders, encryptionKey), values.interval, values.healthTimeout, values.deliveryTimeout],
		)
	).rows[0];
	await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'target.created',$3)", [actor.userId, projectId, row.id]);

	return loadTarget(db, row.id);
}

export async function addTarget(pool: Pool, actor: Actor, encryptionKey: string, groupId: string, input: TargetInput) {
	const values = targetValues(input);

	return transaction(pool, async (db) => {
		const group = await groupFor(db, actor, groupId, "destinations.configure");
		await db.query("SELECT id FROM payloadbay.target_group WHERE id=$1 FOR UPDATE", [groupId]);
		const position = values.position ?? ((await db.query("SELECT COALESCE(max(position),0)+1 AS next FROM payloadbay.target WHERE group_id=$1", [groupId])).rows[0].next as number);
		if (!Number.isInteger(position) || position < 1 || position > 1000) throw new AppError("invalid_input", 400, "Position must be a whole number from 1 to 1000");

		return insertTarget(db, actor, encryptionKey, group.project_id, groupId, values, position);
	}).catch((error) => {
		if (error?.code === "23505") throw new AppError("name_conflict", 409, "A target with this name already exists in the group");
		throw error;
	});
}

export async function updateTarget(pool: Pool, actor: Actor, encryptionKey: string, targetId: string, input: Partial<Omit<HttpTargetInput, "kind" | "deliveryUrl">> & { deliveryUrl?: string | null }) {
	return transaction(pool, async (db) => {
		const current = (await db.query("SELECT * FROM payloadbay.target WHERE id=$1 FOR UPDATE", [targetId])).rows[0];
		if (!current) throw new AppError("not_found", 404, "Target unavailable");
		const group = await groupFor(db, actor, current.group_id, "destinations.configure");
		const name = input.name === undefined ? current.name : input.name.trim();
		if (!name || name.length > 100) throw new AppError("invalid_input", 400, "Provide a target name");
		if (current.kind === "crane" && ["healthUrl", "healthHeaders", "healthTimeoutMs"].some((field) => input[field as keyof typeof input] !== undefined)) throw new AppError("invalid_target", 400, "A Crane target has no health check; it is healthy while its Crane is connected");
		if (current.kind === "http" && input.deliveryUrl === null) throw new AppError("invalid_target", 400, "Provide an HTTP or HTTPS delivery URL");
		const deliveryUrl = input.deliveryUrl === undefined ? current.delivery_url : input.deliveryUrl === null ? null : httpUrl(input.deliveryUrl, current.kind === "crane" ? "local" : "delivery");
		// A Crane shared by several targets learns each target's address from its URL, so a shared target keeps one.
		if (current.kind === "crane" && deliveryUrl === null && current.delivery_url !== null && (await db.query("SELECT 1 FROM payloadbay.runner_credential_target b WHERE b.credential_id=(SELECT credential_id FROM payloadbay.runner_credential_target WHERE target_id=$1) HAVING count(*)>1", [targetId])).rowCount) throw new AppError("crane_url_required", 409, "This target shares a Crane with other targets, so it needs a local URL");
		// A check of the delivery URL follows the delivery URL when it changes.
		const followsDelivery = current.kind === "http" && current.health_url === current.delivery_url;
		const healthUrl = input.healthUrl === undefined ? (followsDelivery ? deliveryUrl : current.health_url) : httpUrl(input.healthUrl, "health check");
		// Supplying headers replaces them; an empty object removes them.
		const deliveryHeaders = input.deliveryHeaders === undefined ? current.delivery_headers : ((headers) => headers && encryptPrivate(headers, encryptionKey))(headerMap(input.deliveryHeaders));
		const healthHeaders = input.healthHeaders === undefined ? current.health_headers : ((headers) => headers && encryptPrivate(headers, encryptionKey))(headerMap(input.healthHeaders));
		const interval = bounded(input.healthIntervalSeconds, current.health_interval_seconds, 2, 3600, "Health interval");
		const healthTimeout = bounded(input.healthTimeoutMs, current.health_timeout_ms, 200, 30000, "Health timeout");
		const deliveryTimeout = bounded(input.deliveryTimeoutMs, current.delivery_timeout_ms, 1000, 60000, "Delivery timeout");
		const position = input.position ?? current.position;
		if (!Number.isInteger(position) || position < 1 || position > 1000) throw new AppError("invalid_input", 400, "Position must be a whole number from 1 to 1000");
		// A changed health definition invalidates the stored result, so the target must prove itself again.
		const changedHealth = current.kind === "http" && (healthUrl !== current.health_url || input.healthHeaders !== undefined);
		await db.query(
			`UPDATE payloadbay.target SET name=$2,position=$3,enabled=$4,delivery_url=$5,delivery_headers=$6,health_url=$7,health_headers=$8,health_interval_seconds=$9,health_timeout_ms=$10,delivery_timeout_ms=$11,
 healthy=CASE WHEN $12 THEN false ELSE healthy END,next_check_at=CASE WHEN $12 THEN clock_timestamp() ELSE next_check_at END,version=version+1 WHERE id=$1`,
			[targetId, name, position, input.enabled ?? current.enabled, deliveryUrl, deliveryHeaders, healthUrl, healthHeaders, interval, healthTimeout, deliveryTimeout, changedHealth],
		);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'target.updated',$3)", [actor.userId, group.project_id, targetId]);

		return loadTarget(db, targetId);
	}).catch((error) => {
		if (error?.code === "23505") throw new AppError("name_conflict", 409, "A target with this name already exists in the group");
		throw error;
	});
}

export async function removeTarget(pool: Pool, actor: Actor, targetId: string) {
	await transaction(pool, async (db) => {
		const current = (await db.query("SELECT group_id FROM payloadbay.target WHERE id=$1 FOR UPDATE", [targetId])).rows[0];
		if (!current) throw new AppError("not_found", 404, "Target unavailable");
		const group = await groupFor(db, actor, current.group_id, "destinations.configure");
		if (referencedTargets(group).has(targetId)) throw new AppError("target_in_routing", 409, "Remove this target from the group's routing rules before deleting it");
		await db.query("DELETE FROM payloadbay.target WHERE id=$1", [targetId]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'target.deleted',$3)", [actor.userId, group.project_id, targetId]);
	});
}

/**
 * Create an endpoint whose events are forwarded to a target group. Publications are immutable and every event
 * references one, so a forwarding endpoint gets a synthetic publication with no compiled scripts; ingress and
 * delivery for it never enter the sandbox.
 */
export async function createForwardEndpoint(
	pool: Pool,
	actor: Actor,
	input: {
		projectId: string;
		name: string;
		slug: string;
		groupId: string;
		priority?: 0 | 50;
	},
) {
	if (!input.name.trim() || input.name.length > 100 || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.slug)) throw new AppError("invalid_input", 400, "Provide a name and lowercase slug");

	return transaction(pool, async (db) => {
		await requirePermission(db, actor, { type: "project", id: input.projectId }, "endpoints.configure");
		const group = (await db.query("SELECT id FROM payloadbay.target_group WHERE id=$1 AND project_id=$2", [input.groupId, input.projectId])).rows[0];
		if (!group) throw new AppError("not_found", 404, "Target group unavailable");
		const endpoint = (await db.query("INSERT INTO payloadbay.endpoint(project_id,name,slug,ingress_key,priority,forward_group_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,name,slug,ingress_key", [input.projectId, input.name.trim(), input.slug, randomBytes(24).toString("base64url"), input.priority ?? 0, input.groupId])).rows[0];
		const digest = createHash("sha256")
			.update("native-forward:" + input.groupId)
			.digest("hex");
		const revisions = [await insertNativeRevision(db, "ingress", input.groupId), await insertNativeRevision(db, "processing", input.groupId)];
		// Empty drafts: the route runs no script until someone publishes an ingress script for it.
		await ensureGroupDrafts(db, { id: endpoint.id, forward_group_id: input.groupId });
		const publication = (await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,shared_versions,dependency_digest,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id", [endpoint.id, revisions[0], revisions[1], JSON.stringify({ ingress: { sdkVersion: "native" }, processing: { sdkVersion: "native" } }), digest, actor.userId])).rows[0];
		await db.query("UPDATE payloadbay.endpoint SET active_publication_id=$1,config_version=config_version+1 WHERE id=$2", [publication.id, endpoint.id]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'endpoint.created',$3)", [actor.userId, input.projectId, endpoint.id]);
		await appendChange(db, { scope: { type: "project", id: input.projectId }, kind: "configuration.changed", resourceId: endpoint.id });

		return {
			id: endpoint.id as string,
			name: endpoint.name as string,
			slug: endpoint.slug as string,
			ingressKey: endpoint.ingress_key as string,
			groupId: input.groupId,
			publicationId: publication.id as string,
		};
	}).catch((error) => {
		if (error?.code === "23505") throw new AppError("slug_conflict", 409, "This slug is already used in the project");
		throw error;
	});
}

/**
 * How a delivery run ended. `defer` tries again after `delayMs`. `wait` parks the execution: no target it may use is
 * healthy, so nothing polls it; it is woken when one is (`wakeWaitingExecutions`), and `delayMs` is when its time limit
 * ends it.
 */
export type ForwardOutcome = { kind: "complete" } | { kind: "fail"; reason: string } | { kind: "defer"; delayMs: number } | { kind: "wait"; delayMs: number };

/** A delivery attempt either reached the application, was refused by it, or never got a usable answer. */
function classify(status: number | undefined): "delivered" | "rejected" | "target_failure" {
	if (status === undefined) return "target_failure";
	if (status >= 200 && status < 300) return "delivered";
	if (status === 408 || status === 425 || status === 429 || status >= 500 || status < 200 || (status >= 300 && status < 400)) return "target_failure";

	return "rejected";
}

/** The headers a target receives: the stored request headers without hop-by-hop ones, the target's own headers, and the Payload Bay delivery headers. */
export function forwardedHeaders(
	stored: Record<string, string>,
	overrides: Record<string, string> | null,
	ids: {
		eventId: string;
		executionId: string;
		attempt: number;
		role?: "primary" | "copy";
	},
) {
	const headers = new Headers();
	for (const [name, value] of Object.entries(stored)) {
		if (hopHeaders.has(name.toLowerCase())) continue;
		try {
			headers.set(name, value);
		} catch {
			// A stored header that is not representable cannot be forwarded; the body and signature headers still are.
		}
	}

	for (const [name, value] of Object.entries(overrides ?? {})) headers.set(name, value);
	headers.set("x-payloadbay-event-id", ids.eventId);
	headers.set("x-payloadbay-delivery-id", ids.executionId);
	headers.set("x-payloadbay-attempt", String(ids.attempt));
	// A receiver can tell a copy from the delivery that decides the event.
	if (ids.role === "copy") headers.set("x-payloadbay-delivery-role", "copy");

	return headers;
}

type ForwardContext = {
	execution_id: string;
	attempt_number: number;
	max_attempts: number;
	event_id: string;
	original_body: Buffer;
	headers: Record<string, string>;
	/** Set when the processing script handed delivery a different content type than the request's. */
	processed_content_type: string | null;
	request_method: string;
	expired: boolean;
	/** The route's time to live ended (as opposed to the group's delivery time limit). */
	ttl_expired: boolean;
	/** When the route's time to live ends, on this process's monotonic clock, or null when the route has none. */
	ttlDeadline: number | null;
	group_id: string;
	mode: GroupMode;
	role: "primary" | "copy";
	routing_decision: RoutingDecision | null;
};

type ForwardOptions = {
	encryptionKey: string;
	authority: Authority;
	signal?: AbortSignal;
	defaultDeferMs?: number;
};

/** Send the stored request to one target and record the attempt. Failure to reach the target is an outcome, not an exception. */
async function deliverOnce(pool: Pool, options: ForwardOptions, context: ForwardContext, target: TargetRecord, attemptNumber: number) {
	const { authority } = options;
	const body = Buffer.from(context.original_body);
	const method = forwardMethods.has(String(context.request_method).toUpperCase()) ? String(context.request_method).toUpperCase() : "POST";
	const operationId = "target:" + target.id + ":" + randomUUID();
	const attemptId = randomUUID();
	const received = context.processed_content_type ? { ...Object.fromEntries(Object.entries(context.headers).filter(([name]) => name.toLowerCase() !== "content-type")), "content-type": context.processed_content_type } : context.headers;
	const headers = forwardedHeaders(received, storedDeliveryHeaders(target, options.encryptionKey), {
		eventId: context.event_id,
		executionId: context.execution_id,
		attempt: attemptNumber,
		role: context.role,
	});
	await transaction(pool, async (db) => {
		await assertAuthority(db, authority, true);
		await db.query("INSERT INTO payloadbay.managed_operation(execution_id,operation_id,input_digest,generation,state) VALUES($1,$2,$3,$4,'sending')", [authority.executionId, operationId, createHash("sha256").update(body).digest("hex"), authority.generation]);
		await db.query("INSERT INTO payloadbay.delivery_attempt(id,execution_id,operation_id,execution_attempt,generation,target_id,target_name,target_kind) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [attemptId, authority.executionId, operationId, attemptNumber, authority.generation, target.id, target.name, target.kind]);
		// Usage counts every outgoing attempt, the same number the route overview and the events list show.
		const owner = (await db.query("SELECT endpoint_id FROM payloadbay.execution WHERE id=$1", [authority.executionId])).rows[0];
		if (owner) await recordEndpointUsage(db, owner.endpoint_id, "delivery.attempt.started", attemptId);
	});

	const started = performance.now();
	const delivered = await targetKinds[target.kind].deliver(pool, target, {
		attemptId,
		authority,
		operationId,
		method,
		headers,
		body,
		encryptionKey: options.encryptionKey,
		ttlRemainingMs: context.ttlDeadline === null ? null : Math.max(1, Math.ceil(context.ttlDeadline - performance.now())),
		signal: options.signal,
	});
	const { status, networkError } = delivered;
	const outcome = classify(status);
	const response = delivered.response;
	await transaction(pool, async (db) => {
		await db.query("UPDATE payloadbay.delivery_attempt SET ended_at=clock_timestamp(),status_code=$2,network_error=$3,response_digest=$4,response_body=$5,duration_ms=$6 WHERE id=$1", [attemptId, status ?? null, networkError ?? null, createHash("sha256").update(response).digest("hex"), response.subarray(0, 65536), Math.round(performance.now() - started)]);
		await db.query("UPDATE payloadbay.managed_operation SET state=$3,result=$4::jsonb,successful_attempt_id=$5 WHERE execution_id=$1 AND operation_id=$2", [authority.executionId, operationId, outcome === "delivered" ? "succeeded" : "failed", JSON.stringify({ ok: outcome === "delivered", status: status ?? null, networkError: networkError ?? null }), outcome === "delivered" ? attemptId : null]);
	});
	if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");

	return {
		outcome,
		status,
		networkError,
		blocked: delivered.blocked === true,
	};
}

/**
 * SQL for the moment a run's delivery window starts, for an `execution` aliased `run` and its `event` aliased `event`. The time
 * limits of the group and the route count from when the event was received; a replay, and every copy it makes, gets the full
 * window again from the moment of the replay. Everything that computes or shows a deadline uses this.
 */
export const deliveryWindowStartSql = (run: string, event: string) => `(CASE WHEN COALESCE(${run}.replay_of_id,(SELECT source.replay_of_id FROM payloadbay.execution source WHERE source.id=${run}.copy_of_id)) IS NULL THEN ${event}.received_at ELSE ${run}.created_at END)`;

/**
 * Deliver one stored event. In `single` mode the event goes to the first healthy target in priority order: failed
 * targets are marked unhealthy and the next one is tried, and with no healthy target the execution is deferred, not
 * failed, until the group's time limit. In `broadcast` mode every target receives it (see `broadcastEvent`).
 */
export async function forwardEvent(pool: Pool, options: ForwardOptions): Promise<ForwardOutcome> {
	const { authority } = options;
	const context = (
		await pool.query(
			`SELECT x.id AS execution_id,x.attempt_number,x.max_attempts,e.id AS event_id,COALESCE(x.processed_body,e.accepted_body) AS original_body,x.processed_content_type,e.headers,e.request_method,e.endpoint_id,ep.project_id,x.role,COALESCE(x.routing_decision,e.routing_decision) AS routing_decision,
 COALESCE((clock_timestamp()-w.started_at)>make_interval(secs=>ep.delivery_ttl_seconds),false) AS ttl_expired,
 (extract(epoch FROM (w.started_at+make_interval(secs=>ep.delivery_ttl_seconds)-clock_timestamp()))*1000)::float8 AS ttl_remaining_ms,
 (clock_timestamp()-w.started_at)>make_interval(secs=>LEAST(g.max_wait_seconds,COALESCE(ep.delivery_ttl_seconds,g.max_wait_seconds))) AS expired,g.id AS group_id,
 (extract(epoch FROM (w.started_at+make_interval(secs=>LEAST(g.max_wait_seconds,COALESCE(ep.delivery_ttl_seconds,g.max_wait_seconds)))-clock_timestamp()))*1000)::float8 AS wait_remaining_ms,
 CASE WHEN g.mode='broadcast' OR EXISTS(SELECT 1 FROM payloadbay.execution_target et WHERE et.execution_id=x.id) THEN 'broadcast' ELSE 'single' END AS mode
 FROM payloadbay.execution x JOIN payloadbay.event e ON e.id=x.event_id JOIN payloadbay.endpoint ep ON ep.id=x.endpoint_id JOIN payloadbay.target_group g ON g.id=ep.forward_group_id CROSS JOIN LATERAL(SELECT ${deliveryWindowStartSql("x", "e")} AS started_at)w WHERE x.id=$1`,
			[authority.executionId],
		)
	).rows[0] as
		| (ForwardContext & {
				endpoint_id: string;
				project_id: string;
				ttl_remaining_ms: number | null;
				wait_remaining_ms: number;
		  })
		| undefined;
	if (!context) return { kind: "fail", reason: "forward_group_unavailable" };
	context.ttlDeadline = context.ttl_remaining_ms === null ? null : performance.now() + context.ttl_remaining_ms;
	// An execution without a stored decision (created before routing existed) follows the group mode, as it always did.
	let decision = context.routing_decision;
	if (decision?.connection) return deliverMessage(pool, options, context, decision.connection);
	if (decision?.unresolved) {
		if (context.expired) return { kind: "fail", reason: expiryReason(context) };
		// A random pick found no healthy target when the event was accepted, or none of the targets the script named
		// existed yet: resolve once, now, and keep the result.
		const resolved = decision.source === "script" ? await resolveNamed(pool, context.group_id, decision) : await resolveRandom(pool, context.group_id, decision);
		// A random pick waits for one of its targets to be healthy; named targets that do not exist yet are looked up again.
		if (!resolved) return decision.source === "script" ? { kind: "defer", delayMs: options.defaultDeferMs ?? 5000 } : { kind: "wait", delayMs: waitDelay(context.wait_remaining_ms) };
		await pool.query("UPDATE payloadbay.execution SET routing_decision=$2 WHERE id=$1", [authority.executionId, JSON.stringify(resolved)]);
		decision = resolved;
	}

	if (decision ? decision.delivery === "fanout" : context.mode === "broadcast") return broadcastEvent(pool, options, context, decision?.targets ?? null);
	if (context.expired) return { kind: "fail", reason: expiryReason(context) };
	const restricted = decision?.targets?.map((target) => target.id) ?? null;
	if (restricted && !(await pool.query("SELECT 1 FROM payloadbay.target WHERE group_id=$1 AND id=ANY($2::uuid[]) LIMIT 1", [context.group_id, restricted])).rowCount) return { kind: "fail", reason: "target_removed" };
	// Health is read per target by kind: a probe result for HTTP, Crane connectivity for a Crane.
	const targets = (await pool.query(`SELECT t.id,t.name,t.kind,t.position,t.delivery_url,t.delivery_headers,t.delivery_timeout_ms,t.health_interval_seconds,${healthSql("t")} AS healthy FROM payloadbay.target t WHERE t.group_id=$1 AND t.enabled AND ($2::uuid[] IS NULL OR t.id=ANY($2::uuid[])) ORDER BY t.position,t.id`, [context.group_id, restricted])).rows as (TargetRecord & { position: number })[];
	// "Prefer a connected Crane" (or HTTP) is a stable reordering: the preferred kind first, position within each kind.
	if (decision?.preferKind) targets.sort((a, b) => Number(b.kind === decision.preferKind) - Number(a.kind === decision.preferKind) || a.position - b.position);

	for (const target of targets.filter((t) => t.healthy)) {
		// An earlier target may have used up the rest of the time to live.
		if (ttlEnded(context)) return { kind: "fail", reason: "expired" };
		const { outcome, status, networkError } = await deliverOnce(pool, options, context, target, context.attempt_number);
		const kind = targetKinds[target.kind];
		if (outcome === "delivered") {
			await kind.succeeded(pool, target);

			return { kind: "complete" };
		}

		if (outcome === "rejected") return { kind: "fail", reason: "target_rejected_" + status };
		if (!cutShort(context, networkError)) await kind.failed(pool, target, status, networkError ?? "http_" + status);
	}

	if (ttlEnded(context)) return { kind: "fail", reason: "expired" };

	// Every target it may use is unhealthy now, including any that just failed: park until one is healthy again.
	return { kind: "wait", delayMs: waitDelay(context.wait_remaining_ms) };
}

/** When a parked execution's own dispatch runs: just after its time limit, and at least once an hour. */
function waitDelay(remainingMs: number) {
	return Math.min(3600000, Math.max(1000, Math.ceil(remainingMs) + 250));
}

/**
 * Post the message a flow wrote to its connection. The chat service gets only the message: the stored request headers,
 * which can hold signatures or tokens, stay here. An answer that says "not now" is tried again with growing pauses.
 */
async function deliverMessage(pool: Pool, options: ForwardOptions, context: ForwardContext & { endpoint_id: string; project_id: string }, connection: { id: string; name: string }): Promise<ForwardOutcome> {
	const { authority } = options;
	if (context.expired) return { kind: "fail", reason: expiryReason(context) };
	const [channel] = await projectConnections(pool, context.project_id, [connection.id]);
	if (!channel) return { kind: "fail", reason: "connection_removed" };
	const { url } = decryptPrivate<{ url: string }>(channel.encrypted_url, options.encryptionKey);
	const body = Buffer.from(context.original_body);
	const operationId = "connection:" + channel.id + ":" + randomUUID();
	const attemptId = randomUUID();
	const attempt = await transaction(pool, async (db) => {
		await assertAuthority(db, authority, true);
		const count = (await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt WHERE execution_id=$1", [authority.executionId])).rows[0].n + 1;
		await db.query("INSERT INTO payloadbay.managed_operation(execution_id,operation_id,input_digest,generation,state) VALUES($1,$2,$3,$4,'sending')", [authority.executionId, operationId, createHash("sha256").update(body).digest("hex"), authority.generation]);
		await db.query("INSERT INTO payloadbay.delivery_attempt(id,execution_id,operation_id,execution_attempt,generation,target_name,target_kind) VALUES($1,$2,$3,$4,$5,$6,'http')", [attemptId, authority.executionId, operationId, count, authority.generation, channel.name]);
		await recordEndpointUsage(db, context.endpoint_id, "delivery.attempt.started", attemptId);

		return count as number;
	});

	const started = performance.now();
	const { status, networkError, blocked, response } = await postMessage(url, body, { signal: options.signal, timeoutMs: 15000 });
	const outcome = classify(status);
	await transaction(pool, async (db) => {
		await db.query("UPDATE payloadbay.delivery_attempt SET ended_at=clock_timestamp(),status_code=$2,network_error=$3,response_digest=$4,response_body=$5,duration_ms=$6 WHERE id=$1", [attemptId, status ?? null, networkError ?? null, createHash("sha256").update(response).digest("hex"), response, Math.round(performance.now() - started)]);
		await db.query("UPDATE payloadbay.managed_operation SET state=$3,result=$4::jsonb,successful_attempt_id=$5 WHERE execution_id=$1 AND operation_id=$2", [authority.executionId, operationId, outcome === "delivered" ? "succeeded" : "failed", JSON.stringify({ ok: outcome === "delivered", status: status ?? null, networkError: networkError ?? null }), outcome === "delivered" ? attemptId : null]);
	});
	if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");

	if (outcome === "delivered") return { kind: "complete" };
	if (outcome === "rejected") return { kind: "fail", reason: "target_rejected_" + status };
	if (blocked) return { kind: "fail", reason: "target_unavailable" };
	if (attempt >= context.max_attempts) return { kind: "fail", reason: "attempts_exhausted" };

	return { kind: "defer", delayMs: Math.min(60000, 2000 * 2 ** (attempt - 1)) };
}

/** Whether the route's time to live ended while this execution was running. */
function ttlEnded(context: Pick<ForwardContext, "ttlDeadline">) {
	return context.ttlDeadline !== null && performance.now() >= context.ttlDeadline;
}

/** The time to live ended before a Crane took the request, which says nothing about the target's health. */
function cutShort(context: Pick<ForwardContext, "ttlDeadline">, networkError: string | undefined) {
	return ttlEnded(context) && networkError === "crane_unclaimed";
}

/** An event past its route's time to live is shown as expired; past the group's delivery time limit it keeps that reason. */
function expiryReason(context: Pick<ForwardContext, "ttl_expired">) {
	return context.ttl_expired ? "expired" : "delivery_time_limit";
}

/** How long a broadcast waits before looking for a healthy target again: the shortest health interval, within two to fifteen seconds. */
function deferDelay(options: ForwardOptions, targets: Pick<TargetRecord, "health_interval_seconds">[]) {
	return Math.min(options.defaultDeferMs ?? 15000, Math.max(2000, Math.min(...targets.map((t) => t.health_interval_seconds * 1000), 15000)));
}

type OpenTarget = TargetRecord & {
	due: boolean;
	present: boolean;
	enabled: boolean;
	attempts: number;
};

/**
 * Broadcast delivery. The group's targets are snapshotted into `execution_target` the first time the execution
 * runs; afterwards each target is its own state machine (`pending` -> `delivered`, or `retry_wait` until it is
 * delivered or fails for good). One run delivers to every target that is due and healthy, concurrently, and the
 * execution is deferred while any target is still open, so a failing target is retried on its own schedule and
 * never causes a target that already succeeded to receive the event again.
 *
 * A target fails for good when it rejects the event (4xx other than 408, 425 and 429), when it has used the
 * execution's attempt limit, when it was removed, or when the group's time limit passes. The execution ends when no
 * target is open: complete if every target was delivered, otherwise failed as `partial_delivery` (some delivered)
 * or `delivery_failed` (none delivered).
 */
async function broadcastEvent(pool: Pool, options: ForwardOptions, context: ForwardContext, chosen: { id: string; name: string; kind: string }[] | null): Promise<ForwardOutcome> {
	const id = context.execution_id;
	// The set is the routing decision's targets when there is one, otherwise the group's enabled targets right now.
	if (chosen) await pool.query("INSERT INTO payloadbay.execution_target(execution_id,target_id,target_name,target_kind) SELECT $1,c.id,c.name,c.kind FROM jsonb_to_recordset($2::jsonb) AS c(id uuid,name text,kind text) WHERE NOT EXISTS(SELECT 1 FROM payloadbay.execution_target et WHERE et.execution_id=$1) ON CONFLICT DO NOTHING", [id, JSON.stringify(chosen)]);
	else await pool.query("INSERT INTO payloadbay.execution_target(execution_id,target_id,target_name,target_kind) SELECT $1,t.id,t.name,t.kind FROM payloadbay.target t WHERE t.group_id=$2 AND t.enabled AND NOT EXISTS(SELECT 1 FROM payloadbay.execution_target et WHERE et.execution_id=$1) ON CONFLICT DO NOTHING", [id, context.group_id]);
	if (context.expired) await pool.query("UPDATE payloadbay.execution_target SET state='failed',final_reason=$2,updated_at=clock_timestamp() WHERE execution_id=$1 AND state IN ('pending','retry_wait')", [id, expiryReason(context)]);
	const open = (
		await pool.query(
			`SELECT et.target_id AS id,et.target_name AS name,et.target_kind AS kind,et.attempts,et.due_at<=clock_timestamp() AS due,t.id IS NOT NULL AS present,COALESCE(t.enabled,false) AS enabled,
 t.delivery_url,t.delivery_headers,COALESCE(t.delivery_timeout_ms,15000) AS delivery_timeout_ms,COALESCE(t.health_interval_seconds,15) AS health_interval_seconds,COALESCE(${healthSql("t")},false) AS healthy
 FROM payloadbay.execution_target et LEFT JOIN payloadbay.target t ON t.id=et.target_id WHERE et.execution_id=$1 AND et.state IN ('pending','retry_wait') ORDER BY t.position,et.target_id`,
			[id],
		)
	).rows as OpenTarget[];
	const removed = open.filter((t) => !t.present);
	if (removed.length) await pool.query("UPDATE payloadbay.execution_target SET state='failed',final_reason='target_removed',updated_at=clock_timestamp() WHERE execution_id=$1 AND target_id=ANY($2::uuid[])", [id, removed.map((t) => t.id)]);
	const ready = context.expired ? [] : open.filter((t) => t.present && t.due && t.enabled && t.healthy);
	const settled = await Promise.allSettled(
		ready.map(async (target) => {
			const attempt = target.attempts + 1;
			const { outcome, status, networkError, blocked } = await deliverOnce(pool, options, context, target, attempt);
			const kind = targetKinds[target.kind];
			const error = networkError ?? (outcome === "delivered" ? null : "http_" + status);
			if (outcome === "delivered") {
				await kind.succeeded(pool, target);
				await pool.query("UPDATE payloadbay.execution_target SET state='delivered',attempts=$3,last_status=$4,last_error=NULL,final_reason=NULL,updated_at=clock_timestamp() WHERE execution_id=$1 AND target_id=$2", [id, target.id, attempt, status ?? null]);

				return;
			}

			if (outcome === "rejected") {
				await pool.query("UPDATE payloadbay.execution_target SET state='failed',attempts=$3,last_status=$4,last_error=$5,final_reason=$6,updated_at=clock_timestamp() WHERE execution_id=$1 AND target_id=$2", [id, target.id, attempt, status ?? null, error, "target_rejected_" + status]);

				return;
			}

			if (!cutShort(context, networkError)) await kind.failed(pool, target, status, error!);
			if (blocked) {
				// The address policy refuses this target, so retrying cannot help: fail it for good under a plain reason.
				await pool.query("UPDATE payloadbay.execution_target SET state='failed',attempts=$3,last_status=NULL,last_error=$4,final_reason='target_unavailable',updated_at=clock_timestamp() WHERE execution_id=$1 AND target_id=$2", [id, target.id, attempt, error]);

				return;
			}

			const finalReason = ttlEnded(context) ? "expired" : attempt >= context.max_attempts ? "attempts_exhausted" : null;
			await pool.query(
				`UPDATE payloadbay.execution_target SET state=CASE WHEN $6::text IS NULL THEN 'retry_wait' ELSE 'failed' END,attempts=$3,last_status=$4,last_error=$5,final_reason=$6,
 due_at=clock_timestamp()+make_interval(secs=>$7::int/1000.0),updated_at=clock_timestamp() WHERE execution_id=$1 AND target_id=$2`,
				[id, target.id, attempt, status ?? null, error, finalReason, Math.min(60000, 1000 * 2 ** (attempt - 1))],
			);
		}),
	);
	const failure = settled.find((result) => result.status === "rejected");
	if (failure) throw (failure as PromiseRejectedResult).reason;

	const remaining = (await pool.query("SELECT state,final_reason,GREATEST(0,extract(epoch FROM (due_at-clock_timestamp()))*1000)::int AS wait_ms FROM payloadbay.execution_target WHERE execution_id=$1", [id])).rows as { state: string; final_reason: string | null; wait_ms: number }[];
	const stillOpen = remaining.filter((row) => row.state === "pending" || row.state === "retry_wait");
	if (stillOpen.length) {
		const soonest = Math.min(...stillOpen.map((row) => row.wait_ms));

		return { kind: "defer", delayMs: soonest > 0 ? Math.max(500, Math.min(soonest, deferDelay(options, open))) : deferDelay(options, open) };
	}

	const delivered = remaining.filter((row) => row.state === "delivered").length;
	if (delivered === remaining.length && delivered > 0) return { kind: "complete" };

	if (!delivered && remaining.every((row) => row.final_reason === "expired")) return { kind: "fail", reason: "expired" };

	return { kind: "fail", reason: delivered > 0 ? "partial_delivery" : "delivery_failed" };
}

type ProbeRow = {
	id: string;
	delivery_url: string | null;
	health_url: string;
	health_headers: Buffer | null;
	health_timeout_ms: number;
	health_interval_seconds: number;
	healthy: boolean;
};

const probeColumns = "id,delivery_url,health_url,health_headers,health_timeout_ms,health_interval_seconds,healthy";

/**
 * Whether a probe answer keeps the target in rotation. A separate health URL must answer 2xx. When the check uses the
 * delivery URL itself, any answer below 500 counts: most webhook handlers refuse a GET with 404 or 405 and are still up.
 */
export function probePassed(target: Pick<ProbeRow, "delivery_url" | "health_url">, status: number) {
	if (target.health_url === target.delivery_url) return status < 500;

	return status >= 200 && status < 300;
}

/** Run one health check and store its result. */
async function probeTarget(pool: Pool, encryptionKey: string, target: ProbeRow, signal?: AbortSignal) {
	let status: number | undefined;
	let error: string | null = null;
	try {
		const headers = target.health_headers ? decryptPrivate<Record<string, string>>(target.health_headers, encryptionKey) : {};
		const timeout = AbortSignal.timeout(target.health_timeout_ms);
		const response = await targetFetch(target.health_url, {
			method: "GET",
			headers,
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		});
		status = response.status;
		await response.body?.cancel().catch(() => {});
		if (!probePassed(target, status)) error = "http_" + status;
	} catch (failure) {
		if (isBlockedTarget(failure)) logBlockedTarget(target.health_url);
		error = "unreachable";
	}

	const healthy = error === null;
	await pool.query(
		`UPDATE payloadbay.target SET healthy=$2,last_checked_at=clock_timestamp(),last_status=$3,last_error=$4,
 consecutive_failures=CASE WHEN $2 THEN 0 ELSE consecutive_failures+1 END,
 health_changed_at=CASE WHEN healthy<>$2 THEN clock_timestamp() ELSE health_changed_at END,
 next_check_at=clock_timestamp()+health_interval_seconds*interval '1 second' WHERE id=$1`,
		[target.id, healthy, status ?? null, error],
	);
}

/**
 * The targets a parked execution may be delivered to, as a condition on target `t` for decision `decision`: the pool
 * of an unresolved random pick, the targets a decision names, or any target of the group.
 */
const waitsForTarget = (decision: string) => `(CASE WHEN (${decision}->>'unresolved')='true' AND jsonb_typeof(${decision}->'pool')='array' THEN t.id::text IN (SELECT jsonb_array_elements_text(${decision}->'pool'))
 WHEN jsonb_typeof(${decision}->'targets')='array' AND jsonb_array_length(${decision}->'targets')>0 THEN t.id::text IN (SELECT c->>'id' FROM jsonb_array_elements(${decision}->'targets') c)
 ELSE true END)`;

/**
 * Dispatch parked executions again, oldest first, once a target they may use is healthy: a Crane reconnected, a health
 * check passed, a delivery hold ended or a target was added or enabled. Waking resumes the same execution, so its time
 * limit still counts from when the event was received. Several workers can run it; each wakes at most `limit`.
 */
export async function wakeWaitingExecutions(pool: Pool, options: { limit?: number } = {}) {
	return transaction(pool, async (db) => {
		const due = (
			await db.query(
				// Health is read once per target, so a large backlog in a group that is still down costs one cheap scan.
				`WITH ready AS MATERIALIZED(SELECT t.id,t.group_id FROM payloadbay.target t WHERE t.enabled AND ${healthSql("t")})
 SELECT x.id,ep.priority,ep.project_id FROM payloadbay.execution x JOIN payloadbay.endpoint ep ON ep.id=x.endpoint_id JOIN payloadbay.event e ON e.id=x.event_id
 WHERE x.waiting_since IS NOT NULL AND x.state='retry_wait' AND NOT ep.paused AND ep.forward_group_id IN (SELECT group_id FROM ready)
 AND EXISTS(SELECT 1 FROM ready t WHERE t.group_id=ep.forward_group_id AND ${waitsForTarget("COALESCE(x.routing_decision,e.routing_decision)")})
 ORDER BY x.created_at,x.id LIMIT $1 FOR UPDATE OF x SKIP LOCKED`,
				[options.limit ?? 100],
			)
		).rows as { id: string; priority: number; project_id: string }[];
		for (const row of due) {
			const woken = (await db.query("UPDATE payloadbay.execution SET waiting_since=NULL,dispatch_generation=dispatch_generation+1,due_at=clock_timestamp() WHERE id=$1 RETURNING *", [row.id])).rows[0];
			await scheduleDispatch(db, woken, row.priority);
			await appendChange(db, { scope: { type: "project", id: row.project_id }, kind: "execution.changed", resourceId: row.id });
		}

		return due.length;
	});
}

/** How many checks run at once, in total and for one organization. Slow targets of one organization must not delay everybody's checks. */
const probesAtOnce = { total: 100, organization: 20 };

const runningProbes = new Map<string, number>();

/**
 * Probe targets whose check is due. Claiming is lease-based so several workers never probe the same target at once.
 * Returns after claiming; `finished` settles when these checks are done.
 */
export async function claimDueProbes(pool: Pool, encryptionKey: string, options: { limit?: number; signal?: AbortSignal } = {}) {
	const free = Math.min(options.limit ?? 20, probesAtOnce.total - [...runningProbes.values()].reduce((sum, count) => sum + count, 0));
	if (free <= 0) return { claimed: 0, finished: Promise.resolve() };
	const claimed = (
		await pool.query(
			`WITH due AS (
 SELECT t.id,w.organization_id,t.next_check_at,row_number() OVER(PARTITION BY w.organization_id ORDER BY t.next_check_at,t.id) AS place
 FROM payloadbay.target t JOIN payloadbay.target_group g ON g.id=t.group_id JOIN payloadbay.project p ON p.id=g.project_id JOIN payloadbay.workspace w ON w.id=p.workspace_id
 WHERE t.enabled AND t.kind='http' AND t.next_check_at<=clock_timestamp()
), chosen AS (
 SELECT t.id,due.organization_id FROM payloadbay.target t JOIN due ON due.id=t.id
 WHERE due.place<=$3-COALESCE(($2::jsonb->>due.organization_id::text)::int,0) AND t.next_check_at<=clock_timestamp()
 ORDER BY due.place,due.next_check_at LIMIT $1 FOR UPDATE OF t SKIP LOCKED
)
 UPDATE payloadbay.target SET next_check_at=clock_timestamp()+make_interval(secs=>health_timeout_ms/1000.0+5) FROM chosen WHERE target.id=chosen.id
 RETURNING ${probeColumns
		.split(",")
		.map((name) => "target." + name)
		.join(",")},chosen.organization_id`,
			[free, JSON.stringify(Object.fromEntries(runningProbes)), probesAtOnce.organization],
		)
	).rows as (ProbeRow & { organization_id: string })[];

	const count = (organizationId: string, change: number) => {
		const next = (runningProbes.get(organizationId) ?? 0) + change;
		if (next > 0) runningProbes.set(organizationId, next);
		else runningProbes.delete(organizationId);
	};

	for (const target of claimed) count(target.organization_id, 1);
	const finished = Promise.all(claimed.map((target) => probeTarget(pool, encryptionKey, target, options.signal).finally(() => count(target.organization_id, -1))));

	return { claimed: claimed.length, finished };
}

/** Claims due checks and waits for their results. */
export async function probeDueTargets(pool: Pool, encryptionKey: string, options: { limit?: number; signal?: AbortSignal } = {}) {
	const { claimed, finished } = await claimDueProbes(pool, encryptionKey, options);
	await finished;

	return claimed;
}

async function httpTargetFor(pool: Pool, actor: Actor, targetId: string) {
	const row = (await pool.query("SELECT * FROM payloadbay.target WHERE id=$1", [targetId])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Target unavailable");
	const group = await groupFor(pool, actor, row.group_id, "destinations.configure");
	if (row.kind !== "http") throw new AppError("unsupported_target", 409, "Only HTTP targets can be checked or tested from here; a Crane target is healthy while its Crane is connected");
	await limitRequests(pool, { ["target-test:user:" + actor.userId]: 30, ["target-test:project:" + group.project_id]: 60 }, "Wait a minute before checking more targets");

	return row;
}

/** Run a target's health check now instead of waiting for its interval, and return the target with the result. */
export async function checkTargetNow(pool: Pool, actor: Actor, encryptionKey: string, targetId: string) {
	const row = await httpTargetFor(pool, actor, targetId);
	await probeTarget(pool, encryptionKey, row as ProbeRow);

	return loadTarget(pool, targetId);
}

/** The body of a test event. It is sent to one target and never stored as an event. */
export const testEventBody = { type: "payloadbay.test", message: "Test event from Payload Bay" };

/**
 * Send one event to a single HTTP target with its delivery headers, the way a real delivery is sent: the given body, or
 * a sample JSON event. Nothing is stored and the target's health does not change. Returns the answer so the dashboard can show it.
 */
export async function sendTestEvent(pool: Pool, actor: Actor, encryptionKey: string, targetId: string, content?: TargetTestInput) {
	const row = await httpTargetFor(pool, actor, targetId);
	const headers = new Headers(storedDeliveryHeaders(row, encryptionKey) ?? {});
	headers.set("content-type", content?.contentType ?? "application/json");
	headers.set("x-payloadbay-test", "true");
	const body = Buffer.from(content?.body ?? JSON.stringify({ ...testEventBody, sentAt: new Date().toISOString() }));
	const started = performance.now();
	try {
		const response = await targetFetch(row.delivery_url, {
			method: "POST",
			headers,
			body,
			signal: AbortSignal.timeout(row.delivery_timeout_ms),
		});
		const text = (await readLimited(response, 2000).catch(() => Buffer.alloc(0))).toString("utf8").slice(0, 500);

		return {
			delivered: response.status >= 200 && response.status < 300,
			status: response.status,
			durationMs: Math.round(performance.now() - started),
			body: text,
		};
	} catch (failure) {
		if (isBlockedTarget(failure)) logBlockedTarget(row.delivery_url);

		return {
			delivered: false,
			status: null,
			durationMs: Math.round(performance.now() - started),
			error: failure instanceof Error && failure.name === "TimeoutError" ? "timeout" : "unreachable",
		};
	}
}
