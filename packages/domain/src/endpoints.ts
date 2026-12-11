import { scheduleDispatch } from "./execution-lease.ts";
import { deliveryTemplate } from "../../script-sdk/src/templates/delivery.ts";
import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db.ts";
import { appendChange } from "./changes.ts";
import { requirePermission } from "./membership.ts";
import type { Actor } from "./authorization.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { ensureGroupDrafts } from "./publication.ts";

export async function endpointFor(pool: Pool | PoolClient, actor: Actor, id: string, permission: "metadata.read" | "code.read" | "code.edit" | "code.publish" | "endpoints.configure" = "metadata.read") {
	const endpoint = (await pool.query("SELECT e.*,g.name AS forward_group_name FROM payloadbay.endpoint e LEFT JOIN payloadbay.target_group g ON g.id=e.forward_group_id WHERE e.id=$1", [id])).rows[0];
	if (!endpoint) throw new AppError("not_found", 404, "Ingress route unavailable");
	const held = await requirePermission(pool, actor, { type: "project", id: endpoint.project_id }, permission);

	return { endpoint, permissions: [...held] };
}

export async function listEndpoints(pool: Pool, actor: Actor, projectId: string) {
	await requirePermission(pool, actor, { type: "project", id: projectId }, "metadata.read");

	return (await pool.query("SELECT e.id,e.name,e.slug,e.active_publication_id,e.paused,e.priority,e.config_version,e.forward_group_id,e.delivery_ttl_seconds,g.name AS forward_group_name FROM payloadbay.endpoint e LEFT JOIN payloadbay.target_group g ON g.id=e.forward_group_id WHERE e.project_id=$1 ORDER BY e.name,e.id LIMIT 200", [projectId])).rows;
}

export async function createEndpoint(
	pool: Pool,
	actor: Actor,
	input: {
		projectId: string;
		name: string;
		slug: string;
		priority?: 0 | 50;
	},
) {
	if (!input.name.trim() || input.name.length > 100 || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.slug)) throw new AppError("invalid_input", 400, "Provide a name and lowercase slug");

	return transaction(pool, async (db) => {
		await requirePermission(db, actor, { type: "project", id: input.projectId }, "endpoints.configure");
		const endpoint = (await db.query("INSERT INTO payloadbay.endpoint(project_id,name,slug,ingress_key,priority) VALUES($1,$2,$3,$4,$5) RETURNING id,name,slug,config_version,ingress_key", [input.projectId, input.name.trim(), input.slug, randomBytes(24).toString("base64url"), input.priority ?? 0])).rows[0];
		await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body) VALUES($1,'ingress',$2),($1,'processing',$3)", [endpoint.id, 'export async function POST(ctx: IngressContext): Promise<IngressDecision> {\n\treturn ctx.reject({ status: 503, body: "Configure and publish your ingress handler first." });\n}\n', deliveryTemplate.body]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'project',$2,'endpoint.created',$3,$4)", [actor.userId, input.projectId, endpoint.id, JSON.stringify({ resourceName: endpoint.name })]);

		return endpoint;
	}).catch((error) => {
		if (error?.code === "23505") throw new AppError("slug_conflict", 409, "This slug is already used in the project");
		throw error;
	});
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
 * Change a route's delivery options. The time to live counts from when Payload Bay received an event; once it has passed,
 * the event is never delivered, not on retry and not when a Crane reconnects. Null removes the limit.
 */
export async function updateEndpointDelivery(pool: Pool, actor: Actor, input: { id: string; deliveryTtlSeconds: number | null; expectedVersion: number }) {
	const ttl = input.deliveryTtlSeconds;
	if (ttl !== null && (!Number.isInteger(ttl) || ttl < 1 || ttl > maxDeliveryTtlSeconds)) throw new AppError("invalid_input", 400, "Choose a time to live between 1 second and 30 days");

	return transaction(pool, async (db) => {
		const endpoint = (await db.query("SELECT * FROM payloadbay.endpoint WHERE id=$1", [input.id])).rows[0];
		if (!endpoint) throw new AppError("not_found", 404, "Ingress route unavailable");
		await requirePermission(db, actor, { type: "project", id: endpoint.project_id }, "endpoints.configure");
		const locked = (await db.query("SELECT config_version FROM payloadbay.endpoint WHERE id=$1 FOR UPDATE", [input.id])).rows[0];
		if (locked.config_version !== input.expectedVersion) throw new AppError("version_conflict", 409, "Ingress route changed; reload before changing delivery options");
		const row = (await db.query("UPDATE payloadbay.endpoint SET delivery_ttl_seconds=$2,config_version=config_version+1 WHERE id=$1 RETURNING id,delivery_ttl_seconds,config_version", [input.id, ttl])).rows[0];
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'project',$2,'endpoint.delivery_options',$3,$4)", [actor.userId, endpoint.project_id, input.id, JSON.stringify({ deliveryTtlSeconds: ttl })]);
		await appendChange(db, { scope: { type: "project", id: endpoint.project_id }, kind: "configuration.changed", resourceId: input.id });

		return { id: row.id as string, deliveryTtlSeconds: row.delivery_ttl_seconds as number | null, version: row.config_version as number };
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
		const used = await db.query("SELECT 1 FROM payloadbay.publication WHERE endpoint_id=$1 UNION ALL SELECT 1 FROM payloadbay.event WHERE endpoint_id=$1 UNION ALL SELECT 1 FROM payloadbay.notification_rule WHERE endpoint_id=$1 UNION ALL SELECT 1 FROM payloadbay.middleware_binding WHERE scope_type='endpoint' AND scope_id=$1 UNION ALL SELECT 1 FROM payloadbay.saved_script_test WHERE endpoint_id=$1 LIMIT 1", [id]);
		if (used.rowCount) throw new AppError("resource_in_use", 409, "This route has saved history or related settings. Pause delivery instead; its history must be preserved.");
		await db.query("DELETE FROM payloadbay.draft WHERE endpoint_id=$1", [id]);
		await db.query("DELETE FROM payloadbay.endpoint WHERE id=$1", [id]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'project',$2,'endpoint.deleted',$3,$4)", [actor.userId, endpoint.project_id, id, JSON.stringify({ resourceName: locked.name })]);

		return { deleted: true };
	});
}
