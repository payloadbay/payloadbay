import { notificationRuleInput, notificationRuleUpdateInput } from "../../contracts/src/notifications.ts";

import { notificationRuleOutput } from "../../contracts/src/notifications.ts";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db.ts";
import { requirePermission } from "./membership.ts";
import type { Actor } from "./authorization.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { appendChange } from "./changes.ts";
import { reconcileCondition } from "./notifications.ts";
import { alertSubject } from "./alert-message.ts";
import { assertUsableAlertChannels } from "./alert-channels.ts";
import type { AlertDetails } from "../../contracts/src/alerts.ts";

export { notificationRuleInput, notificationRuleUpdateInput } from "../../contracts/src/notifications.ts";

type RuleScope = { type: "project" | "workspace"; id: string };

function ruleScope(row: { project_id?: unknown; workspace_id?: unknown }): RuleScope {
	return row.workspace_id ? { type: "workspace", id: row.workspace_id as string } : { type: "project", id: row.project_id as string };
}

function dto(row: Record<string, unknown>) {
	return notificationRuleOutput.parse({
		id: row.id,
		projectId: row.project_id,
		workspaceId: row.workspace_id ?? null,
		endpointId: row.endpoint_id,
		enabled: row.enabled,
		signal: row.signal,
		count: row.count,
		windowSeconds: row.window_seconds,
		severity: row.severity,
		recoveryPolicy: row.recovery_policy,
		cooldownSeconds: row.cooldown_seconds,
		alertChannelIds: row.alert_channel_ids,
		version: row.version,
	});
}

export async function createNotificationRule(pool: Pool, actor: Actor, projectId: string | RuleScope, input: unknown) {
	const scope: RuleScope = typeof projectId === "string" ? { type: "project", id: projectId } : projectId;
	const column = scope.type === "workspace" ? "workspace_id" : "project_id";

	return transaction(pool, async (db) => {
		await requirePermission(db, actor, scope, "notifications.rules.manage");
		const parsed = notificationRuleInput.safeParse(input);
		if (!parsed.success) throw new AppError("invalid_input", 400, "Provide valid opt-in notification thresholds");
		const data = parsed.data;
		await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["notification-rules:" + scope.type + ":" + scope.id]);
		if (Number((await db.query(`SELECT count(*) FROM payloadbay.notification_rule WHERE ${column}=$1 AND removed_at IS NULL`, [scope.id])).rows[0].count) >= 32) throw new AppError("rule_limit", 409, "At most 32 rules are supported per scope");
		if (data.endpointId && (scope.type === "workspace" || !(await db.query("SELECT id FROM payloadbay.endpoint WHERE id=$1 AND project_id=$2", [data.endpointId, scope.id])).rowCount)) throw new AppError("invalid_rule_scope", 400, "Rule targets must belong to this project");
		await assertUsableAlertChannels(db, scope, data.alertChannelIds);
		const row = (await db.query(`INSERT INTO payloadbay.notification_rule(${column},endpoint_id,enabled,signal,count,window_seconds,severity,recovery_policy,cooldown_seconds,alert_channel_ids) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [scope.id, data.endpointId ?? null, data.enabled, data.signal, data.count, data.windowSeconds, data.severity, data.recoveryPolicy, data.cooldownSeconds, data.alertChannelIds])).rows[0];
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,$2,$3,'notification.rule_created',$4)", [actor.userId, scope.type, scope.id, row.id]);
		await appendChange(db, {
			scope,
			kind: "configuration.changed",
			resourceId: row.id,
			capability: "notifications.rules.manage",
		});

		return dto(row);
	});
}

export async function listNotificationRules(pool: Pool, actor: Actor, projectId: string | RuleScope) {
	const scope: RuleScope = typeof projectId === "string" ? { type: "project", id: projectId } : projectId;
	await requirePermission(pool, actor, scope, "notifications.rules.manage");

	return (await pool.query(`SELECT * FROM payloadbay.notification_rule WHERE ${scope.type === "workspace" ? "workspace_id" : "project_id"}=$1 AND removed_at IS NULL ORDER BY id LIMIT 32`, [scope.id])).rows.map(dto);
}

const failedDelivery = "attempt.ended_at IS NOT NULL AND (attempt.network_error IS NOT NULL OR attempt.status_code<200 OR attempt.status_code>=300)";
const failedRun = "run.ended_at IS NOT NULL AND run.state IN ('retry_wait','failed_terminal','interrupted')";

/**
 * Failed operations of one rule's scope and window, with the names an alert shows. A handler that throws never reaches
 * delivery, so failed script runs count as well, but a run that ended because of a failed delivery is the same failure
 * and counts once.
 */
const failuresQuery = `WITH delivery AS (
 SELECT attempt.execution_id,attempt.operation_id,min(attempt.ended_at) AS failed_at,min(attempt.target_name) AS destination
 FROM payloadbay.delivery_attempt attempt JOIN payloadbay.execution x ON x.id=attempt.execution_id
 WHERE x.endpoint_id=ANY($1::uuid[]) AND attempt.ended_at>=$2::timestamptz-($3::integer*interval '1 second') AND ${failedDelivery}
 GROUP BY attempt.execution_id,attempt.operation_id,attempt.target_id
), failure AS (
 SELECT execution_id,operation_id,true AS delivery,min(failed_at) AS failed_at FROM delivery GROUP BY execution_id,operation_id
 UNION ALL
 SELECT run.execution_id,NULL,false,min(run.ended_at)
 FROM payloadbay.processing_attempt run JOIN payloadbay.execution x ON x.id=run.execution_id
 WHERE x.endpoint_id=ANY($1::uuid[]) AND run.ended_at>=$2::timestamptz-($3::integer*interval '1 second') AND ${failedRun}
 AND NOT EXISTS(SELECT 1 FROM delivery WHERE delivery.execution_id=run.execution_id)
 GROUP BY run.execution_id
), route AS (
 SELECT endpoint.id,endpoint.name,count(*) AS failures FROM failure JOIN payloadbay.execution x ON x.id=failure.execution_id JOIN payloadbay.endpoint endpoint ON endpoint.id=x.endpoint_id GROUP BY endpoint.id,endpoint.name
), destination AS (
 SELECT destination AS name,count(*) AS failures FROM delivery WHERE destination IS NOT NULL GROUP BY destination
)
SELECT count(*)::int AS observed,count(*) FILTER(WHERE delivery)::int AS deliveries,min(failed_at) AS first_failure,
 (SELECT min(event.received_at) FROM failure affected JOIN payloadbay.execution x ON x.id=affected.execution_id JOIN payloadbay.event event ON event.id=x.event_id) AS events_from,
 (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',top.id,'name',left(top.name,100)) ORDER BY top.failures DESC,top.name),'[]') FROM (SELECT * FROM route ORDER BY failures DESC,name LIMIT 3) top) AS routes,
 (SELECT count(*)::int FROM route) AS route_count,
 (SELECT COALESCE(jsonb_agg(left(top.name,100) ORDER BY top.failures DESC,top.name),'[]') FROM (SELECT * FROM destination ORDER BY failures DESC,name LIMIT 3) top) AS destinations,
 (SELECT count(*)::int FROM destination) AS destination_count
FROM failure`;

type LiveRule = {
	id: string;
	project_id: string | null;
	workspace_id: string | null;
	endpoint_id: string | null;
	count: number;
	window_seconds: number;
	severity: "info" | "warning" | "critical";
	recovery_policy: string;
	cooldown_seconds: number;
	version: number;
	scope_name: string;
	live: boolean;
	alerting: boolean;
};

/** Rules that can fire, plus switched off, removed or archived ones that still have an incident to resolve. */
async function rulesToEvaluate(pool: Pool) {
	return (
		await pool.query<LiveRule>(
			`SELECT * FROM (
 SELECT rule.*,COALESCE(project.name,workspace.name) AS scope_name,
  rule.enabled AND rule.removed_at IS NULL AND project.archived_at IS NULL AND workspace.archived_at IS NULL AND organization.archived_at IS NULL AS live,
  EXISTS(SELECT 1 FROM payloadbay.notification_incident incident WHERE incident.status='active' AND incident.condition_key=CASE WHEN rule.workspace_id IS NULL THEN 'project:'||rule.project_id ELSE 'workspace:'||rule.workspace_id END||':failure-rule:'||rule.id) AS alerting
 FROM payloadbay.notification_rule rule
 LEFT JOIN payloadbay.project project ON project.id=rule.project_id
 JOIN payloadbay.workspace workspace ON workspace.id=COALESCE(rule.workspace_id,project.workspace_id)
 JOIN payloadbay.organization organization ON organization.id=workspace.organization_id
 WHERE rule.signal='failed_operation') candidate WHERE live OR alerting ORDER BY id`,
		)
	).rows;
}

/** Routes with any failure in the longest window, found once per tick: every project has a rule, and most have nothing to count. */
async function failingRoutes(pool: Pool, windowSeconds: number) {
	return (
		await pool.query<{ id: string; project_id: string; workspace_id: string }>(
			`SELECT endpoint.id,endpoint.project_id,project.workspace_id FROM payloadbay.endpoint endpoint JOIN payloadbay.project project ON project.id=endpoint.project_id WHERE endpoint.id IN (
 SELECT x.endpoint_id FROM payloadbay.delivery_attempt attempt JOIN payloadbay.execution x ON x.id=attempt.execution_id WHERE attempt.ended_at>=clock_timestamp()-($1::integer*interval '1 second') AND ${failedDelivery}
 UNION
 SELECT x.endpoint_id FROM payloadbay.processing_attempt run JOIN payloadbay.execution x ON x.id=run.execution_id WHERE run.ended_at>=clock_timestamp()-($1::integer*interval '1 second') AND ${failedRun})`,
			[windowSeconds],
		)
	).rows;
}

/** Trusted producer: thresholds count distinct failed deliveries and failed script runs, never retry attempts. */
export async function evaluateFailureRules(pool: Pool) {
	const rules = await rulesToEvaluate(pool);
	const longest = Math.max(0, ...rules.filter((rule) => rule.live).map((rule) => rule.window_seconds));
	const failing = longest ? await failingRoutes(pool, longest) : [];
	const incidents = [];
	for (const rule of rules) {
		const scope = ruleScope(rule);
		const routes = rule.live ? failing.filter((route) => (rule.workspace_id ? route.workspace_id === rule.workspace_id : route.project_id === rule.project_id) && (!rule.endpoint_id || route.id === rule.endpoint_id)).map((route) => route.id) : [];
		if (!rule.alerting && !routes.length) continue;
		const now = (await pool.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0].now;
		const failures = routes.length ? (await pool.query(failuresQuery, [routes, now, rule.window_seconds])).rows[0] : null;
		const observed: number = failures?.observed ?? 0;
		const key = scope.type + ":" + scope.id + ":failure-rule:" + rule.id;
		const latest = (await pool.query("SELECT status,resolved_at,subject,redacted_data FROM payloadbay.notification_incident WHERE condition_key=$1 AND revision=$2 ORDER BY generation DESC LIMIT 1", [key, String(rule.version)])).rows[0];
		const held = rule.recovery_policy === "manual" && latest?.status === "active";
		const cooling = latest?.status === "resolved" && new Date(latest.resolved_at).getTime() + rule.cooldown_seconds * 1000 > Date.now();
		const reached = observed >= rule.count;
		const active = rule.live && (held || (reached && !cooling));
		if (!active && !rule.alerting) continue;
		const details: AlertDetails | null =
			reached && failures
				? {
						observedCount: observed,
						windowSeconds: rule.window_seconds,
						deliveries: failures.deliveries,
						scriptRuns: observed - failures.deliveries,
						firstFailureAt: failures.first_failure.toISOString(),
						eventsFrom: (failures.events_from ?? failures.first_failure).toISOString(),
						eventsTo: now.toISOString(),
						routes: failures.routes,
						routeCount: failures.route_count,
						destinations: failures.destinations,
						destinationCount: failures.destination_count,
					}
				: null;
		// An incident held open until the rule is turned off keeps describing the failures that opened it.
		const keep = !details && latest?.status === "active";
		const incident = await reconcileCondition(pool, {
			key: "failure-rule:" + rule.id,
			revision: String(rule.version),
			kind: "delivery.failure-threshold",
			scope,
			subject: details ? alertSubject(rule.scope_name, details) : keep ? latest.subject : "Delivery failure threshold reached",
			severity: rule.severity,
			active,
			data: keep
				? latest.redacted_data
				: {
						ruleId: rule.id,
						threshold: rule.count,
						endpointId: rule.endpoint_id,
						...details,
					},
		});
		if (incident) incidents.push(incident);
	}

	return incidents;
}

/** "5 deliveries fail within 15 minutes": the rule every new project starts with. */
export const defaultProjectRule = {
	count: 5,
	windowSeconds: 900,
	severity: "warning",
	recoveryPolicy: "window",
	cooldownSeconds: 1800,
} as const;

/**
 * Gives a new project its first rule and emails its creator. It is an ordinary rule. Only rows are written, so creating a
 * project works without email delivery; a creator without a user account gets the rule without an email subscription.
 */
export async function addDefaultProjectRule(db: PoolClient, projectId: string, creatorId: string) {
	const rule = defaultProjectRule;
	const row = (await db.query("INSERT INTO payloadbay.notification_rule(project_id,enabled,signal,count,window_seconds,severity,recovery_policy,cooldown_seconds) VALUES($1,true,'failed_operation',$2,$3,$4,$5,$6) RETURNING id", [projectId, rule.count, rule.windowSeconds, rule.severity, rule.recoveryPolicy, rule.cooldownSeconds])).rows[0];
	await db.query(`INSERT INTO payloadbay.notification_subscription(rule_id,user_id,channel,enabled) SELECT $1,id,'smtp',true FROM auth."user" WHERE id=$2`, [row.id, creatorId]);
	await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'project',$2,'notification.rule_created',$3,$4)", [creatorId, projectId, row.id, JSON.stringify({ default: true })]);
}

/**
 * Removes a rule. Its open incident resolves with the next evaluation and its history stays. The route reference is
 * cleared so a removed rule never blocks deleting the route.
 */
export async function removeNotificationRule(pool: Pool, actor: Actor, id: string) {
	return transaction(pool, async (db) => {
		const row = (await db.query("SELECT * FROM payloadbay.notification_rule WHERE id=$1 AND removed_at IS NULL FOR UPDATE", [id])).rows[0];
		if (!row) throw new AppError("not_found", 404, "Notification rule unavailable");
		const scope = ruleScope(row);
		await requirePermission(db, actor, scope, "notifications.rules.manage");
		await db.query("UPDATE payloadbay.notification_rule SET removed_at=clock_timestamp(),enabled=false,endpoint_id=NULL,alert_channel_ids='{}' WHERE id=$1", [id]);
		await db.query("DELETE FROM payloadbay.notification_subscription WHERE rule_id=$1", [id]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,$2,$3,'notification.rule_removed',$4)", [actor.userId, scope.type, scope.id, id]);
		await appendChange(db, {
			scope,
			kind: "configuration.changed",
			resourceId: id,
			capability: "notifications.rules.manage",
		});

		return { removed: true };
	});
}

export async function updateNotificationRule(pool: Pool, actor: Actor, id: string, expectedVersion: number, input: unknown) {
	return transaction(pool, async (db) => {
		const row = (await db.query("SELECT * FROM payloadbay.notification_rule WHERE id=$1 AND removed_at IS NULL FOR UPDATE", [id])).rows[0];
		if (!row) throw new AppError("not_found", 404, "Notification rule unavailable");
		const scope = ruleScope(row);
		await requirePermission(db, actor, scope, "notifications.rules.manage");
		if (row.version !== expectedVersion) throw new AppError("version_conflict", 409, "Rule changed; reload before saving");
		const patch = notificationRuleUpdateInput.safeParse(input);
		if (!patch.success) throw new AppError("invalid_input", 400, "Provide valid notification rule changes");
		const data = notificationRuleInput.parse({
			endpointId: row.endpoint_id,
			enabled: row.enabled,
			signal: row.signal,
			count: row.count,
			windowSeconds: row.window_seconds,
			severity: row.severity,
			recoveryPolicy: row.recovery_policy,
			cooldownSeconds: row.cooldown_seconds,
			alertChannelIds: row.alert_channel_ids,
			...patch.data,
		});
		if (data.endpointId && (scope.type === "workspace" || !(await db.query("SELECT id FROM payloadbay.endpoint WHERE id=$1 AND project_id=$2", [data.endpointId, row.project_id])).rowCount)) throw new AppError("invalid_rule_scope", 400, "Rule targets must belong to this project");
		await assertUsableAlertChannels(db, scope, data.alertChannelIds);
		const changed = (await db.query("UPDATE payloadbay.notification_rule SET endpoint_id=$2,enabled=$3,signal=$4,count=$5,window_seconds=$6,severity=$7,recovery_policy=$8,cooldown_seconds=$9,alert_channel_ids=$10,version=version+1 WHERE id=$1 RETURNING *", [id, data.endpointId ?? null, data.enabled, data.signal, data.count, data.windowSeconds, data.severity, data.recoveryPolicy, data.cooldownSeconds, data.alertChannelIds])).rows[0];
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,$2,$3,'notification.rule_updated',$4)", [actor.userId, scope.type, scope.id, id]);
		await appendChange(db, {
			scope,
			kind: "configuration.changed",
			resourceId: id,
			capability: "notifications.rules.manage",
		});

		return dto(changed);
	});
}
