import type { Pool, PoolClient } from "pg";
import { createHash, randomBytes } from "node:crypto";
import { transaction } from "./db.ts";
import { requirePermission } from "./membership.ts";
import type { Actor } from "./authorization.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { encryptPrivate, decryptPrivate } from "./private-crypto.ts";
import { craneCompletion } from "../../contracts/src/crane.ts";
import { subscribe } from "./notifications-hub.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function destinationPermission(db: Pool | PoolClient, actor: Actor, destinationId: string) {
	const destination = (await db.query("SELECT project_id FROM payloadbay.destination WHERE id=$1", [destinationId])).rows[0];
	if (!destination) throw new AppError("not_found", 404, "Destination unavailable");
	await requirePermission(db, actor, { type: "project", id: destination.project_id }, "destinations.configure");
	await requirePermission(db, actor, { type: "project", id: destination.project_id }, "payload.read");

	return destination.project_id as string;
}

export async function createCraneCredential(pool: Pool, actor: Actor, destinationId: string) {
	return transaction(pool, async (db) => {
		const projectId = await destinationPermission(db, actor, destinationId);
		await db.query("SELECT id FROM payloadbay.destination WHERE id=$1 FOR UPDATE", [destinationId]);
		await db.query("UPDATE payloadbay.runner_credential SET revoked_at=clock_timestamp() WHERE destination_id=$1 AND revoked_at IS NULL", [destinationId]);
		const token = "pabc_" + randomBytes(32).toString("hex");
		const record = (await db.query("INSERT INTO payloadbay.runner_credential(destination_id,token_digest,created_by,parent_token) VALUES($1,$2,$3,$4) RETURNING id", [destinationId, digest(token), actor.userId, actor.token ? JSON.stringify(actor.token) : null])).rows[0];
		await db.query('UPDATE payloadbay.destination SET http_config=http_config || \'{"transport":"crane"}\'::jsonb,version=version+1 WHERE id=$1', [destinationId]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'crane.credential.created',$3)", [actor.userId, projectId, destinationId]);

		return { id: record.id, token, republishRequired: true };
	});
}

export async function revokeCraneCredential(pool: Pool, actor: Actor, destinationId: string) {
	return transaction(pool, async (db) => {
		const projectId = await destinationPermission(db, actor, destinationId);
		await db.query("UPDATE payloadbay.runner_credential SET revoked_at=clock_timestamp() WHERE destination_id=$1 AND revoked_at IS NULL", [destinationId]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'crane.credential.revoked',$3)", [actor.userId, projectId, destinationId]);

		return { revoked: true };
	});
}

/** What a Crane credential reaches: one destination, or one Crane target of a forwarding group. */
export type CraneScope = { destinationId: string; targetId?: undefined } | { targetId: string; destinationId?: undefined };

/** A connected Crane's stream sends a heartbeat this often; each one refreshes presence and re-checks the credential. */
export const craneHeartbeatMs = 5000;

/** A Crane whose stream has not beaten for this long is disconnected, and its Crane target is unhealthy. */
export const cranePresenceSeconds = 15;

/** The notification key that wakes the streams of one Crane scope. */
const scopeKey = (scope: CraneScope) => (scope.targetId ? "t:" + scope.targetId : "d:" + scope.destinationId);

async function targetPermission(db: Pool | PoolClient, actor: Actor, targetId: string) {
	const target = (await db.query("SELECT g.project_id,t.kind FROM payloadbay.target t JOIN payloadbay.target_group g ON g.id=t.group_id WHERE t.id=$1", [targetId])).rows[0];
	if (!target) throw new AppError("not_found", 404, "Target unavailable");
	await requirePermission(db, actor, { type: "project", id: target.project_id }, "destinations.configure");
	await requirePermission(db, actor, { type: "project", id: target.project_id }, "payload.read");

	return target as { project_id: string; kind: string };
}

/** Issue a credential for a Crane target. It replaces any earlier one and is returned once. */
export async function createTargetCraneCredential(pool: Pool, actor: Actor, targetId: string) {
	return transaction(pool, async (db) => {
		const target = await targetPermission(db, actor, targetId);
		if (target.kind !== "crane") throw new AppError("invalid_target", 409, "Only a Crane target can have a Crane credential");
		await db.query("SELECT id FROM payloadbay.target WHERE id=$1 FOR UPDATE", [targetId]);
		await db.query("UPDATE payloadbay.runner_credential SET revoked_at=clock_timestamp() WHERE target_id=$1 AND revoked_at IS NULL", [targetId]);
		const token = "pabc_" + randomBytes(32).toString("hex");
		const record = (await db.query("INSERT INTO payloadbay.runner_credential(target_id,token_digest,created_by,parent_token) VALUES($1,$2,$3,$4) RETURNING id", [targetId, digest(token), actor.userId, actor.token ? JSON.stringify(actor.token) : null])).rows[0];
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'crane.credential.created',$3)", [actor.userId, target.project_id, targetId]);

		return { id: record.id as string, token };
	});
}

export async function revokeTargetCraneCredential(pool: Pool, actor: Actor, targetId: string) {
	return transaction(pool, async (db) => {
		const target = await targetPermission(db, actor, targetId);
		await db.query("UPDATE payloadbay.runner_credential SET revoked_at=clock_timestamp() WHERE target_id=$1 AND revoked_at IS NULL", [targetId]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'crane.credential.revoked',$3)", [actor.userId, target.project_id, targetId]);

		return { revoked: true };
	});
}

export async function authenticate(db: PoolClient, token: string): Promise<CraneScope> {
	if (!/^pabc_[a-f0-9]{64}$/.test(token)) throw new AppError("unauthenticated", 401, "Crane authentication required");
	const row = (await db.query("SELECT destination_id,target_id,created_by,parent_token FROM payloadbay.runner_credential WHERE token_digest=$1 AND revoked_at IS NULL FOR SHARE", [digest(token)])).rows[0];
	if (!row) throw new AppError("unauthenticated", 401, "Crane authentication required");
	const actor = { userId: row.created_by, ...(row.parent_token ? { token: row.parent_token } : {}) };
	if (row.target_id) {
		await targetPermission(db, actor, row.target_id);

		return { targetId: row.target_id };
	}

	await destinationPermission(db, actor, row.destination_id);

	return { destinationId: row.destination_id };
}

/** Every heartbeat, claim or acknowledgement of a connected Crane refreshes its target's presence. */
export async function recordPresence(db: PoolClient, scope: CraneScope) {
	if (scope.targetId) await db.query("UPDATE payloadbay.target SET runner_seen_at=clock_timestamp() WHERE id=$1", [scope.targetId]);
}

/**
 * Who owns a queued Crane request: a scripted delivery (it has a claim deadline) on its own lease, or a forwarding
 * execution on the execution's lease. The request is live while its owner is; `ownerExpiry` is NULL (never live) once the owner moved on.
 */
const ownerJoin = `JOIN payloadbay.delivery_attempt a ON a.id=q.id JOIN payloadbay.execution x ON x.id=a.execution_id
 LEFT JOIN payloadbay.managed_operation o ON o.execution_id=a.execution_id AND o.operation_id=a.operation_id`;
const ownerExpiry = `(CASE WHEN o.claim_deadline_at IS NOT NULL THEN CASE WHEN o.state='sending' THEN o.lease_expiry END WHEN x.state='running' AND x.dispatch_generation=a.generation THEN x.lease_expiry END)`;

const scopeCondition = (scope: CraneScope, parameter: number) => (scope.targetId ? `q.target_id=$${parameter}` : `q.destination_id=$${parameter}`);

type CraneEnvelope = {
	id: string;
	method: string;
	headers: Record<string, string>;
	bodyBase64: string;
	idempotencyKey: string;
	leaseToken: string;
	leaseExpiresAt: string;
};

/** Lease up to `limit` waiting requests of one scope, oldest first. The lease token is returned once, inside the envelope. */
export async function claimForScope(db: PoolClient, scope: CraneScope, encryptionKey: string, limit: number): Promise<CraneEnvelope[]> {
	const rows = (
		await db.query(
			`SELECT q.id,q.payload,LEAST(q.expires_at,${ownerExpiry}) AS expires_at FROM payloadbay.runner_delivery q
 ${ownerJoin}
 WHERE ${scopeCondition(scope, 1)} AND q.lease_digest IS NULL AND q.payload IS NOT NULL AND q.expires_at>clock_timestamp()+interval '1 second'
 AND a.ended_at IS NULL AND ${ownerExpiry}>clock_timestamp()+interval '1 second'
 ORDER BY q.expires_at,q.id LIMIT $2 FOR UPDATE OF q SKIP LOCKED`,
			[scope.targetId ?? scope.destinationId, limit],
		)
	).rows;
	const envelopes: CraneEnvelope[] = [];
	for (const row of rows) {
		const leaseToken = randomBytes(32).toString("hex");
		await db.query("UPDATE payloadbay.runner_delivery SET lease_digest=$2 WHERE id=$1", [row.id, digest(leaseToken)]);
		const payload = decryptPrivate<Omit<CraneEnvelope, "id" | "leaseToken" | "leaseExpiresAt">>(row.payload, encryptionKey);
		envelopes.push({
			...payload,
			id: row.id,
			leaseToken,
			leaseExpiresAt: new Date(row.expires_at).toISOString(),
		});
	}

	return envelopes;
}

/** Lease the next waiting request for the Crane holding `token`, or null. The stream uses `claimForScope`; this is its single-shot form. */
export async function claimCraneDelivery(pool: Pool, token: string, encryptionKey: string) {
	return transaction(pool, async (db) => {
		const scope = await authenticate(db, token);
		await recordPresence(db, scope);

		return (await claimForScope(db, scope, encryptionKey, 1))[0] ?? null;
	});
}

export type CraneResult = { status: number; bodyBase64: string; contentType: string } | { networkError: "local_delivery_failed" };

export async function completeCraneDelivery(pool: Pool, token: string, id: string, leaseToken: string, result: CraneResult) {
	if (!craneCompletion.safeParse({ leaseToken, result }).success) throw new AppError("invalid_input", 400, "Check the delivery result");

	return transaction(pool, async (db) => {
		const scope = await authenticate(db, token);
		await recordPresence(db, scope);
		const row = (
			await db.query(
				`SELECT q.*,q.result=$3::jsonb AS same_result,q.expires_at>clock_timestamp() AND ${ownerExpiry}>clock_timestamp() AS live
 FROM payloadbay.runner_delivery q ${ownerJoin}
 WHERE q.id=$1 AND ${scopeCondition(scope, 2)} FOR UPDATE OF q`,
				[id, scope.targetId ?? scope.destinationId, JSON.stringify(result)],
			)
		).rows[0];
		if (!row || !row.live || !row.payload || row.lease_digest !== digest(leaseToken)) throw new AppError("stale_delivery", 409, "Delivery lease is no longer active");
		if (row.result) {
			if (!row.same_result) throw new AppError("delivery_result_changed", 409, "Delivery result was already reported");
		} else {
			await db.query("UPDATE payloadbay.runner_delivery SET result=$2 WHERE id=$1", [id, JSON.stringify(result)]);
			// Wake the waiting sender at once, and the scope's streams: a settled request frees room under their ceiling.
			await db.query("SELECT pg_notify('payloadbay_crane_result',$1),pg_notify('payloadbay_crane',$2)", [id, scopeKey(scope)]);
		}

		return { recorded: true };
	});
}

/**
 * Queue one request for a Crane and wait for it to report. The Crane is addressed by scope: a destination of the
 * managed broker, or a Crane target of a forwarding group. The insert wakes the scope's connected streams in the same
 * transaction, and the Crane's acknowledgement wakes this wait, so nothing polls. `idempotencyKey` lets a caller keep
 * one stable key across attempts; managed sends derive it from the logical operation.
 */
export async function sendThroughCrane(
	pool: Pool,
	input: {
		attemptId: string;
		scope: CraneScope;
		method: string;
		headers: Record<string, string>;
		body: Buffer;
		/** One stable key for every attempt of the same logical send, so the receiver can recognize a redelivery. */
		idempotencyKey: string;
		/** Proves inside the queuing transaction that the caller still owns the send (an execution or a delivery lease). */
		fence: (db: PoolClient) => Promise<unknown>;
	},
	options: { encryptionKey?: string; timeoutMs?: number; signal?: AbortSignal },
) {
	if (!options.encryptionKey) throw new AppError("crane_unavailable", 503, "Crane transport is unavailable");
	if (Object.entries(input.headers).reduce((size, [name, value]) => size + Buffer.byteLength(name) + Buffer.byteLength(value), 0) > 16384) throw new AppError("headers_too_large", 413, "Crane request headers exceed 16 KiB");
	const payload = encryptPrivate(
		{
			method: input.method,
			headers: input.headers,
			bodyBase64: input.body.toString("base64"),
			idempotencyKey: input.idempotencyKey,
		},
		options.encryptionKey,
	);
	const timeout = Math.min(options.timeoutMs ?? 10000, 60000);

	let wake: () => void = () => {};

	const unsubscribe = await subscribe(pool, "payloadbay_crane_result", input.attemptId, () => wake());
	try {
		await transaction(pool, async (db) => {
			await input.fence(db);
			await db.query("INSERT INTO payloadbay.runner_delivery(id,destination_id,target_id,payload,expires_at) VALUES($1,$2,$3,$4,clock_timestamp()+$5*interval '1 millisecond')", [input.attemptId, input.scope.destinationId ?? null, input.scope.targetId ?? null, payload, timeout]);
			await db.query("SELECT pg_notify('payloadbay_crane',$1)", [scopeKey(input.scope)]);
		});
		const deadline = performance.now() + timeout;
		let claimed = false;
		while (!options.signal?.aborted) {
			const row = (await pool.query("SELECT result,lease_digest IS NOT NULL AS claimed FROM payloadbay.runner_delivery WHERE id=$1", [input.attemptId])).rows[0];
			if (row?.result) return row.result as CraneResult;
			claimed = Boolean(row?.claimed);
			const left = deadline - performance.now();
			if (left <= 0) break;
			// Sleep until the acknowledgement's notification, the deadline or the caller's abort, whichever comes first.
			await new Promise<void>((resolve) => {
				const timer = setTimeout(done, left);

				function done() {
					clearTimeout(timer);
					options.signal?.removeEventListener("abort", done);
					wake = () => {};

					resolve();
				}

				wake = done;
				options.signal?.addEventListener("abort", done);
			});
		}

		// A lease that was taken and never acknowledged means the Crane dropped mid-delivery; an untaken one means none was connected.
		throw new AppError(claimed ? "crane_lease_expired" : "crane_unclaimed", 503, "Crane did not report delivery before the deadline");
	} finally {
		unsubscribe();
		await pool.query("UPDATE payloadbay.runner_delivery SET payload=NULL,result=NULL,expires_at=clock_timestamp() WHERE id=$1", [input.attemptId]);
	}
}
