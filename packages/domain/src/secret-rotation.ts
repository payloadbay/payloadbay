import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db.ts";
import { actorPermissions, dataAncestry, requirePermission } from "./membership.ts";
import type { Actor, ScopeRef } from "./authorization.ts";
import { insertSecret, secretForUse, validateSecret } from "./secrets.ts";
import { AppError } from "../../contracts/src/errors.ts";

/** Script name to secret version id, as a draft or a published stage pins it. */
type Pins = Record<string, string>;

type StageVersions = Record<string, { secrets?: Pins } & Record<string, unknown>>;

type PinnedBinding = {
	stage: string;
	scopeType?: string;
	secretBindings?: Pins;
	manifest?: { secrets?: Pins } & Record<string, unknown>;
} & Record<string, unknown>;

type PublicationRow = {
	id: string;
	endpoint_id: string;
	ingress_revision_id: string;
	processing_revision_id: string;
	shared_versions: StageVersions;
	effective_bindings: PinnedBinding[];
	flow_definition: unknown;
};

type SecretRow = {
	id: string;
	scope_type: ScopeRef["type"];
	scope_id: string;
	name: string;
	version: number;
	revoked_at: Date | null;
};

/** At most this many old values are tried for one refused request, newest rotation first. */
const maxPreviousValues = 4;

/** Applies `swap` to every pin of a published version: both script stages and the middleware frozen with them. */
function swapPublication(publication: Pick<PublicationRow, "shared_versions" | "effective_bindings">, swap: (pins: Pins, stage: string) => Pins) {
	return {
		shared: Object.fromEntries(Object.entries(publication.shared_versions ?? {}).map(([stage, value]) => [stage, value?.secrets ? { ...value, secrets: swap(value.secrets, stage) } : value])) as StageVersions,
		effective: (publication.effective_bindings ?? []).map((binding) => {
			const secrets = swap(binding.secretBindings ?? {}, binding.stage);

			return { ...binding, secretBindings: secrets, ...(binding.manifest?.secrets ? { manifest: { ...binding.manifest, secrets } } : {}) };
		}),
	};
}

export function swapPins(pins: Pins, replacements: ReadonlyMap<string, string>): Pins {
	return Object.fromEntries(Object.entries(pins).map(([name, id]) => [name, replacements.get(id) ?? id]));
}

/**
 * A new version with the same frozen scripts, flow, middleware and helpers as `source`; only its secret pins differ. Its time is
 * taken now, with the route already locked, so versions and rotations sort by when they took effect.
 */
async function insertRepinned(db: PoolClient, actor: Actor, source: PublicationRow, next: ReturnType<typeof swapPublication>, note: string) {
	const digest = createHash("sha256")
		.update(JSON.stringify({ revisions: { ingress: source.ingress_revision_id, processing: source.processing_revision_id }, sharedVersions: next.shared, middleware: next.effective }))
		.digest("hex");

	return (
		await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,shared_versions,dependency_digest,created_by,effective_bindings,note,flow_definition,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,clock_timestamp()) RETURNING id", [
			source.endpoint_id,
			source.ingress_revision_id,
			source.processing_revision_id,
			JSON.stringify(next.shared),
			digest,
			actor.userId,
			JSON.stringify(next.effective),
			note,
			source.flow_definition ? JSON.stringify(source.flow_definition) : null,
		])
	).rows[0].id as string;
}

/** A retired version id, its version number (`from`) and the version that replaced it. */
type RetiredVersions = Map<
	string,
	{
		id: string;
		name: string;
		version: number;
		from: number;
	}
>;

/**
 * The pins of one script that a rotation would have moved. As in a rotation, a script that reads the newer version and an
 * older one under another name keeps the older one.
 */
function retiredPins(pins: Pins, retired: RetiredVersions) {
	const ids = new Set(Object.values(pins));
	const newest = new Map<string, string>();
	for (const id of ids) {
		const next = retired.get(id);
		if (!next || ids.has(next.id)) continue;
		const other = newest.get(next.id);
		if (!other || retired.get(other)!.from < next.from) newest.set(next.id, id);
	}

	return new Map([...newest].map(([next, old]) => [old, next]));
}

/**
 * Where each retired version of this route's secrets leads today. With `since`, only rotations made after that
 * publication count: a version published later that pins an older value on purpose keeps it.
 */
async function retiredVersions(db: Pool | PoolClient, endpointId: string, since?: string) {
	const rows = (await db.query("SELECT r.old_version_id,o.version AS old_version,r.new_version_id,v.name,v.version,v.revoked_at FROM payloadbay.secret_rotation r JOIN payloadbay.secret_version v ON v.id=r.new_version_id JOIN payloadbay.secret_version o ON o.id=r.old_version_id WHERE r.endpoint_id=$1 AND ($2::uuid IS NULL OR r.created_at>(SELECT created_at FROM payloadbay.publication WHERE id=$2::uuid)) ORDER BY r.created_at,v.version", [endpointId, since ?? null])).rows as {
		old_version_id: string;
		old_version: number;
		new_version_id: string;
		name: string;
		version: number;
		revoked_at: Date | null;
	}[];
	const step = new Map(rows.map((row) => [row.old_version_id, row]));
	const result: RetiredVersions = new Map();
	for (const start of step.keys()) {
		// Every step leads to a higher version, so the walk always ends.
		let target = step.get(start)!;
		while (step.has(target.new_version_id)) target = step.get(target.new_version_id)!;
		if (!target.revoked_at)
			result.set(start, {
				id: target.new_version_id,
				name: target.name,
				version: target.version,
				from: step.get(start)!.old_version,
			});
	}

	return result;
}

/** The middleware snapshot of a new publication, without secret versions this route rotated away from. */
export async function withoutRetiredSecrets<T extends { stage: string; secretBindings?: Pins }>(db: PoolClient, endpointId: string, bindings: T[]): Promise<T[]> {
	if (!bindings.some((binding) => Object.keys(binding.secretBindings ?? {}).length)) return bindings;
	const retired = await retiredVersions(db, endpointId);

	return swapPublication({ shared_versions: {}, effective_bindings: bindings as unknown as PinnedBinding[] }, (pins) => swapPins(pins, retiredPins(pins, retired))).effective as unknown as T[];
}

/** Secrets that were rotated on this route after `publicationId` was published; making it current uses their newer version. */
export async function replacedSecrets(db: Pool | PoolClient, publication: { id: string; endpoint_id: string } & Pick<PublicationRow, "shared_versions" | "effective_bindings">) {
	const retired = await retiredVersions(db, publication.endpoint_id, publication.id);
	const used = new Map<string, { id: string; name: string; version: number }>();
	const next = swapPublication(publication, (pins) => {
		const swaps = retiredPins(pins, retired);
		for (const [old, id] of swaps) used.set(old, { id, name: retired.get(old)!.name, version: retired.get(old)!.version });

		return swapPins(pins, swaps);
	});

	return { used, next };
}

/**
 * The publication to activate when an older one is made current. Its scripts come back as they were, but a secret value
 * that was rotated away since then does not: a copy with the newer versions goes live instead.
 */
export async function activatable(db: PoolClient, actor: Actor, recorded: PublicationRow, label: string) {
	const { used, next } = await replacedSecrets(db, recorded);
	if (!used.size) return { id: recorded.id, secrets: [] };
	const secrets = [...new Map([...used.values()].map((secret) => [secret.id, { name: secret.name, version: secret.version }])).values()];
	const id = await insertRepinned(db, actor, recorded, next, `${label} with ${secrets.map((secret) => `${secret.name} v${secret.version}`).join(", ")}`.slice(0, 500));

	return { id, secrets };
}

async function secretRow(db: Pool | PoolClient, id: string): Promise<SecretRow> {
	const row = (await db.query("SELECT id,scope_type,scope_id,name,version,revoked_at FROM payloadbay.secret_version WHERE id=$1", [id])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Secret version unavailable");

	return row;
}

/** Every version of the same secret, id to version number. */
async function versionsOf(db: Pool | PoolClient, secret: SecretRow) {
	return new Map((await db.query("SELECT id,version FROM payloadbay.secret_version WHERE scope_type=$1 AND scope_id=$2 AND name=$3", [secret.scope_type, secret.scope_id, secret.name])).rows.map((row) => [row.id as string, row.version as number]));
}

/** The newest version below `limit` that one script pins. A script that also binds an older version under another name keeps that one. */
function newestPin(pins: Pins, versions: ReadonlyMap<string, number>, limit: number) {
	return Object.values(pins)
		.filter((id) => (versions.get(id) ?? limit) < limit)
		.sort((left, right) => versions.get(right)! - versions.get(left)!)[0] as string | undefined;
}

export type SecretRoute = {
	endpoint_id: string;
	endpoint_name: string;
	project_id: string;
	project_name: string;
	/** The newest version of the secret the route reads: its current version's, or the draft's when only the draft uses it. */
	version: number;
	current: boolean;
	draft: boolean;
	can_switch: boolean;
};

/**
 * The routes that read any version of a secret, for choosing which ones a rotation moves. Routes the actor can't see are
 * only counted, so a rotation is never blind and no name leaks.
 */
export async function listSecretRoutes(pool: Pool, actor: Actor, secretId: string): Promise<{ routes: SecretRoute[]; hidden: number }> {
	const secret = await secretRow(pool, secretId);
	const scope: ScopeRef = { type: secret.scope_type, id: secret.scope_id };
	const held = await actorPermissions(pool, actor, scope);
	if (!held.has("secrets.manage") && !held.has("secrets.use")) throw new AppError("forbidden", 403, "You do not have access to this secret");
	const versions = await versionsOf(pool, secret);
	const rows = (
		await pool.query(
			`SELECT * FROM (SELECT e.id,e.name,e.project_id,p.name AS project_name,
 COALESCE((SELECT jsonb_agg(s.value->'secrets') FROM jsonb_each(a.shared_versions) s),'[]'::jsonb) || COALESCE((SELECT jsonb_agg(b->'secretBindings') FROM jsonb_array_elements(a.effective_bindings) b),'[]'::jsonb) AS current,
 COALESCE((SELECT jsonb_agg(d.secret_bindings) FROM payloadbay.draft d WHERE d.endpoint_id=e.id),'[]'::jsonb) AS draft
 FROM payloadbay.endpoint e JOIN payloadbay.project p ON p.id=e.project_id JOIN payloadbay.workspace w ON w.id=p.workspace_id LEFT JOIN payloadbay.publication a ON a.id=e.active_publication_id
 WHERE p.archived_at IS NULL AND w.archived_at IS NULL AND $1::uuid IN (p.id,w.id,w.organization_id)) routes
 WHERE routes.current::text ~ $2 OR routes.draft::text ~ $2 ORDER BY routes.name,routes.id`,
			[secret.scope_id, [...versions.keys()].join("|")],
		)
	).rows as {
		id: string;
		name: string;
		project_id: string;
		project_name: string;
		current: (Pins | null)[];
		draft: (Pins | null)[];
	}[];
	const permissions = new Map<string, Awaited<ReturnType<typeof actorPermissions>>>();
	const routes: SecretRoute[] = [];
	let hidden = 0;
	for (const row of rows) {
		if (!permissions.has(row.project_id)) permissions.set(row.project_id, await permissionsIn(pool, actor, row.project_id));
		const rights = permissions.get(row.project_id)!;
		if (!rights.has("metadata.read")) {
			hidden++;
			continue;
		}

		const newest = (list: (Pins | null)[]) => Math.max(0, ...list.flatMap((pins) => Object.values(pins ?? {})).map((id) => versions.get(id) ?? 0));

		const current = newest(row.current);
		const draft = newest(row.draft);
		routes.push({
			endpoint_id: row.id,
			endpoint_name: row.name,
			project_id: row.project_id,
			project_name: row.project_name,
			version: current || draft,
			current: current > 0,
			draft: draft > 0,
			can_switch: held.has("secrets.use") && rights.has(current ? "code.publish" : "code.edit"),
		});
	}

	return { routes, hidden };
}

/** An API key limited to some projects has no rights in the others, rather than failing the whole list. */
async function permissionsIn(db: Pool | PoolClient, actor: Actor, projectId: string) {
	try {
		return await actorPermissions(db, actor, { type: "project", id: projectId });
	} catch (cause) {
		if (cause instanceof AppError && cause.code === "forbidden") return new Set<never>() as unknown as Awaited<ReturnType<typeof actorPermissions>>;
		throw cause;
	}
}

export type SwitchedRoute = {
	endpoint_id: string;
	/** `switched`: live on the new version. `draft`: only its draft used the secret. `unchanged`: nothing older to replace. */
	status: "switched" | "draft" | "unchanged" | "failed";
	code?: string;
	message?: string;
};

/**
 * Moves one route to `secret` at once. What goes live is the current version with the new pin, never the draft's code;
 * the draft only gets the same pin, so its next publish doesn't bring the old value back.
 */
async function switchRoute(pool: Pool, actor: Actor, endpointId: string, secret: SecretRow, overlapSeconds: number): Promise<SwitchedRoute> {
	return transaction(pool, async (db) => {
		const endpoint = (await db.query("SELECT * FROM payloadbay.endpoint WHERE id=$1 FOR UPDATE", [endpointId])).rows[0];
		const rights = endpoint ? await permissionsIn(db, actor, endpoint.project_id) : null;
		if (!rights?.has("metadata.read")) throw new AppError("not_found", 404, "Route unavailable");
		await secretForUse(db, actor, secret.id);
		const ancestry = await dataAncestry(db, { type: "project", id: endpoint.project_id });
		if (!ancestry.some((scope) => scope.type === secret.scope_type && scope.id === secret.scope_id)) throw new AppError("invalid_secret_binding", 400, "Secret is outside this route scope");
		const versions = await versionsOf(db, secret);
		const replaced = new Map<string, { ingress: boolean }>();

		const repin = (pins: Pins, stage?: string) => {
			const old = newestPin(pins, versions, secret.version);
			if (!old) return pins;
			if (stage) replaced.set(old, { ingress: stage === "ingress" || Boolean(replaced.get(old)?.ingress) });

			return swapPins(pins, new Map([[old, secret.id]]));
		};

		const active = endpoint.active_publication_id ? ((await db.query("SELECT * FROM payloadbay.publication WHERE id=$1", [endpoint.active_publication_id])).rows[0] as PublicationRow) : null;
		const next = active ? swapPublication(active, repin) : null;
		const drafts = (await db.query("SELECT id,secret_bindings FROM payloadbay.draft WHERE endpoint_id=$1 ORDER BY stage FOR UPDATE", [endpointId])).rows as { id: string; secret_bindings: Pins }[];
		const changedDrafts = drafts.map((draft) => ({ id: draft.id, before: draft.secret_bindings, after: repin(draft.secret_bindings) })).filter((draft) => draft.before !== draft.after);
		const live = replaced.size > 0;
		if (!live && !changedDrafts.length) return { endpoint_id: endpointId, status: "unchanged" };
		await requirePermission(db, actor, { type: "project", id: endpoint.project_id }, live ? "code.publish" : "code.edit");
		for (const draft of changedDrafts) await db.query("UPDATE payloadbay.draft SET secret_bindings=$2,version=version+1 WHERE id=$1", [draft.id, JSON.stringify(draft.after)]);

		let publicationId: string | null = null;
		if (live && active && next) {
			publicationId = await insertRepinned(db, actor, active, next, `Rotated ${secret.name} to v${secret.version}`);
			await db.query("UPDATE payloadbay.endpoint SET active_publication_id=$1,config_version=config_version+1 WHERE id=$2", [publicationId, endpointId]);
			// A shorter choice now also shortens what an earlier rotation left open: after "stop at once" only the new value counts.
			await db.query("UPDATE payloadbay.secret_rotation SET old_valid_until=LEAST(old_valid_until,clock_timestamp()+make_interval(secs=>$3)) WHERE endpoint_id=$1 AND old_version_id=ANY($2::uuid[]) AND old_valid_until>clock_timestamp()", [endpointId, [...versions.keys()], overlapSeconds]);
			for (const [old, use] of replaced) await db.query("INSERT INTO payloadbay.secret_rotation(endpoint_id,old_version_id,new_version_id,old_valid_until,created_by,created_at) SELECT $1,$2,$3,clock_timestamp()+make_interval(secs=>$4),$5,created_at FROM payloadbay.publication WHERE id=$6", [endpointId, old, secret.id, use.ingress ? overlapSeconds : 0, actor.userId, publicationId]);
		}

		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'project',$2,$3,$4,$5)", [
			actor.userId,
			endpoint.project_id,
			live ? "code.secret_switched" : "code.draft_secret_switched",
			endpointId,
			JSON.stringify({
				resourceName: endpoint.name,
				secret: secret.name,
				from: [...replaced.keys()].map((id) => versions.get(id)),
				to: secret.version,
				publicationId,
				overlapSeconds,
			}),
		]);

		return { endpoint_id: endpointId, status: live ? "switched" : "draft" };
	});
}

/** Switches each route on its own: one that fails or isn't allowed stays as it was and is reported, the others still switch. */
async function switchRoutes(pool: Pool, actor: Actor, secret: SecretRow, endpointIds: string[], overlapSeconds: number) {
	const results: SwitchedRoute[] = [];
	for (const endpointId of new Set(endpointIds)) {
		try {
			results.push(await switchRoute(pool, actor, endpointId, secret, overlapSeconds));
		} catch (cause) {
			const known = cause instanceof AppError;
			if (!known) console.error("Secret switch failed", { endpointId, name: cause instanceof Error ? cause.name : "unknown" });
			results.push({
				endpoint_id: endpointId,
				status: "failed",
				code: known ? cause.code : "switch_failed",
				message: known ? cause.message : "Couldn't switch this route; try again",
			});
		}
	}

	return results;
}

/** Stores a new version of a secret, then switches the chosen routes to it. The new version stays stored if a route fails. */
export async function rotateSecret(
	pool: Pool,
	actor: Actor,
	input: {
		secretId: string;
		value: string;
		note?: string;
		expectedVersion: number;
		endpointIds: string[];
		overlapSeconds: number;
	},
	key: string,
) {
	const created = await transaction(pool, async (db) => {
		const previous = await secretRow(db, input.secretId);
		const next = {
			scope: { type: previous.scope_type, id: previous.scope_id },
			name: previous.name,
			value: input.value,
			note: input.note,
		};
		validateSecret(next);

		return insertSecret(db, actor, next, key, input.expectedVersion);
	});

	return { secret: created, routes: await switchRoutes(pool, actor, await secretRow(pool, created.id), input.endpointIds, input.overlapSeconds) };
}

/** Switches routes to a version that already exists, such as the ones a rotation couldn't switch. */
export async function switchSecretRoutes(pool: Pool, actor: Actor, input: { secretId: string; endpointIds: string[]; overlapSeconds: number }) {
	const secret = await secretRow(pool, input.secretId);
	await secretForUse(pool, actor, secret.id);

	return { routes: await switchRoutes(pool, actor, secret, input.endpointIds, input.overlapSeconds) };
}

/** Stops accepting an old version everywhere, before its time is up. Safe to repeat. */
export async function endSecretOverlap(pool: Pool, actor: Actor, secretId: string) {
	return transaction(pool, async (db) => {
		const secret = await secretRow(db, secretId);
		await requirePermission(db, actor, { type: secret.scope_type, id: secret.scope_id }, "secrets.manage");
		const ended = (await db.query("UPDATE payloadbay.secret_rotation SET old_valid_until=clock_timestamp() WHERE old_version_id=$1 AND old_valid_until>clock_timestamp() RETURNING endpoint_id", [secretId])).rowCount ?? 0;
		if (ended) await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,$2,$3,'secret.overlap_ended',$4,$5)", [actor.userId, secret.scope_type, secret.scope_id, secretId, JSON.stringify({ name: secret.name, version: secret.version })]);

		return { ended };
	});
}

/** The secret versions the ingress stage of a published version reads, in the script and in its middleware. */
function ingressPins(publication: Pick<PublicationRow, "shared_versions" | "effective_bindings">) {
	return [...new Set([publication.shared_versions?.ingress?.secrets, ...(publication.effective_bindings ?? []).filter((binding) => binding.stage === "ingress").map((binding) => binding.secretBindings)].flatMap((pins) => Object.values(pins ?? {})))];
}

/**
 * Old values this route still accepts right now. The database clock decides, so an overlap ends on time without a job;
 * a revoked version is never offered.
 */
async function previousValues(pool: Pool, endpointId: string, pinned: string[]) {
	if (!pinned.length) return [];
	const rows = (
		await pool.query(
			`SELECT n.id AS pinned,o.id AS old,max(r.created_at) AS rotated_at FROM payloadbay.secret_rotation r
 JOIN payloadbay.secret_version o ON o.id=r.old_version_id AND o.revoked_at IS NULL
 JOIN payloadbay.secret_version n ON n.id=ANY($2::uuid[]) AND n.scope_type=o.scope_type AND n.scope_id=o.scope_id AND n.name=o.name AND n.version>o.version
 WHERE r.endpoint_id=$1 AND r.old_valid_until>clock_timestamp() GROUP BY n.id,o.id,o.version ORDER BY rotated_at DESC,o.version DESC LIMIT $3`,
			[endpointId, pinned, maxPreviousValues],
		)
	).rows as { pinned: string; old: string }[];
	const single = rows.map((row) => new Map([[row.pinned, row.old]]));
	const newest = new Map<string, string>();
	for (const row of rows) if (!newest.has(row.pinned)) newest.set(row.pinned, row.old);

	// A script that checks two secrets, both in their overlap, may need both old values at once.
	return newest.size > 1 ? [...single, newest] : single;
}

type Outcome = { kind: string; response: { status: number } };

/** A script turns a request down with `reject`, or answers it itself with an error status. */
const refused = (outcome: Outcome) => outcome.kind === "reject" || (outcome.kind === "respondOnly" && outcome.response.status >= 400);

/**
 * Decides a request with the current secrets and, only when they refuse it, again with each old value still in its
 * overlap. Ingress scripts can't reach the network or store anything, so a second run has no effect of its own, and only
 * the returned outcome is recorded and answered. If no old value helps, the first outcome stands.
 */
export async function decideWithOverlap<T extends Outcome>(pool: Pool, publication: { endpointId: string; deadlineMs: number } & Pick<PublicationRow, "shared_versions" | "effective_bindings">, decide: (swap: ReadonlyMap<string, string>, deadlineMs: number) => Promise<T>): Promise<T> {
	let first: T | undefined;
	let failure: unknown;
	try {
		first = await decide(new Map(), publication.deadlineMs);
		if (!refused(first)) return first;
	} catch (cause) {
		// Scripts that can't run at all won't run with another value either.
		if (cause instanceof AppError && cause.code.startsWith("executor_")) throw cause;
		failure = cause;
	}

	// The retries share one more deadline, so a request takes at most twice as long as without an overlap.
	const started = performance.now();
	for (const swap of await previousValues(pool, publication.endpointId, ingressPins(publication))) {
		const remaining = publication.deadlineMs - (performance.now() - started);
		if (remaining < 100) break;
		try {
			const outcome = await decide(swap, Math.floor(remaining));
			if (refused(outcome)) continue;
			await pool.query("UPDATE payloadbay.secret_rotation SET last_used_at=clock_timestamp() WHERE endpoint_id=$1 AND old_version_id=ANY($2::uuid[]) AND old_valid_until>clock_timestamp() AND (last_used_at IS NULL OR last_used_at<clock_timestamp()-interval '1 minute')", [publication.endpointId, [...swap.values()]]);

			return outcome;
		} catch {
			// Keep the outcome of the current secrets.
		}
	}

	if (first) return first;
	throw failure;
}
