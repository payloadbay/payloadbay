import { parseEnv } from "node:util";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db.ts";
import { encryptPrivate, decryptPrivate } from "./private-crypto.ts";
import { requirePermission, dataAncestry, actorPermissions } from "./membership.ts";
import type { Actor, ScopeRef } from "./authorization.ts";
import { recordedName } from "../../contracts/src/account.ts";
import { AppError } from "../../contracts/src/errors.ts";

type SecretInput = {
	scope: ScopeRef;
	name: string;
	value: string;
	note?: string;
};

export function validateSecret(input: SecretInput) {
	if (!input.name.trim() || input.name.length > 100 || /[\x00-\x1f]/.test(input.name) || !input.value || Buffer.byteLength(input.value) > 8192) throw new AppError("invalid_input", 400, "Provide a secret name and value within 8 KiB");
}

/** Stores the next version of a secret. With `expectedVersion`, only when that is still the newest one. */
export async function insertSecret(db: PoolClient, actor: Actor, input: SecretInput, key: string, expectedVersion?: number) {
	await requirePermission(db, actor, input.scope, "secrets.manage");
	await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["secret:" + input.scope.type + ":" + input.scope.id + ":" + input.name.trim()]);
	const next = (await db.query("SELECT COALESCE(max(version),0)+1 AS version FROM payloadbay.secret_version WHERE scope_type=$1 AND scope_id=$2 AND name=$3", [input.scope.type, input.scope.id, input.name.trim()])).rows[0].version;
	if (expectedVersion !== undefined && next !== expectedVersion + 1) throw new AppError("version_conflict", 409, "This secret was rotated in the meantime; reload before rotating it again");
	const created = (await db.query("INSERT INTO payloadbay.secret_version(scope_type,scope_id,name,version,encrypted_value,key_id,created_at,created_by,note) VALUES($1,$2,$3,$4,$5,'v1',clock_timestamp(),$6,$7) RETURNING id,name,version,key_id,revoked_at,created_at,note", [input.scope.type, input.scope.id, input.name.trim(), next, encryptPrivate({ value: input.value }, key), actor.userId, input.note?.trim() || null])).rows[0];
	await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,$2,$3,'secret.version_created',$4,$5)", [actor.userId, input.scope.type, input.scope.id, created.id, JSON.stringify({ name: created.name, version: created.version })]);

	return created;
}

export async function createSecret(pool: Pool, actor: Actor, input: SecretInput, key: string) {
	validateSecret(input);

	return transaction(pool, (db) => insertSecret(db, actor, input, key));
}

/** Parse only; imported text never changes the server's process environment. */
export async function importSecrets(pool: Pool, actor: Actor, input: { scope: ScopeRef; source: string }, key: string) {
	await requirePermission(pool, actor, input.scope, "secrets.manage");
	if (Buffer.byteLength(input.source) > 262144) throw new AppError("invalid_input", 400, "Import at most 256 KiB of environment text");
	let values: ReturnType<typeof parseEnv>;
	try {
		values = parseEnv(input.source);
	} catch {
		throw new AppError("invalid_input", 400, "Provide valid environment text");
	}

	const entries = Object.entries(values)
		.map(([name, value]) => {
			if (typeof value !== "string") throw new AppError("invalid_input", 400, "Provide text values for secret keys");

			return [name, value] as const;
		})
		.sort(([left], [right]) => left.localeCompare(right));
	if (!entries.length) throw new AppError("invalid_input", 400, "Provide at least one secret key");
	for (const [name, value] of entries) {
		if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) throw new AppError("invalid_input", 400, "Use valid script identifiers for secret keys");
		validateSecret({ scope: input.scope, name, value });
	}

	return transaction(pool, async (db) => {
		const created = [];
		for (const [name, value] of entries) created.push(await insertSecret(db, actor, { scope: input.scope, name, value }, key));

		return created;
	});
}

export async function secretForUse(db: Pool | PoolClient, actor: Actor, id: string) {
	const row = (await db.query("SELECT * FROM payloadbay.secret_version WHERE id=$1", [id])).rows[0];
	if (!row) throw new AppError("secret_unavailable", 409, "Secret version unavailable");
	await requirePermission(db, actor, { type: row.scope_type, id: row.scope_id }, "secrets.use");
	if (row.revoked_at) throw new AppError("secret_revoked", 409, "Secret version has been revoked");

	return row;
}

export async function resolveSecret(pool: Pool, actor: Actor, id: string, key: string) {
	const row = await secretForUse(pool, actor, id);

	return decryptPrivate<{ value: string }>(row.encrypted_value, key).value;
}

export async function revokeSecret(pool: Pool, actor: Actor, id: string) {
	return transaction(pool, async (db) => {
		const row = (await db.query("SELECT id,scope_type,scope_id FROM payloadbay.secret_version WHERE id=$1 FOR UPDATE", [id])).rows[0];
		if (!row) throw new AppError("not_found", 404, "Secret version unavailable");
		await requirePermission(db, actor, { type: row.scope_type, id: row.scope_id }, "secrets.manage");
		await db.query("UPDATE payloadbay.secret_version SET revoked_at=clock_timestamp() WHERE id=$1 AND revoked_at IS NULL", [id]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,$2,$3,'secret.revoked',$4)", [actor.userId, row.scope_type, row.scope_id, id]);
	});
}

export async function resolvePinnedSecrets(db: Pool | PoolClient, projectId: string, bindings: Record<string, string>, key: string) {
	const ancestry = await dataAncestry(db, { type: "project", id: projectId });
	const values: Record<string, string> = Object.create(null);
	let bytes = 0;
	for (const [name, id] of Object.entries(bindings)) {
		const row = (await db.query("SELECT * FROM payloadbay.secret_version WHERE id=$1", [id])).rows[0];
		if (!row || !ancestry.some((s) => s.type === row.scope_type && s.id === row.scope_id)) throw new AppError("secret_unavailable", 409, "Pinned secret unavailable");
		if (row.revoked_at) throw new AppError("secret_revoked", 409, "Pinned secret has been revoked");
		values[name] = decryptPrivate<{ value: string }>(row.encrypted_value, key).value;
		bytes += Buffer.byteLength(values[name]);
		if (bytes > 65536) throw new AppError("secret_limit", 413, "Secret bindings exceed 64 KiB");
	}

	return values;
}

export async function listSecrets(pool: Pool, actor: Actor, scope: ScopeRef) {
	const held = await actorPermissions(pool, actor, scope);
	if (!held.has("secrets.manage") && !held.has("secrets.use")) throw new AppError("forbidden", 403, "You do not have access to these secrets");
	const ancestors = await dataAncestry(pool, scope);
	const allowed: ScopeRef[] = [];
	const managed = new Set<string>();
	const first = actor.token && !actor.token.personal ? ancestors.findIndex((s) => s.type === actor.token!.scope.type && s.id === actor.token!.scope.id) : 0;
	for (const ancestor of ancestors.slice(first)) {
		const rights = await actorPermissions(pool, actor, ancestor);
		if (rights.has("secrets.manage") || rights.has("secrets.use")) allowed.push(ancestor);
		if (rights.has("secrets.manage")) managed.add(ancestor.type + ":" + ancestor.id);
	}

	const parameters: string[] = [];
	const clauses = allowed.map((ancestor) => {
		parameters.push(ancestor.type, ancestor.id);

		return `(scope_type=$${parameters.length - 1} AND scope_id=$${parameters.length}::uuid)`;
	});

	const rows = (await pool.query("SELECT id,scope_type,scope_id,name,version,key_id,revoked_at,created_at,created_by,note FROM payloadbay.secret_version WHERE " + clauses.join(" OR ") + " ORDER BY name,version DESC,id LIMIT 200", parameters)).rows;
	const usage = await secretUsage(pool, actor, scope);
	const overlaps = new Map((await pool.query("SELECT old_version_id,max(old_valid_until) AS until,max(last_used_at) AS last_used_at FROM payloadbay.secret_rotation WHERE old_version_id=ANY($1::uuid[]) AND old_valid_until>clock_timestamp() GROUP BY old_version_id", [rows.map((row) => row.id)])).rows.map((row) => [row.old_version_id as string, { until: row.until as Date, last_used_at: row.last_used_at as Date | null }]));

	// Versions from before the author was recorded still have their audit entry.
	const undated = rows.filter((row) => !row.created_at).map((row) => row.id as string);
	if (undated.length) {
		const recorded = new Map((await pool.query("SELECT resource_id,actor,created_at FROM payloadbay.audit WHERE operation='secret.version_created' AND resource_id=ANY($1::text[])", [undated])).rows.map((row) => [row.resource_id as string, row]));
		for (const row of rows) {
			const entry = row.created_at ? undefined : recorded.get(row.id);
			if (entry) {
				row.created_at = entry.created_at;
				row.created_by = entry.actor;
			}
		}
	}

	const authors = new Map((await pool.query('SELECT id,name FROM auth."user" WHERE id=ANY($1::text[])', [[...new Set(rows.map((row) => row.created_by).filter(Boolean))]])).rows.map((row) => [row.id as string, row.name as string]));

	return rows.map((row) => {
		const canManage = managed.has(row.scope_type + ":" + row.scope_id);

		return {
			...row,
			created_by_name: recordedName(row.created_by, authors.get(row.created_by)),
			can_manage: canManage,
			overlap: canManage && !row.revoked_at ? (overlaps.get(row.id) ?? null) : null,
			used_by: usage.get(row.id) ?? [],
		};
	});
}

/** A route that reads a secret version: in its unpublished draft, in its current publication, or both. */
export type SecretUse = {
	endpoint_id: string;
	endpoint_name: string;
	project_id: string;
	draft: boolean;
	current: boolean;
	/** Set while the route runs a newer version and, after a rotation, still accepts this one. */
	accepts_until: Date | null;
};

/**
 * Which routes read each secret version, so revoking or rotating never happens blind. Only routes in projects below
 * `scope` that the actor may see are counted; names of other routes never leak.
 */
async function secretUsage(pool: Pool, actor: Actor, scope: ScopeRef) {
	const candidates: string[] =
		scope.type === "project"
			? [scope.id]
			: scope.type === "workspace"
				? (await pool.query("SELECT id FROM payloadbay.project WHERE workspace_id=$1 AND archived_at IS NULL ORDER BY id LIMIT 200", [scope.id])).rows.map((row) => row.id)
				: scope.type === "organization"
					? (await pool.query("SELECT p.id FROM payloadbay.project p JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE w.organization_id=$1 AND p.archived_at IS NULL AND w.archived_at IS NULL ORDER BY p.id LIMIT 200", [scope.id])).rows.map((row) => row.id)
					: [];
	const visible: string[] = [];
	for (const projectId of candidates) if ((await actorPermissions(pool, actor, { type: "project", id: projectId })).has("metadata.read")) visible.push(projectId);
	const usage = new Map<string, SecretUse[]>();
	if (!visible.length) return usage;

	const endpoints = (
		await pool.query(
			"SELECT e.id,e.name,e.project_id,p.shared_versions,(SELECT jsonb_agg(b->'secretBindings') FROM jsonb_array_elements(p.effective_bindings) AS b) AS middleware,(SELECT jsonb_object_agg(r.old_version_id,r.until) FROM (SELECT old_version_id,max(old_valid_until) AS until FROM payloadbay.secret_rotation JOIN payloadbay.secret_version v ON v.id=old_version_id AND v.revoked_at IS NULL WHERE endpoint_id=e.id AND old_valid_until>clock_timestamp() GROUP BY old_version_id) r) AS overlaps,(SELECT jsonb_agg(d.secret_bindings) FROM payloadbay.draft d WHERE d.endpoint_id=e.id) AS drafts FROM payloadbay.endpoint e LEFT JOIN payloadbay.publication p ON p.id=e.active_publication_id WHERE e.project_id=ANY($1::uuid[]) ORDER BY e.name,e.id",
			[visible],
		)
	).rows as {
		id: string;
		name: string;
		project_id: string;
		shared_versions: Record<string, { secrets?: Record<string, string> }> | null;
		middleware: (Record<string, string> | null)[] | null;
		overlaps: Record<string, string> | null;
		drafts: Record<string, string>[] | null;
	}[];

	for (const endpoint of endpoints) {
		const inDraft = new Set((endpoint.drafts ?? []).flatMap((bindings) => Object.values(bindings ?? {})));
		const inCurrent = new Set(Object.values(endpoint.shared_versions ?? {}).flatMap((stage) => Object.values(stage?.secrets ?? {})));
		for (const id of (endpoint.middleware ?? []).flatMap((bindings) => Object.values(bindings ?? {}))) inCurrent.add(id);
		for (const id of new Set([...inDraft, ...inCurrent, ...Object.keys(endpoint.overlaps ?? {})])) {
			const until = endpoint.overlaps?.[id];
			const list = usage.get(id) ?? [];
			list.push({
				endpoint_id: endpoint.id,
				endpoint_name: endpoint.name,
				project_id: endpoint.project_id,
				draft: inDraft.has(id),
				current: inCurrent.has(id),
				accepts_until: until ? new Date(until) : null,
			});
			usage.set(id, list);
		}
	}

	return usage;
}
