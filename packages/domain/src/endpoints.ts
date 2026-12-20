import { scheduleDispatch } from "./execution-lease.ts";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db.ts";
import { appendChange } from "./changes.ts";
import { requirePermission } from "./membership.ts";
import type { Actor } from "./authorization.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { ensureGroupDrafts } from "./publication.ts";
import { createForwardEndpoint } from "./forwarding.ts";

export async function endpointFor(pool: Pool | PoolClient, actor: Actor, id: string, permission: "metadata.read" | "code.read" | "code.edit" | "code.publish" | "endpoints.configure" = "metadata.read") {
	const endpoint = (await pool.query("SELECT e.*,g.name AS forward_group_name FROM payloadbay.endpoint e LEFT JOIN payloadbay.target_group g ON g.id=e.forward_group_id WHERE e.id=$1", [id])).rows[0];
	if (!endpoint) throw new AppError("not_found", 404, "Ingress route unavailable");
	const held = await requirePermission(pool, actor, { type: "project", id: endpoint.project_id }, permission);

	return { endpoint, permissions: [...held] };
}

export async function listEndpoints(pool: Pool, actor: Actor, projectId: string) {
	await requirePermission(pool, actor, { type: "project", id: projectId }, "metadata.read");

	// `script_sets_target`: the current version's scripts can pick the target themselves, which skips the destination's routing rules.
	return (
		await pool.query(
			`SELECT e.id,e.name,e.slug,e.active_publication_id,e.paused,e.priority,e.config_version,e.forward_group_id,e.delivery_ttl_seconds,g.name AS forward_group_name,
 EXISTS(SELECT 1 FROM payloadbay.publication p JOIN payloadbay.stage_revision r ON r.id IN (p.ingress_revision_id,p.processing_revision_id) WHERE p.id=e.active_publication_id AND r.body LIKE '%setTarget%') AS script_sets_target
 FROM payloadbay.endpoint e LEFT JOIN payloadbay.target_group g ON g.id=e.forward_group_id WHERE e.project_id=$1 ORDER BY e.name,e.id LIMIT 200`,
			[projectId],
		)
	).rows;
}

/**
 * Create a route. Every route delivers through a target group: it runs ingress, stores the event, runs processing and
 * hands the event to the group. Its scripts start empty, so the route works without an executor until one is published.
 */
/**
 * Create a route that delivers to a target group. It answers in the shape this call always had, plus the group, so
 * API clients that created routes before every route needed a group keep working once they send one.
 */
type EndpointInput = {
	projectId: string;
	name: string;
	slug: string;
	groupId: string;
	priority?: 0 | 50;
};

type DeliveryInput = {
	id: string;
	/** A new display name; the slug and receiving URL stay the same. */
	name?: string;
	deliveryTtlSeconds?: number | null;
	groupId?: string;
	expectedVersion: number;
};

/**
 * Create a route. The answer keeps its original snake case keys for existing clients and adds the camel case ones the rest
 * of the API uses, the receiving URL when `publicUrl` is known, and `warnings: ["group_has_no_targets"]` when the
 * destination has no enabled target yet, so its events would wait.
 */
export async function createEndpoint(pool: Pool, actor: Actor, input: EndpointInput, publicUrl?: string) {
	const created = await createForwardEndpoint(pool, actor, input);
	const row = (await pool.query("SELECT config_version FROM payloadbay.endpoint WHERE id=$1", [created.id])).rows[0];
	const targets = (await pool.query("SELECT 1 FROM payloadbay.target WHERE group_id=$1 AND enabled LIMIT 1", [created.groupId])).rowCount;

	return {
		id: created.id,
		name: created.name,
		slug: created.slug,
		config_version: row.config_version as number,
		ingress_key: created.ingressKey,
		version: row.config_version as number,
		ingressKey: created.ingressKey,
		...(publicUrl ? { ingressUrl: new URL("/ingress/" + created.ingressKey, publicUrl).href } : {}),
		groupId: created.groupId,
		publicationId: created.publicationId,
		warnings: targets ? [] : ["group_has_no_targets"],
	};
}

const historyQuery =
	"SELECT 1 FROM payloadbay.publication p JOIN payloadbay.stage_revision i ON i.id=p.ingress_revision_id JOIN payloadbay.stage_revision r ON r.id=p.processing_revision_id WHERE p.endpoint_id=$1 AND (i.sdk_version<>'native' OR r.sdk_version<>'native' OR EXISTS(SELECT 1 FROM payloadbay.publication_archive a WHERE a.publication_id=p.id)) UNION ALL SELECT 1 FROM payloadbay.event WHERE endpoint_id=$1 UNION ALL SELECT 1 FROM payloadbay.notification_rule WHERE endpoint_id=$1 UNION ALL SELECT 1 FROM payloadbay.middleware_binding WHERE scope_type='endpoint' AND scope_id=$1 UNION ALL SELECT 1 FROM payloadbay.saved_script_test WHERE endpoint_id=$1 LIMIT 1";

/** Whether a route has history or related settings that must be kept, so it can only be paused, not deleted. */
export async function endpointHasHistory(db: Pool | PoolClient, id: string) {
	return Boolean((await db.query(historyQuery, [id])).rowCount);
}

export async function getDraft(pool: Pool, actor: Actor, endpointId: string, stage: "ingress" | "processing") {
	const { endpoint } = await endpointFor(pool, actor, endpointId, "code.read");
	await ensureGroupDrafts(pool, endpoint);
	const row = (await pool.query("SELECT * FROM payloadbay.draft WHERE endpoint_id=$1 AND stage=$2", [endpointId, stage])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Draft unavailable");

	return row;
}

export async function setEndpointPaused(pool: Pool, actor: Actor, input: { id: string; paused: boolean; expectedVersion: number }) {
	return transaction(pool, async (db) => {
		const endpoint = (await db.query("SELECT * FROM payloadbay.endpoint WHERE id=$1", [input.id])).rows[0];
		if (!endpoint) throw new AppError("not_found", 404, "Ingress route unavailable");
		await requirePermission(db, actor, { type: "project", id: endpoint.project_id }, "endpoints.pause");
		const locked = (await db.query("SELECT * FROM payloadbay.endpoint WHERE id=$1 FOR UPDATE", [input.id])).rows[0];
		if (locked.config_version !== input.expectedVersion) throw new AppError("version_conflict", 409, "Ingress route changed; reload before changing delivery state");
		const row = (await db.query("UPDATE payloadbay.endpoint SET paused=$2,config_version=config_version+1 WHERE id=$1 RETURNING id,paused,config_version", [input.id, input.paused])).rows[0];
		if (locked.paused && !input.paused) {
			const waiting = (await db.query("SELECT * FROM payloadbay.execution WHERE endpoint_id=$1 AND state IN ('queued','retry_wait') AND due_at<=clock_timestamp() AND attempt_number<max_attempts ORDER BY due_at,id FOR UPDATE SKIP LOCKED LIMIT 100", [input.id])).rows;
			for (const execution of waiting) {
				const fresh = (await db.query("UPDATE payloadbay.execution SET dispatch_generation=dispatch_generation+1 WHERE id=$1 RETURNING *", [execution.id])).rows[0];
				await scheduleDispatch(db, fresh, locked.priority);
			}

			await db.query("UPDATE payloadbay.dispatch d SET claim_deadline_at=clock_timestamp() FROM payloadbay.execution e WHERE d.execution_id=e.id AND d.generation=e.dispatch_generation AND e.endpoint_id=$1 AND e.state IN ('queued','retry_wait') AND e.due_at<=clock_timestamp() AND NOT(e.id=ANY($2::uuid[]))", [input.id, waiting.map((execution) => execution.id)]);
		}

		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'project',$2,'endpoint.delivery_state',$3,$4)", [actor.userId, endpoint.project_id, input.id, JSON.stringify({ paused: input.paused })]);

		return { id: row.id, paused: row.paused, version: row.config_version };
	});
}

/** Longest time to live a route accepts: thirty days, in seconds. */
export const maxDeliveryTtlSeconds = 2592000;

/**
 * Change a route's delivery options. The time to live counts from when Payload Bay received an event, or from the replay for a replayed one; once it has passed,
 * the event is never delivered, not on retry and not when a Crane reconnects. Null removes the limit.
 */
/**
 * Change how a route delivers: its time to live and its target group. A route created before every route had a target
 * group gets one here; until then it delivers nowhere.
 */
export async function updateEndpointDelivery(pool: Pool, actor: Actor, input: DeliveryInput) {
	const ttl = input.deliveryTtlSeconds;
	if (ttl !== undefined && ttl !== null && (!Number.isInteger(ttl) || ttl < 1 || ttl > maxDeliveryTtlSeconds)) throw new AppError("invalid_input", 400, "Choose a time to live between 1 second and 30 days");

	return transaction(pool, async (db) => {
		const endpoint = (await db.query("SELECT * FROM payloadbay.endpoint WHERE id=$1", [input.id])).rows[0];
		if (!endpoint) throw new AppError("not_found", 404, "Ingress route unavailable");
		await requirePermission(db, actor, { type: "project", id: endpoint.project_id }, "endpoints.configure");
		const locked = (await db.query("SELECT config_version FROM payloadbay.endpoint WHERE id=$1 FOR UPDATE", [input.id])).rows[0];
		if (locked.config_version !== input.expectedVersion) throw new AppError("version_conflict", 409, "Ingress route changed; reload before changing delivery options");
		if (input.groupId !== undefined) {
			await requirePermission(db, actor, { type: "project", id: endpoint.project_id }, "destinations.configure");
			if (!(await db.query("SELECT 1 FROM payloadbay.target_group WHERE id=$1 AND project_id=$2", [input.groupId, endpoint.project_id])).rowCount) throw new AppError("not_found", 404, "Target group unavailable");
		}

		const name = input.name?.trim();
		if (input.name !== undefined && (!name || name.length > 100)) throw new AppError("invalid_input", 400, "Enter a name of up to 100 characters");
		const row = (await db.query("UPDATE payloadbay.endpoint SET name=COALESCE($5,name),delivery_ttl_seconds=CASE WHEN $3 THEN $2 ELSE delivery_ttl_seconds END,forward_group_id=COALESCE($4,forward_group_id),config_version=config_version+1 WHERE id=$1 RETURNING id,name,delivery_ttl_seconds,forward_group_id,config_version", [input.id, ttl ?? null, ttl !== undefined, input.groupId ?? null, name ?? null])).rows[0];
		await ensureGroupDrafts(db, row);
		if (name !== undefined && name !== endpoint.name) await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'project',$2,'endpoint.renamed',$3,$4)", [actor.userId, endpoint.project_id, input.id, JSON.stringify({ name })]);
		if (ttl !== undefined || input.groupId !== undefined) await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'project',$2,'endpoint.delivery_options',$3,$4)", [actor.userId, endpoint.project_id, input.id, JSON.stringify({ deliveryTtlSeconds: row.delivery_ttl_seconds, groupId: row.forward_group_id })]);
		await appendChange(db, { scope: { type: "project", id: endpoint.project_id }, kind: "configuration.changed", resourceId: input.id });

		return {
			id: row.id as string,
			name: row.name as string,
			deliveryTtlSeconds: row.delivery_ttl_seconds as number | null,
			groupId: row.forward_group_id as string | null,
			version: row.config_version as number,
		};
	});
}

/** Remove unused configuration only; immutable publication/event history is never erased. */
export async function deleteEndpoint(pool: Pool, actor: Actor, id: string, expectedVersion: number) {
	return transaction(pool, async (db) => {
		const { endpoint } = await endpointFor(pool, actor, id, "endpoints.configure");
		await db.query("SELECT id FROM payloadbay.project WHERE id=$1 FOR UPDATE", [endpoint.project_id]);
		const locked = (await db.query("SELECT * FROM payloadbay.endpoint WHERE id=$1 FOR UPDATE", [id])).rows[0];
		if (!locked) throw new AppError("not_found", 404, "Ingress route unavailable");
		if (locked.config_version !== expectedVersion) throw new AppError("version_conflict", 409, "Ingress route changed; reload before deleting");
		// A route's own native publications (no script in either stage, as every new route starts with) are not history.
		if (await endpointHasHistory(db, id)) throw new AppError("resource_in_use", 409, "This route has saved history or related settings. Pause delivery instead; its history must be preserved.");
		await db.query("DELETE FROM payloadbay.draft WHERE endpoint_id=$1", [id]);
		await db.query("DELETE FROM payloadbay.flow_draft WHERE endpoint_id=$1", [id]);
		await db.query("UPDATE payloadbay.endpoint SET active_publication_id=NULL WHERE id=$1", [id]);
		await db.query("DELETE FROM payloadbay.publication WHERE endpoint_id=$1", [id]);
		await db.query("DELETE FROM payloadbay.endpoint WHERE id=$1", [id]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'project',$2,'endpoint.deleted',$3,$4)", [actor.userId, endpoint.project_id, id, JSON.stringify({ resourceName: locked.name })]);

		return { deleted: true };
	});
}
