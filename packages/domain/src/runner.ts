import type { Pool, PoolClient } from "pg";
import { createHash, randomBytes } from "node:crypto";
import { transaction } from "./db.ts";
import { requirePermission } from "./membership.ts";
import type { Actor } from "./authorization.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { encryptPrivate, decryptPrivate } from "./private-crypto.ts";
import { assertAuthority, type Authority } from "./execution-lease.ts";
import { runnerCompletion } from "../../contracts/src/runner.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function destinationPermission(db: Pool | PoolClient, actor: Actor, destinationId: string) {
	const destination = (await db.query("SELECT project_id FROM payloadbay.destination WHERE id=$1", [destinationId])).rows[0];
	if (!destination) throw new AppError("not_found", 404, "Destination unavailable");
	await requirePermission(db, actor, { type: "project", id: destination.project_id }, "destinations.configure");
	await requirePermission(db, actor, { type: "project", id: destination.project_id }, "payload.read");

	return destination.project_id as string;
}

export async function createRunnerCredential(pool: Pool, actor: Actor, destinationId: string) {
	return transaction(pool, async (db) => {
		const projectId = await destinationPermission(db, actor, destinationId);
		await db.query("SELECT id FROM payloadbay.destination WHERE id=$1 FOR UPDATE", [destinationId]);
		await db.query("UPDATE payloadbay.runner_credential SET revoked_at=clock_timestamp() WHERE destination_id=$1 AND revoked_at IS NULL", [destinationId]);
		const token = "pabr_" + randomBytes(32).toString("hex");
		const record = (await db.query("INSERT INTO payloadbay.runner_credential(destination_id,token_digest,created_by,parent_token) VALUES($1,$2,$3,$4) RETURNING id", [destinationId, digest(token), actor.userId, actor.token ? JSON.stringify(actor.token) : null])).rows[0];
		await db.query('UPDATE payloadbay.destination SET http_config=http_config || \'{"transport":"runner"}\'::jsonb,version=version+1 WHERE id=$1', [destinationId]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'runner.credential.created',$3)", [actor.userId, projectId, destinationId]);

		return { id: record.id, token, republishRequired: true };
	});
}

export async function revokeRunnerCredential(pool: Pool, actor: Actor, destinationId: string) {
	return transaction(pool, async (db) => {
		const projectId = await destinationPermission(db, actor, destinationId);
		await db.query("UPDATE payloadbay.runner_credential SET revoked_at=clock_timestamp() WHERE destination_id=$1 AND revoked_at IS NULL", [destinationId]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'runner.credential.revoked',$3)", [actor.userId, projectId, destinationId]);

		return { revoked: true };
	});
}

/** Where a Runner delivery is queued: a destination of the managed broker, or one Runner target of a forwarding group. */
export type RunnerScope = { destinationId: string; targetId?: undefined } | { targetId: string; destinationId?: undefined };

/** A Runner that has not polled for this long is disconnected, and its Runner target is unhealthy. */
export const runnerPresenceSeconds = 20;

/** The most Runner targets one credential may be bound to, and the most keys one claim may name. */
export const runnerBindingLimit = 64;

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
	if (!row) throw new AppError("not_found", 404, "Runner credential unavailable");
	await projectPermission(db, actor, row.project_id);

	return row;
}

/**
 * Check that every target exists, is a Runner target of `projectId` and is not bound to another active credential,
 * locking the target rows so two credentials cannot claim the same target concurrently.
 */
async function bindableTargets(db: PoolClient, projectId: string, targetIds: string[], credentialId?: string) {
	const unique = [...new Set(targetIds)];
	const rows = (
		await db.query(
			`SELECT t.id,t.kind,t.runner_key,g.project_id,b.credential_id FROM payloadbay.target t JOIN payloadbay.target_group g ON g.id=t.group_id
 LEFT JOIN payloadbay.runner_credential_target b ON b.target_id=t.id WHERE t.id=ANY($1::uuid[]) ORDER BY t.id FOR UPDATE OF t`,
			[unique],
		)
	).rows as {
		id: string;
		kind: string;
		runner_key: string | null;
		project_id: string;
		credential_id: string | null;
	}[];
	// A target in another project is reported exactly like a missing one, so a binding request reveals nothing outside the project.
	if (rows.length !== unique.length || rows.some((row) => row.project_id !== projectId)) throw new AppError("not_found", 404, "Target unavailable");
	if (rows.some((row) => row.kind !== "runner")) throw new AppError("invalid_target", 409, "Only a Runner target can have a Runner credential");
	if (rows.some((row) => row.credential_id && row.credential_id !== credentialId)) throw new AppError("runner_target_bound", 409, "A target already has a Runner credential; remove it there first");

	return rows;
}

/** A credential that serves more than one target needs a key on each, so the Runner can tell its deliveries apart. */
async function assertKeyed(db: PoolClient, credentialId: string) {
	const rows = (await db.query("SELECT t.runner_key FROM payloadbay.runner_credential_target b JOIN payloadbay.target t ON t.id=b.target_id WHERE b.credential_id=$1", [credentialId])).rows;
	if (rows.length > runnerBindingLimit) throw new AppError("invalid_input", 400, `A Runner credential can serve at most ${runnerBindingLimit} targets`);
	if (rows.length > 1 && rows.some((row) => !row.runner_key)) throw new AppError("runner_key_required", 409, "Give every target a Runner key before one credential serves several targets");
}

async function insertCredential(db: PoolClient, actor: Actor, projectId: string) {
	const token = "pabr_" + randomBytes(32).toString("hex");
	const record = (await db.query("INSERT INTO payloadbay.runner_credential(project_id,token_digest,created_by,parent_token) VALUES($1,$2,$3,$4) RETURNING id", [projectId, digest(token), actor.userId, actor.token ? JSON.stringify(actor.token) : null])).rows[0];

	return { id: record.id as string, token };
}

async function bind(db: PoolClient, credentialId: string, projectId: string, targetIds: string[]) {
	await db.query("INSERT INTO payloadbay.runner_credential_target(credential_id,target_id,project_id) SELECT $1,unnest($2::uuid[]),$3 ON CONFLICT DO NOTHING", [credentialId, [...new Set(targetIds)], projectId]);
}

async function revokeCredentialRow(db: PoolClient, credentialId: string) {
	await db.query("UPDATE payloadbay.runner_credential SET revoked_at=clock_timestamp() WHERE id=$1 AND revoked_at IS NULL", [credentialId]);
	await db.query("DELETE FROM payloadbay.runner_credential_target WHERE credential_id=$1", [credentialId]);
}

async function audit(db: PoolClient, actor: Actor, projectId: string, operation: string, resourceId: string) {
	await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,$3,$4)", [actor.userId, projectId, operation, resourceId]);
}

/** A project credential as clients see it. The token itself is only ever returned once, on creation. */
async function credentialView(db: Pool | PoolClient, credentialId: string) {
	const row = (
		await db.query(
			`SELECT c.id,c.project_id,c.created_at,COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'runnerKey',t.runner_key) ORDER BY t.runner_key NULLS FIRST,t.name) FILTER (WHERE t.id IS NOT NULL),'[]') AS targets
 FROM payloadbay.runner_credential c LEFT JOIN payloadbay.runner_credential_target b ON b.credential_id=c.id LEFT JOIN payloadbay.target t ON t.id=b.target_id
 WHERE c.id=$1 GROUP BY c.id`,
			[credentialId],
		)
	).rows[0];

	return {
		id: row.id as string,
		projectId: row.project_id as string,
		createdAt: (row.created_at as Date).toISOString(),
		targets: row.targets as { id: string; name: string; runnerKey: string | null }[],
	};
}

/**
 * Issue one credential for a set of Runner targets of one project. Every target must be free: a target has at most
 * one active credential. The token is returned once.
 */
export async function createProjectRunnerCredential(pool: Pool, actor: Actor, projectId: string, targetIds: string[]) {
	if (targetIds.length < 1 || new Set(targetIds).size > runnerBindingLimit) throw new AppError("invalid_input", 400, `Choose from 1 to ${runnerBindingLimit} Runner targets`);

	return transaction(pool, async (db) => {
		await projectPermission(db, actor, projectId);
		await bindableTargets(db, projectId, targetIds);
		const credential = await insertCredential(db, actor, projectId);
		await bind(db, credential.id, projectId, targetIds);
		await assertKeyed(db, credential.id);
		await audit(db, actor, projectId, "runner.credential.created", credential.id);

		return { ...(await credentialView(db, credential.id)), token: credential.token };
	});
}

/** The project's active Runner credentials and the targets each one serves. */
export async function listProjectRunnerCredentials(pool: Pool, actor: Actor, projectId: string) {
	await projectPermission(pool, actor, projectId);
	const ids = (await pool.query("SELECT id FROM payloadbay.runner_credential WHERE project_id=$1 AND revoked_at IS NULL ORDER BY created_at,id", [projectId])).rows;

	return { credentials: await Promise.all(ids.map((row) => credentialView(pool, row.id))) };
}

/** Bind more targets to an active credential. The token stays the same; the Runner only needs the new keys. */
export async function addRunnerCredentialTargets(pool: Pool, actor: Actor, credentialId: string, targetIds: string[]) {
	if (targetIds.length < 1 || new Set(targetIds).size > runnerBindingLimit) throw new AppError("invalid_input", 400, `Choose from 1 to ${runnerBindingLimit} Runner targets`);

	return transaction(pool, async (db) => {
		const credential = await lockCredential(db, actor, credentialId);
		await bindableTargets(db, credential.project_id, targetIds, credential.id);
		await bind(db, credential.id, credential.project_id, targetIds);
		await assertKeyed(db, credential.id);
		await audit(db, actor, credential.project_id, "runner.credential.updated", credential.id);

		return credentialView(db, credential.id);
	});
}

/** Unbind one target. The last target cannot be removed: revoke the credential instead. */
export async function removeRunnerCredentialTarget(pool: Pool, actor: Actor, credentialId: string, targetId: string) {
	return transaction(pool, async (db) => {
		const credential = await lockCredential(db, actor, credentialId);
		const bound = (await db.query("SELECT target_id FROM payloadbay.runner_credential_target WHERE credential_id=$1", [credential.id])).rows.map((row) => row.target_id as string);
		if (!bound.includes(targetId)) throw new AppError("not_found", 404, "Target unavailable");
		if (bound.length === 1) throw new AppError("runner_credential_last_target", 409, "A Runner credential needs at least one target; revoke it instead");
		await db.query("DELETE FROM payloadbay.runner_credential_target WHERE credential_id=$1 AND target_id=$2", [credential.id, targetId]);
		await audit(db, actor, credential.project_id, "runner.credential.updated", credential.id);

		return credentialView(db, credential.id);
	});
}

/** Revoke a project credential: every key it served stops at the next claim. */
export async function revokeProjectRunnerCredential(pool: Pool, actor: Actor, credentialId: string) {
	return transaction(pool, async (db) => {
		const credential = await lockCredential(db, actor, credentialId);
		await revokeCredentialRow(db, credential.id);
		await audit(db, actor, credential.project_id, "runner.credential.revoked", credential.id);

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

/**
 * Issue a credential for one Runner target (the single-target setup). It takes the target out of any earlier
 * credential first and is returned once.
 */
export async function createTargetRunnerCredential(pool: Pool, actor: Actor, targetId: string) {
	return transaction(pool, async (db) => {
		const target = await targetPermission(db, actor, targetId);
		if (target.kind !== "runner") throw new AppError("invalid_target", 409, "Only a Runner target can have a Runner credential");
		await db.query("SELECT id FROM payloadbay.target WHERE id=$1 FOR UPDATE", [targetId]);
		await releaseTarget(db, targetId);
		const credential = await insertCredential(db, actor, target.project_id);
		await bind(db, credential.id, target.project_id, [targetId]);
		await audit(db, actor, target.project_id, "runner.credential.created", targetId);

		return credential;
	});
}

/** Stop Runner delivery to one target. A credential shared with other targets keeps serving them. */
export async function revokeTargetRunnerCredential(pool: Pool, actor: Actor, targetId: string) {
	return transaction(pool, async (db) => {
		const target = await targetPermission(db, actor, targetId);
		await db.query("SELECT id FROM payloadbay.target WHERE id=$1 FOR UPDATE", [targetId]);
		await releaseTarget(db, targetId);
		await audit(db, actor, target.project_id, "runner.credential.revoked", targetId);

		return { revoked: true };
	});
}

/** What an authenticated Runner may reach: one destination, or the targets its credential is bound to. */
type RunnerAccess = { destinationId: string; credentialId?: undefined } | { credentialId: string; targets: { id: string; key: string | null }[]; destinationId?: undefined };

async function authenticate(db: PoolClient, token: string): Promise<RunnerAccess> {
	if (!/^pabr_[a-f0-9]{64}$/.test(token)) throw new AppError("unauthenticated", 401, "Runner authentication required");
	const row = (await db.query("SELECT id,destination_id,project_id,created_by,parent_token FROM payloadbay.runner_credential WHERE token_digest=$1 AND revoked_at IS NULL FOR SHARE", [digest(token)])).rows[0];
	if (!row) throw new AppError("unauthenticated", 401, "Runner authentication required");
	// The credential acts with its creator's access as it is now: a creator who lost access takes the credential with them.
	const actor = { userId: row.created_by, ...(row.parent_token ? { token: row.parent_token } : {}) };
	if (row.destination_id) {
		await destinationPermission(db, actor, row.destination_id);

		return { destinationId: row.destination_id };
	}

	await projectPermission(db, actor, row.project_id);
	const targets = (await db.query("SELECT t.id,t.runner_key AS key FROM payloadbay.runner_credential_target b JOIN payloadbay.target t ON t.id=b.target_id JOIN payloadbay.target_group g ON g.id=t.group_id WHERE b.credential_id=$1 AND g.project_id=$2 ORDER BY t.id", [row.id, row.project_id])).rows as { id: string; key: string | null }[];

	return { credentialId: row.id, targets };
}

/**
 * The targets one claim serves. Without keys (a single-target Runner) the credential must serve exactly one target;
 * with keys, every key must be one the credential is bound to.
 */
function claimedTargets(access: Extract<RunnerAccess, { credentialId: string }>, keys: string[] | undefined) {
	if (!access.targets.length) throw new AppError("runner_no_targets", 403, "This Runner credential serves no targets");
	if (!keys) {
		if (access.targets.length !== 1) throw new AppError("runner_targets_required", 400, "This Runner credential serves several targets; name the target keys in the claim");

		return access.targets;
	}

	const unbound = keys.filter((key) => !access.targets.some((target) => target.key === key));
	if (unbound.length) throw new AppError("runner_target_not_bound", 403, "This Runner credential is not bound to target key " + unbound.join(", "));

	return access.targets.filter((target) => target.key !== null && keys.includes(target.key));
}

/** Polling is the connection: every authenticated claim or acknowledgement refreshes presence of the targets it covers. */
async function recordPresence(db: PoolClient, targetIds: string[]) {
	if (targetIds.length) await db.query("UPDATE payloadbay.target SET runner_seen_at=clock_timestamp() WHERE id=ANY($1::uuid[])", [targetIds]);
}

/**
 * Claim the next delivery for this Runner. `targets` names the keys this Runner serves (each with its own local
 * route); presence is refreshed only for those targets, so a key the Runner leaves out turns unhealthy. The envelope
 * names the key it is for, never a URL.
 */
export async function claimRunnerDelivery(pool: Pool, token: string, encryptionKey: string, options: { targets?: string[] } = {}) {
	return transaction(pool, async (db) => {
		const access = await authenticate(db, token);
		let condition: string;
		let parameter: string | string[];
		let keys = new Map<string, string | null>();
		if (!("targets" in access)) {
			if (options.targets) throw new AppError("invalid_input", 400, "A destination Runner credential has no target keys");
			condition = "q.destination_id=$1";
			parameter = access.destinationId;
		} else {
			const targets = claimedTargets(access, options.targets);
			await recordPresence(
				db,
				targets.map((target) => target.id),
			);
			keys = new Map(targets.map((target) => [target.id, target.key]));
			condition = "q.target_id=ANY($1::uuid[])";
			parameter = targets.map((target) => target.id);
		}

		const row = (
			await db.query(
				`SELECT q.id,q.target_id,q.payload,LEAST(q.expires_at,x.lease_expiry) AS expires_at FROM payloadbay.runner_delivery q
 JOIN payloadbay.delivery_attempt a ON a.id=q.id JOIN payloadbay.execution x ON x.id=a.execution_id
 WHERE ${condition} AND q.lease_digest IS NULL AND q.payload IS NOT NULL AND q.expires_at>clock_timestamp()+interval '1 second'
 AND a.ended_at IS NULL AND x.state='running' AND x.dispatch_generation=a.generation AND x.lease_expiry>clock_timestamp()+interval '1 second'
 ORDER BY q.expires_at,q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED`,
				[parameter],
			)
		).rows[0];
		if (!row) return null;
		const leaseToken = randomBytes(32).toString("hex");
		await db.query("UPDATE payloadbay.runner_delivery SET lease_digest=$2 WHERE id=$1", [row.id, digest(leaseToken)]);
		const payload = decryptPrivate<{
			method: string;
			headers: Record<string, string>;
			bodyBase64: string;
			idempotencyKey: string;
		}>(row.payload, encryptionKey);
		const key = row.target_id ? keys.get(row.target_id) : null;

		return {
			...payload,
			id: row.id as string,
			...(key ? { target: key } : {}),
			leaseToken,
			leaseExpiresAt: new Date(row.expires_at).toISOString(),
		};
	});
}

export type RunnerResult = { status: number; bodyBase64: string; contentType: string } | { networkError: "local_delivery_failed" };

export async function completeRunnerDelivery(pool: Pool, token: string, id: string, leaseToken: string, result: RunnerResult) {
	if (!runnerCompletion.safeParse({ leaseToken, result }).success) throw new AppError("invalid_input", 400, "Check the delivery result");

	return transaction(pool, async (db) => {
		const access = await authenticate(db, token);
		// A credential acknowledges only deliveries of targets it is bound to now; anything else looks like an expired lease.
		const condition = "targets" in access ? "q.target_id=ANY($2::uuid[])" : "q.destination_id=$2";
		const parameter = "targets" in access ? access.targets.map((target) => target.id) : access.destinationId;
		const row = (
			await db.query(
				`SELECT q.*,q.result=$3::jsonb AS same_result,q.expires_at>clock_timestamp() AND x.lease_expiry>clock_timestamp() AND x.state='running' AND x.dispatch_generation=a.generation AS live
 FROM payloadbay.runner_delivery q JOIN payloadbay.delivery_attempt a ON a.id=q.id JOIN payloadbay.execution x ON x.id=a.execution_id
 WHERE q.id=$1 AND ${condition} FOR UPDATE OF q`,
				[id, parameter, JSON.stringify(result)],
			)
		).rows[0];
		if (!row || !row.live || !row.payload || row.lease_digest !== digest(leaseToken)) throw new AppError("stale_delivery", 409, "Delivery lease is no longer active");
		if (row.target_id) await recordPresence(db, [row.target_id]);
		if (row.result) {
			if (!row.same_result) throw new AppError("delivery_result_changed", 409, "Delivery result was already reported");
		} else await db.query("UPDATE payloadbay.runner_delivery SET result=$2 WHERE id=$1", [id, JSON.stringify(result)]);

		return { recorded: true };
	});
}

/**
 * Queue one request for a Runner and wait for it to report. The Runner is addressed by scope: a destination of the
 * managed broker, or a Runner target of a forwarding group. `idempotencyKey` lets a caller keep one stable key
 * across attempts; managed sends derive it from the logical operation.
 */
export async function sendThroughRunner(
	pool: Pool,
	authority: Authority,
	input: {
		attemptId: string;
		scope: RunnerScope;
		operationId: string;
		method: string;
		headers: Record<string, string>;
		body: Buffer;
		idempotencyKey?: string;
	},
	options: { encryptionKey?: string; timeoutMs?: number; signal?: AbortSignal },
) {
	if (!options.encryptionKey) throw new AppError("runner_unavailable", 503, "Runner transport is unavailable");
	if (Object.entries(input.headers).reduce((size, [name, value]) => size + Buffer.byteLength(name) + Buffer.byteLength(value), 0) > 16384) throw new AppError("headers_too_large", 413, "Runner request headers exceed 16 KiB");
	const payload = encryptPrivate(
		{
			method: input.method,
			headers: input.headers,
			bodyBase64: input.body.toString("base64"),
			idempotencyKey: input.idempotencyKey ?? digest(authority.executionId + ":" + input.operationId),
		},
		options.encryptionKey,
	);
	const timeout = Math.min(options.timeoutMs ?? 10000, 60000);
	await transaction(pool, async (db) => {
		await assertAuthority(db, authority, true);
		await db.query("INSERT INTO payloadbay.runner_delivery(id,destination_id,target_id,payload,expires_at) VALUES($1,$2,$3,$4,clock_timestamp()+$5*interval '1 millisecond')", [input.attemptId, input.scope.destinationId ?? null, input.scope.targetId ?? null, payload, timeout]);
	});
	const deadline = performance.now() + timeout;
	let claimed = false;
	try {
		while (performance.now() < deadline && !options.signal?.aborted) {
			const row = (await pool.query("SELECT result,lease_digest IS NOT NULL AS claimed FROM payloadbay.runner_delivery WHERE id=$1", [input.attemptId])).rows[0];
			if (row?.result) return row.result as RunnerResult;
			claimed = Boolean(row?.claimed);
			await new Promise((resolve) => setTimeout(resolve, 100));
		}

		// A lease that was taken and never acknowledged means the Runner dropped mid-delivery; an untaken one means none was polling.
		throw new AppError(claimed ? "runner_lease_expired" : "runner_unclaimed", 503, "Runner did not report delivery before the deadline");
	} finally {
		await pool.query("UPDATE payloadbay.runner_delivery SET payload=NULL,result=NULL,expires_at=clock_timestamp() WHERE id=$1", [input.attemptId]);
	}
}
