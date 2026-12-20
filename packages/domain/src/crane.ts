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

/** Where a Crane request is queued: one Crane target of a target group. */
export type CraneScope = { targetId: string };

/** What an authenticated Crane may reach: the Crane targets its credential is bound to now. */
export type CraneAccess = { credentialId: string; targetIds: string[] };

/** A connected Crane's stream sends a heartbeat this often; each one refreshes presence and re-checks the credential. */
export const craneHeartbeatMs = 5000;

/** A Crane whose stream has not beaten for this long is disconnected, and its Crane target is unhealthy. */
export const cranePresenceSeconds = 15;

/** The most Crane targets one credential may be bound to. */
export const craneBindingLimit = 64;

/** The notification key that wakes the streams serving one Crane target: `t:<targetId>`. */
export const scopeKey = (scope: CraneScope) => "t:" + scope.targetId;

/** The notification keys an authenticated Crane's stream listens on: one per bound target. */
export const accessKeys = (access: CraneAccess) => access.targetIds.map((targetId) => "t:" + targetId);

async function projectPermission(db: Pool | PoolClient, actor: Actor, projectId: string) {
	await requirePermission(db, actor, { type: "project", id: projectId }, "destinations.configure");
	await requirePermission(db, actor, { type: "project", id: projectId }, "payload.read");
}

async function targetPermission(db: Pool | PoolClient, actor: Actor, targetId: string) {
	const target = (await db.query("SELECT g.project_id,t.kind FROM payloadbay.target t JOIN payloadbay.target_group g ON g.id=t.group_id WHERE t.id=$1", [targetId])).rows[0];
	if (!target) throw new AppError("not_found", 404, "Target unavailable");
	await projectPermission(db, actor, target.project_id);

	return target as { project_id: string; kind: string };
}

type CredentialRow = { id: string; project_id: string };

/** An active project credential, locked for the caller's transaction, after checking the caller may manage it. */
async function lockCredential(db: PoolClient, actor: Actor, credentialId: string): Promise<CredentialRow> {
	const row = (await db.query("SELECT id,project_id FROM payloadbay.runner_credential WHERE id=$1 AND project_id IS NOT NULL AND revoked_at IS NULL FOR UPDATE", [credentialId])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Crane credential unavailable");
	await projectPermission(db, actor, row.project_id);

	return row;
}

/**
 * Check that every target exists, is a Crane target of `projectId` and is not bound to another active credential,
 * locking the target rows so two credentials cannot take the same target concurrently. With `move`, a target bound to
 * another credential is taken out of it instead (a credential left without targets is revoked), so a target can change
 * its Crane in one step.
 */
async function bindableTargets(db: PoolClient, projectId: string, targetIds: string[], credentialId?: string, move = false) {
	const unique = [...new Set(targetIds)];
	const rows = (
		await db.query(
			`SELECT t.id,t.kind,g.project_id,b.credential_id FROM payloadbay.target t JOIN payloadbay.target_group g ON g.id=t.group_id
 LEFT JOIN payloadbay.runner_credential_target b ON b.target_id=t.id WHERE t.id=ANY($1::uuid[]) ORDER BY t.id FOR UPDATE OF t`,
			[unique],
		)
	).rows as {
		id: string;
		kind: string;
		project_id: string;
		credential_id: string | null;
	}[];
	// A target in another project is reported exactly like a missing one, so a binding request reveals nothing outside the project.
	if (rows.length !== unique.length || rows.some((row) => row.project_id !== projectId)) throw new AppError("not_found", 404, "Target unavailable");
	if (rows.some((row) => row.kind !== "crane")) throw new AppError("invalid_target", 409, "Only a Crane target can have a Crane credential");
	const elsewhere = rows.filter((row) => row.credential_id && row.credential_id !== credentialId);
	if (elsewhere.length && !move) throw new AppError("crane_target_bound", 409, "A target already has a Crane credential; remove it there first");
	for (const row of elsewhere) await releaseTarget(db, row.id);

	return rows;
}

/**
 * A credential that serves more than one target needs a local URL on each: the Crane learns where to send a delivery
 * from its target, and only a Crane with one target may fall back to its own `PAYLOADBAY_CRANE_TARGET`.
 */
async function assertAddressed(db: PoolClient, credentialId: string) {
	const rows = (await db.query("SELECT t.delivery_url FROM payloadbay.runner_credential_target b JOIN payloadbay.target t ON t.id=b.target_id WHERE b.credential_id=$1", [credentialId])).rows;
	if (rows.length > craneBindingLimit) throw new AppError("invalid_input", 400, `A Crane credential can serve at most ${craneBindingLimit} targets`);
	if (rows.length > 1 && rows.some((row) => !row.delivery_url)) throw new AppError("crane_url_required", 409, "Give every target a local URL before one Crane serves several targets");
}

async function insertCredential(db: PoolClient, actor: Actor, projectId: string, name: string | null = null) {
	const token = "pabc_" + randomBytes(32).toString("hex");
	const record = (await db.query("INSERT INTO payloadbay.runner_credential(project_id,token_digest,created_by,parent_token,name) VALUES($1,$2,$3,$4,$5) RETURNING id", [projectId, digest(token), actor.userId, actor.token ? JSON.stringify(actor.token) : null, name])).rows[0];

	return { id: record.id as string, token };
}

/** Bind targets. A stream already open for this credential starts serving them at its next heartbeat. */
async function bind(db: PoolClient, credentialId: string, projectId: string, targetIds: string[]) {
	await db.query("INSERT INTO payloadbay.runner_credential_target(credential_id,target_id,project_id) SELECT $1,unnest($2::uuid[]),$3 ON CONFLICT DO NOTHING", [credentialId, [...new Set(targetIds)], projectId]);
}

async function revokeCredentialRow(db: PoolClient, credentialId: string) {
	await db.query("UPDATE payloadbay.runner_credential SET revoked_at=clock_timestamp() WHERE id=$1 AND revoked_at IS NULL", [credentialId]);
	await db.query("DELETE FROM payloadbay.runner_credential_target WHERE credential_id=$1", [credentialId]);
}

/** Revoke every credential a person created. It acts with that person's access, so it ends with the account. */
export async function revokeCreatorCredentials(db: PoolClient, actor: Actor) {
	const rows = (await db.query("SELECT id,project_id FROM payloadbay.runner_credential WHERE created_by=$1 AND revoked_at IS NULL ORDER BY id FOR UPDATE", [actor.userId])).rows;
	for (const row of rows) {
		await revokeCredentialRow(db, row.id);
		if (row.project_id) await audit(db, actor, row.project_id, "crane.credential.revoked", row.id);
	}
}

async function audit(db: PoolClient, actor: Actor, projectId: string, operation: string, resourceId: string) {
	await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,$3,$4)", [actor.userId, projectId, operation, resourceId]);
}

/** Whether a Crane uses the credential right now, from its last heartbeat: the same presence window as its targets. */
const credentialStateSql = `(CASE WHEN c.last_seen_at IS NULL THEN 'never_connected' WHEN c.last_seen_at>clock_timestamp()-make_interval(secs=>${cranePresenceSeconds}) THEN 'connected' ELSE 'disconnected' END)`;

export type CraneCredentialView = {
	id: string;
	projectId: string;
	/** What people call this Crane; null for a credential created without one. */
	name: string | null;
	createdAt: string;
	/** The last time a Crane using this credential was seen, or null before its first connection. */
	lastSeenAt: string | null;
	state: "never_connected" | "connected" | "disconnected";
	targets: {
		id: string;
		name: string;
		deliveryUrl: string | null;
		groupId: string;
		groupName: string;
	}[];
};

/** A project credential as clients see it. The token itself is only ever returned once, on creation. */
async function credentialView(db: Pool | PoolClient, credentialId: string): Promise<CraneCredentialView> {
	const row = (
		await db.query(
			`SELECT c.id,c.project_id,c.name,c.created_at,c.last_seen_at,${credentialStateSql} AS state,
 COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'deliveryUrl',t.delivery_url,'groupId',g.id,'groupName',g.name) ORDER BY t.name,t.id) FILTER (WHERE t.id IS NOT NULL),'[]') AS targets
 FROM payloadbay.runner_credential c LEFT JOIN payloadbay.runner_credential_target b ON b.credential_id=c.id LEFT JOIN payloadbay.target t ON t.id=b.target_id
 LEFT JOIN payloadbay.target_group g ON g.id=t.group_id
 WHERE c.id=$1 GROUP BY c.id`,
			[credentialId],
		)
	).rows[0];

	return {
		id: row.id as string,
		projectId: row.project_id as string,
		name: (row.name as string | null) ?? null,
		createdAt: (row.created_at as Date).toISOString(),
		lastSeenAt: (row.last_seen_at as Date | null)?.toISOString() ?? null,
		state: row.state as CraneCredentialView["state"],
		targets: row.targets as CraneCredentialView["targets"],
	};
}

const bindingCount = (targetIds: string[]) => {
	if (targetIds.length < 1 || new Set(targetIds).size > craneBindingLimit) throw new AppError("invalid_input", 400, `Choose from 1 to ${craneBindingLimit} Crane targets`);
};

export type CraneCredentialOptions = {
	/** What people call this Crane, such as "My laptop". */
	name?: string;
	/** Take targets that another credential serves out of it instead of refusing with `crane_target_bound`. */
	move?: boolean;
};

const cleanName = (name: string | undefined) => {
	const trimmed = name?.trim();
	if (trimmed !== undefined && (trimmed.length < 1 || trimmed.length > 100)) throw new AppError("invalid_input", 400, "Give the Crane a name of 1 to 100 characters");

	return trimmed || null;
};

/**
 * Issue one credential for a set of Crane targets of one project. Every target must be free unless `move` is set: a
 * target has at most one active credential. The token is returned once.
 */
export async function createProjectCraneCredential(pool: Pool, actor: Actor, projectId: string, targetIds: string[], options: CraneCredentialOptions = {}) {
	bindingCount(targetIds);
	const name = cleanName(options.name);

	return transaction(pool, async (db) => {
		await projectPermission(db, actor, projectId);
		await bindableTargets(db, projectId, targetIds, undefined, options.move);
		const credential = await insertCredential(db, actor, projectId, name);
		await bind(db, credential.id, projectId, targetIds);
		await assertAddressed(db, credential.id);
		await audit(db, actor, projectId, "crane.credential.created", credential.id);

		return { ...(await credentialView(db, credential.id)), token: credential.token };
	});
}

/** One active project credential and the targets it serves. */
export async function getProjectCraneCredential(pool: Pool, actor: Actor, credentialId: string) {
	const row = (await pool.query("SELECT project_id FROM payloadbay.runner_credential WHERE id=$1 AND project_id IS NOT NULL AND revoked_at IS NULL", [credentialId])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Crane credential unavailable");
	await projectPermission(pool, actor, row.project_id);

	return credentialView(pool, credentialId);
}

/** Rename a Crane. The token and the running Crane stay as they are. */
export async function renameProjectCraneCredential(pool: Pool, actor: Actor, credentialId: string, name: string) {
	const cleaned = cleanName(name);
	if (!cleaned) throw new AppError("invalid_input", 400, "Give the Crane a name of 1 to 100 characters");

	return transaction(pool, async (db) => {
		const credential = await lockCredential(db, actor, credentialId);
		await db.query("UPDATE payloadbay.runner_credential SET name=$2 WHERE id=$1", [credential.id, cleaned]);
		await audit(db, actor, credential.project_id, "crane.credential.updated", credential.id);

		return credentialView(db, credential.id);
	});
}

/** The project's active Crane credentials and the targets each one serves. */
export async function listProjectCraneCredentials(pool: Pool, actor: Actor, projectId: string) {
	await projectPermission(pool, actor, projectId);
	const ids = (await pool.query("SELECT id FROM payloadbay.runner_credential WHERE project_id=$1 AND revoked_at IS NULL ORDER BY created_at,id", [projectId])).rows;

	return { credentials: await Promise.all(ids.map((row) => credentialView(pool, row.id))) };
}

/**
 * Bind more targets to an active credential. The token stays the same and the running Crane needs no change. With
 * `move`, targets served by another credential change to this one.
 */
export async function addCraneCredentialTargets(pool: Pool, actor: Actor, credentialId: string, targetIds: string[], options: Pick<CraneCredentialOptions, "move"> = {}) {
	bindingCount(targetIds);

	return transaction(pool, async (db) => {
		const credential = await lockCredential(db, actor, credentialId);
		await bindableTargets(db, credential.project_id, targetIds, credential.id, options.move);
		await bind(db, credential.id, credential.project_id, targetIds);
		await assertAddressed(db, credential.id);
		await audit(db, actor, credential.project_id, "crane.credential.updated", credential.id);

		return credentialView(db, credential.id);
	});
}

/** Unbind one target. The last target cannot be removed: revoke the credential instead. */
export async function removeCraneCredentialTarget(pool: Pool, actor: Actor, credentialId: string, targetId: string) {
	return transaction(pool, async (db) => {
		const credential = await lockCredential(db, actor, credentialId);
		const bound = (await db.query("SELECT target_id FROM payloadbay.runner_credential_target WHERE credential_id=$1", [credential.id])).rows.map((row) => row.target_id as string);
		if (!bound.includes(targetId)) throw new AppError("not_found", 404, "Target unavailable");
		if (bound.length === 1) throw new AppError("crane_credential_last_target", 409, "A Crane credential needs at least one target; revoke it instead");
		await db.query("DELETE FROM payloadbay.runner_credential_target WHERE credential_id=$1 AND target_id=$2", [credential.id, targetId]);
		await audit(db, actor, credential.project_id, "crane.credential.updated", credential.id);

		return credentialView(db, credential.id);
	});
}

/** Revoke a project credential: its stream ends at the next heartbeat and every target it served stops. */
export async function revokeProjectCraneCredential(pool: Pool, actor: Actor, credentialId: string) {
	return transaction(pool, async (db) => {
		const credential = await lockCredential(db, actor, credentialId);
		await revokeCredentialRow(db, credential.id);
		await audit(db, actor, credential.project_id, "crane.credential.revoked", credential.id);

		return { revoked: true };
	});
}

/**
 * Take one target out of whatever credential serves it: a credential that served only this target is revoked, a
 * shared one keeps its other targets.
 */
async function releaseTarget(db: PoolClient, targetId: string) {
	const binding = (await db.query("SELECT b.credential_id,(SELECT count(*) FROM payloadbay.runner_credential_target o WHERE o.credential_id=b.credential_id)::int AS bound FROM payloadbay.runner_credential_target b WHERE b.target_id=$1", [targetId])).rows[0];
	if (!binding) return;
	await db.query("SELECT id FROM payloadbay.runner_credential WHERE id=$1 FOR UPDATE", [binding.credential_id]);
	if (binding.bound === 1) await revokeCredentialRow(db, binding.credential_id);
	else await db.query("DELETE FROM payloadbay.runner_credential_target WHERE target_id=$1", [targetId]);
}

/** Issue a credential for one Crane target (the single-target setup). It takes the target out of any earlier credential first and is returned once. */
export async function createTargetCraneCredential(pool: Pool, actor: Actor, targetId: string) {
	return transaction(pool, async (db) => {
		const target = await targetPermission(db, actor, targetId);
		if (target.kind !== "crane") throw new AppError("invalid_target", 409, "Only a Crane target can have a Crane credential");
		await db.query("SELECT id FROM payloadbay.target WHERE id=$1 FOR UPDATE", [targetId]);
		await releaseTarget(db, targetId);
		const credential = await insertCredential(db, actor, target.project_id);
		await bind(db, credential.id, target.project_id, [targetId]);
		await audit(db, actor, target.project_id, "crane.credential.created", targetId);

		return credential;
	});
}

/** Stop Crane delivery to one target. A credential shared with other targets keeps serving them. */
export async function revokeTargetCraneCredential(pool: Pool, actor: Actor, targetId: string) {
	return transaction(pool, async (db) => {
		const target = await targetPermission(db, actor, targetId);
		await db.query("SELECT id FROM payloadbay.target WHERE id=$1 FOR UPDATE", [targetId]);
		await releaseTarget(db, targetId);
		await audit(db, actor, target.project_id, "crane.credential.revoked", targetId);

		return { revoked: true };
	});
}

export async function authenticate(db: PoolClient, token: string): Promise<CraneAccess> {
	if (!/^pabc_[a-f0-9]{64}$/.test(token)) throw new AppError("unauthenticated", 401, "Crane authentication required");
	const row = (await db.query("SELECT id,project_id,created_by,parent_token FROM payloadbay.runner_credential WHERE token_digest=$1 AND revoked_at IS NULL AND project_id IS NOT NULL FOR SHARE", [digest(token)])).rows[0];
	if (!row) throw new AppError("unauthenticated", 401, "Crane authentication required");
	// The credential acts with its creator's access as it is now: a creator who lost access takes the credential with them.
	const actor = { userId: row.created_by, ...(row.parent_token ? { token: row.parent_token } : {}) };
	await projectPermission(db, actor, row.project_id);
	const targets = (await db.query("SELECT t.id FROM payloadbay.runner_credential_target b JOIN payloadbay.target t ON t.id=b.target_id JOIN payloadbay.target_group g ON g.id=t.group_id WHERE b.credential_id=$1 AND g.project_id=$2 ORDER BY t.id", [row.id, row.project_id])).rows as { id: string }[];

	return { credentialId: row.id, targetIds: targets.map((target) => target.id) };
}

/**
 * Presence is written at most this often. With a heartbeat every {@link craneHeartbeatMs}, a beating Crane's last
 * write is never older than this plus one heartbeat, which stays inside {@link cranePresenceSeconds}.
 */
export const cranePresenceRefreshSeconds = 5;

/**
 * Every heartbeat, claim or acknowledgement of a connected Crane refreshes the presence of every target it serves.
 * Call it with the pool, after the request's transaction has committed: each statement commits on its own, so the
 * credential row is never locked across other statements, and only a write older than
 * {@link cranePresenceRefreshSeconds} touches the row at all. Updating it inside the transaction that holds
 * `authenticate`'s share lock made concurrent calls of one Crane deadlock. Presence is best effort: a failed write is
 * retried by the next heartbeat and never fails the request.
 */
export async function recordPresence(pool: Pool, access: CraneAccess) {
	try {
		await pool.query("UPDATE payloadbay.runner_credential SET last_seen_at=clock_timestamp() WHERE id=$1 AND (last_seen_at IS NULL OR last_seen_at<clock_timestamp()-make_interval(secs=>$2))", [access.credentialId, cranePresenceRefreshSeconds]);
		if (!access.targetIds.length) return;
		// Rows are locked in id order, so two writers of overlapping targets wait for each other instead of deadlocking.
		await pool.query(
			`UPDATE payloadbay.target SET runner_seen_at=clock_timestamp() WHERE id IN (SELECT id FROM payloadbay.target WHERE id=ANY($1::uuid[])
 AND (runner_seen_at IS NULL OR runner_seen_at<clock_timestamp()-make_interval(secs=>$2)) ORDER BY id FOR NO KEY UPDATE)`,
			[access.targetIds, cranePresenceRefreshSeconds],
		);
	} catch (error) {
		console.error("Crane presence not recorded", error instanceof Error ? error.message : error);
	}
}

/**
 * Who owns a queued Crane request: the delivering execution, on its lease. The request is live while the execution is;
 * `ownerExpiry` is NULL (never live) once the execution moved on.
 */
const ownerJoin = "JOIN payloadbay.delivery_attempt a ON a.id=q.id JOIN payloadbay.execution x ON x.id=a.execution_id";
const ownerExpiry = "(CASE WHEN x.state='running' AND x.dispatch_generation=a.generation THEN x.lease_expiry END)";

/** The queue rows an authenticated Crane may see, as a condition on `q` and its parameter. */
const accessCondition = (parameter: number) => `q.target_id=ANY($${parameter}::uuid[])`;

export const accessParameter = (access: CraneAccess) => access.targetIds;

type CraneEnvelope = {
	id: string;
	method: string;
	headers: Record<string, string>;
	bodyBase64: string;
	idempotencyKey: string;
	/** The target's local delivery URL as it is set right now; absent when the target has none. */
	url?: string;
	leaseToken: string;
	leaseExpiresAt: string;
};

/**
 * Lease up to `limit` waiting requests the Crane may see, oldest first. The lease token is returned once, inside the
 * envelope, and the envelope carries the target's local URL as it is now, so a changed URL applies to the next request.
 */
export async function claimForScope(db: PoolClient, access: CraneAccess, encryptionKey: string, limit: number): Promise<CraneEnvelope[]> {
	if (!access.targetIds.length) return [];
	const rows = (
		await db.query(
			`SELECT q.id,q.payload,t.delivery_url,LEAST(q.expires_at,${ownerExpiry}) AS expires_at FROM payloadbay.runner_delivery q
 ${ownerJoin} LEFT JOIN payloadbay.target t ON t.id=q.target_id
 WHERE ${accessCondition(1)} AND q.lease_digest IS NULL AND q.payload IS NOT NULL AND q.expires_at>clock_timestamp()+interval '1 second'
 AND (q.pickup_until IS NULL OR q.pickup_until>clock_timestamp())
 AND a.ended_at IS NULL AND ${ownerExpiry}>clock_timestamp()+interval '1 second'
 ORDER BY q.expires_at,q.id LIMIT $2 FOR UPDATE OF q SKIP LOCKED`,
			[accessParameter(access), limit],
		)
	).rows;
	const envelopes: CraneEnvelope[] = [];
	for (const row of rows) {
		const leaseToken = randomBytes(32).toString("hex");
		await db.query("UPDATE payloadbay.runner_delivery SET lease_digest=$2 WHERE id=$1", [row.id, digest(leaseToken)]);
		const payload = decryptPrivate<Omit<CraneEnvelope, "id" | "url" | "leaseToken" | "leaseExpiresAt">>(row.payload, encryptionKey);
		envelopes.push({
			...payload,
			id: row.id,
			...(row.delivery_url ? { url: row.delivery_url as string } : {}),
			leaseToken,
			leaseExpiresAt: new Date(row.expires_at).toISOString(),
		});
	}

	return envelopes;
}

/** Lease the next waiting request for the Crane holding `token`, or null. The stream uses `claimForScope`; this is its single-shot form. */
export async function claimCraneDelivery(pool: Pool, token: string, encryptionKey: string) {
	const { access, envelope } = await transaction(pool, async (db) => {
		const access = await authenticate(db, token);

		return { access, envelope: (await claimForScope(db, access, encryptionKey, 1))[0] ?? null };
	});
	await recordPresence(pool, access);

	return envelope;
}

export type CraneResult = { status: number; bodyBase64: string; contentType: string } | { networkError: "local_delivery_failed" };

export async function completeCraneDelivery(pool: Pool, token: string, id: string, leaseToken: string, result: CraneResult) {
	if (!craneCompletion.safeParse({ leaseToken, result }).success) throw new AppError("invalid_input", 400, "Check the delivery result");

	const { access } = await transaction(pool, async (db) => {
		const access = await authenticate(db, token);
		// A Crane target's response is never kept, only its status, so a target URL cannot be used to read a private service.
		const stored = "status" in result ? { status: result.status, bodyBase64: "", contentType: "" } : result;
		const row = (
			await db.query(
				`SELECT q.*,q.result=$3::jsonb AS same_result,q.expires_at>clock_timestamp() AND ${ownerExpiry}>clock_timestamp() AS live
 FROM payloadbay.runner_delivery q ${ownerJoin}
 WHERE q.id=$1 AND ${accessCondition(2)} FOR UPDATE OF q`,
				[id, accessParameter(access), JSON.stringify(stored)],
			)
		).rows[0];
		// A credential acknowledges only requests of targets it is bound to now; anything else looks like an expired lease.
		if (!row || !row.live || !row.payload || row.lease_digest !== digest(leaseToken)) throw new AppError("stale_delivery", 409, "Delivery lease is no longer active");
		if (row.result) {
			if (!row.same_result) throw new AppError("delivery_result_changed", 409, "Delivery result was already reported");
		} else {
			await db.query("UPDATE payloadbay.runner_delivery SET result=$2 WHERE id=$1", [id, JSON.stringify(stored)]);
			// Wake the waiting sender at once, and the request's streams: a settled request frees room under their ceiling.
			await db.query("SELECT pg_notify('payloadbay_crane_result',$1),pg_notify('payloadbay_crane',$2)", [id, "t:" + row.target_id]);
		}

		return { access };
	});
	await recordPresence(pool, access);

	return { recorded: true };
}

/**
 * Queue one request for a Crane target and wait for the Crane to report. The insert wakes the target's connected
 * streams in the same transaction, and the Crane's acknowledgement wakes this wait, so nothing polls. `idempotencyKey`
 * lets a caller keep one stable key across attempts.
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
		/** Proves inside the queuing transaction that the caller still owns the send (its execution lease). */
		fence: (db: PoolClient) => Promise<unknown>;
	},
	options: {
		encryptionKey?: string;
		timeoutMs?: number;
		/** A Crane must take the request within this time (the rest of the route's time to live); one that did may still answer until the timeout. */
		pickupMs?: number | null;
		signal?: AbortSignal;
	},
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
			await db.query("INSERT INTO payloadbay.runner_delivery(id,target_id,payload,expires_at,pickup_until) VALUES($1,$2,$3,clock_timestamp()+$4*interval '1 millisecond',clock_timestamp()+$5::float8*interval '1 millisecond')", [input.attemptId, input.scope.targetId, payload, timeout, options.pickupMs ?? null]);
			await db.query("SELECT pg_notify('payloadbay_crane',$1)", [scopeKey(input.scope)]);
		});
		const deadline = performance.now() + timeout;
		// One second on top, so a claim that was just committing at the end of the pickup time is still seen.
		const pickupDeadline = Math.min(deadline, performance.now() + (options.pickupMs ?? timeout) + 1000);
		let claimed = false;
		while (!options.signal?.aborted) {
			const row = (await pool.query("SELECT result,lease_digest IS NOT NULL AS claimed FROM payloadbay.runner_delivery WHERE id=$1", [input.attemptId])).rows[0];
			if (row?.result) return row.result as CraneResult;
			claimed = Boolean(row?.claimed);
			const left = (claimed ? deadline : pickupDeadline) - performance.now();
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
