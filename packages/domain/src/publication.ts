import { resolveSharedModules, pinSourceImports } from "./shared-code.ts";
import { middlewareSnapshot } from "./middleware.ts";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db.ts";
import { requirePermission } from "./membership.ts";
import type { Actor } from "./authorization.ts";
import { secretForUse } from "./secrets.ts";
import { activatable, withoutRetiredSecrets } from "./secret-rotation.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { flowForPublication, isFlowManaged } from "./flow.ts";

type Stage = "ingress" | "processing";

async function endpointScope(db: Pool | PoolClient, id: string) {
	const row = (await db.query("SELECT * FROM payloadbay.endpoint WHERE id=$1", [id])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Ingress route unavailable");

	return row;
}

/**
 * A route that delivers to a target group runs no script by default. Its drafts start empty; an empty draft publishes
 * as the built-in behavior (accept and answer 200 for ingress), so the route needs no executor until a script is added.
 * Routes created before group routes had drafts get theirs on first use.
 */
export async function ensureGroupDrafts(db: Pool | PoolClient, endpoint: { id: string; forward_group_id: string | null }) {
	if (!endpoint.forward_group_id) return;
	await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body) SELECT $1::uuid,s.stage,'' FROM unnest(ARRAY['ingress','processing']) AS s(stage) WHERE NOT EXISTS (SELECT 1 FROM payloadbay.draft d WHERE d.endpoint_id=$1::uuid AND d.stage=s.stage)", [endpoint.id]);
}

/** The built-in stage of a target group route: no script runs, the request is accepted and delivered to the group. */
export async function insertNativeRevision(db: PoolClient, stage: Stage, groupId: string) {
	const body = "native-forward:" + groupId;
	const digest = createHash("sha256").update(body).digest("hex");

	return (await db.query("INSERT INTO payloadbay.stage_revision(stage,body,body_digest,sdk_version,bundle,bundle_digest,source_map) VALUES($1,$2,$3,'native',$2,$3,'{}'::jsonb) RETURNING id", [stage, body, digest])).rows[0].id as string;
}

export async function saveDraft(
	pool: Pool,
	actor: Actor,
	input: {
		endpointId: string;
		stage: Stage;
		/** Left out by the API: the body is what the route's flow generated. */
		body?: string;
		sharedBindings?: Record<string, string>;
		secretBindings?: Record<string, string>;
		expectedVersion: number;
	},
) {
	if (input.body !== undefined && Buffer.byteLength(input.body) > 131072) throw new AppError("body_too_large", 413, "Script body is too large");

	return transaction(pool, async (db) => {
		const endpoint = await endpointScope(db, input.endpointId);
		await requirePermission(db, actor, { type: "project", id: endpoint.project_id }, "code.edit");
		await db.query("SELECT id FROM payloadbay.endpoint WHERE id=$1 FOR UPDATE", [endpoint.id]);
		await ensureGroupDrafts(db, endpoint);
		const current = (await db.query("SELECT * FROM payloadbay.draft WHERE endpoint_id=$1 AND stage=$2", [endpoint.id, input.stage])).rows[0];
		if (!current || current.version !== input.expectedVersion) throw new AppError("version_conflict", 409, "Draft changed; reload before saving");
		// A flow owns the bodies of its route's drafts; bindings (secrets, pinned helpers) still change here.
		const body: string = input.body ?? current.body;
		if (body !== current.body && (await isFlowManaged(db, endpoint.id))) throw new AppError("flow_managed", 409, "This route is edited as a flow; change the flow instead of its scripts");
		const existing = input.sharedBindings ?? current.shared_bindings;
		const sourceFile = /^\s*(?:import|export)\s/m.test(body);
		const bindings = sourceFile ? await pinSourceImports(db, actor, { type: "project", id: endpoint.project_id }, body, existing) : existing;
		const row = (await db.query("UPDATE payloadbay.draft SET body=$1,shared_bindings=COALESCE($2::jsonb,shared_bindings),secret_bindings=COALESCE($6::jsonb,secret_bindings),version=version+1 WHERE endpoint_id=$3 AND stage=$4 AND version=$5 RETURNING *", [body, JSON.stringify(bindings), endpoint.id, input.stage, input.expectedVersion, input.secretBindings === undefined ? null : JSON.stringify(input.secretBindings)])).rows[0];
		if (!row) throw new AppError("version_conflict", 409, "Draft changed; reload before saving");

		return row;
	});
}

import { createHash } from "node:crypto";
import { dataAncestry } from "./membership.ts";
import type { compile } from "../../../apps/executor/src/compiler.ts";

type Compiler = (input: unknown) => ReturnType<typeof compile>;

export async function publish(
	pool: Pool,
	actor: Actor,
	input: {
		endpointId: string;
		expectedVersion: number;
		draftVersions: { ingress: number; processing: number };
		note?: string;
		compile: Compiler;
	},
) {
	return transaction(pool, async (db) => {
		const endpoint = await endpointScope(db, input.endpointId);
		await requirePermission(db, actor, { type: "project", id: endpoint.project_id }, "code.publish");
		await db.query("SELECT id FROM payloadbay.project WHERE id=$1 FOR UPDATE", [endpoint.project_id]);
		const locked = (await db.query("SELECT * FROM payloadbay.endpoint WHERE id=$1 FOR UPDATE", [endpoint.id])).rows[0];
		if (locked.config_version !== input.expectedVersion) throw new AppError("version_conflict", 409, "Ingress route changed; reload before publishing");
		await ensureGroupDrafts(db, locked);
		const drafts = (await db.query("SELECT * FROM payloadbay.draft WHERE endpoint_id=$1 ORDER BY stage FOR UPDATE", [endpoint.id])).rows;
		if (drafts.length !== 2 || drafts.some((d) => d.version !== input.draftVersions[d.stage as Stage])) throw new AppError("version_conflict", 409, "Draft changed; reload before publishing");
		const flow = await flowForPublication(db, locked, drafts);
		const ancestry = await dataAncestry(db, { type: "project", id: endpoint.project_id });
		const middleware = await withoutRetiredSecrets(db, endpoint.id, await middlewareSnapshot(db, endpoint.id));
		const compiled = [];
		const native: Stage[] = [];
		const secretBindings: Record<string, Record<string, string>> = {};
		for (const draft of drafts) {
			// An empty draft on a group route keeps the built-in stage: accept every request, or pass the event on unchanged.
			if (locked.forward_group_id && !String(draft.body).trim()) {
				native.push(draft.stage);
				continue;
			}

			const sharedModules = await resolveSharedModules(db, actor, { type: "project", id: endpoint.project_id }, draft.shared_bindings);
			const bound: Record<string, string> = Object.create(null);
			for (const [name, id] of Object.entries(draft.secret_bindings as Record<string, string>)) {
				if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) throw new AppError("invalid_secret_binding", 400, "Choose a valid secret binding name");
				const secret = await secretForUse(db, actor, id);
				if (!ancestry.some((scope) => scope.type === secret.scope_type && scope.id === secret.scope_id)) throw new AppError("invalid_secret_binding", 400, "Secret is outside this route scope");
				bound[name] = secret.id;
			}

			secretBindings[draft.stage] = bound;

			compiled.push(
				await input.compile({
					stage: draft.stage,
					body: draft.body,
					sourceId: draft.stage,
					sharedModules,
				}),
			);
		}

		const revisions: Record<string, string> = {};
		for (const result of compiled) {
			const revision = (await db.query("INSERT INTO payloadbay.stage_revision(stage,body,body_digest,sdk_version,bundle,bundle_digest,source_map) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id", [result.stage, result.body, result.bodyDigest, result.sdkVersion, result.bundle, result.bundleDigest, JSON.stringify(result.sourceMap)])).rows[0];
			revisions[result.stage] = revision.id;
		}

		for (const stage of native) revisions[stage] = await insertNativeRevision(db, stage, locked.forward_group_id);

		const sharedVersions = Object.fromEntries([
			...compiled.map((result) => [
				result.stage,
				{
					modules: result.sharedVersions,
					secrets: secretBindings[result.stage],
					sdkVersion: result.sdkVersion,
					compatibilityDate: result.compatibilityDate,
					compatibilityFlags: result.compatibilityFlags,
				},
			]),
			...native.map((stage) => [stage, { sdkVersion: "native" }]),
		]);
		const digest = createHash("sha256")
			.update(
				JSON.stringify({
					revisions,
					sharedVersions,
					middleware,
				}),
			)
			.digest("hex");
		const publication = (await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,shared_versions,dependency_digest,created_by,effective_bindings,note,flow_definition) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) RETURNING id", [endpoint.id, revisions.ingress, revisions.processing, JSON.stringify(sharedVersions), digest, actor.userId, JSON.stringify(middleware), input.note?.trim() || null, flow ? JSON.stringify(flow) : null])).rows[0];
		await db.query("UPDATE payloadbay.endpoint SET active_publication_id=$1,config_version=config_version+1 WHERE id=$2", [publication.id, endpoint.id]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,'code.published',$3)", [actor.userId, endpoint.project_id, publication.id]);

		return { id: publication.id, version: locked.config_version + 1 };
	});
}

/** Script stages need SDK 1. A group route's built-in stage is "native"; publications made before that was recorded carry no version. */
function supportedStage(sdkVersion: string | undefined, groupRoute: boolean) {
	return sdkVersion === "1" || (groupRoute && (sdkVersion === "native" || sdkVersion === undefined));
}

export async function activatePublication(pool: Pool, actor: Actor, input: { endpointId: string; publicationId: string; expectedVersion: number }) {
	return transaction(pool, async (db) => {
		const endpoint = await endpointScope(db, input.endpointId);
		await requirePermission(db, actor, { type: "project", id: endpoint.project_id }, "code.publish");
		const locked = (await db.query("SELECT * FROM payloadbay.endpoint WHERE id=$1 FOR UPDATE", [endpoint.id])).rows[0];
		if (locked.config_version !== input.expectedVersion) throw new AppError("version_conflict", 409, "Ingress route changed; reload before rollback");
		const recorded = (await db.query("SELECT * FROM payloadbay.publication WHERE id=$1 AND endpoint_id=$2", [input.publicationId, endpoint.id])).rows[0];
		if (!recorded) throw new AppError("not_found", 404, "Publication unavailable");
		if ((await db.query("SELECT publication_id FROM payloadbay.publication_archive WHERE publication_id=$1", [recorded.id])).rowCount) throw new AppError("publication_archived", 409, "Restore this publication before activating it");
		for (const stage of ["ingress", "processing"]) if (!supportedStage(recorded.shared_versions[stage]?.sdkVersion, Boolean(locked.forward_group_id))) throw new AppError("unsupported_publication", 409, "Publication requires an unsupported script SDK");
		const number = (await db.query("SELECT count(*)::int AS n FROM payloadbay.publication WHERE endpoint_id=$1 AND (created_at,id)<=((SELECT created_at FROM payloadbay.publication WHERE id=$2),$2::uuid)", [endpoint.id, recorded.id])).rows[0].n;
		const target = await activatable(db, actor, recorded, `Scripts of v${number}`);
		await db.query("UPDATE payloadbay.endpoint SET active_publication_id=$1,config_version=config_version+1 WHERE id=$2", [target.id, endpoint.id]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'project',$2,'code.rolled_back',$3,$4)", [actor.userId, endpoint.project_id, target.id, JSON.stringify({ from: locked.active_publication_id, to: target.id, ...(target.id === recorded.id ? {} : { scriptsOf: recorded.id }) })]);

		return { id: target.id, version: locked.config_version + 1, secrets: target.secrets };
	});
}

/** Archive only presentation metadata; queued events and explicit replays retain their snapshot. */
export async function archivePublication(
	pool: Pool,
	actor: Actor,
	input: {
		endpointId: string;
		publicationId: string;
		expectedVersion: number;
		archived: boolean;
	},
) {
	return transaction(pool, async (db) => {
		const endpoint = await endpointScope(db, input.endpointId);
		await requirePermission(db, actor, { type: "project", id: endpoint.project_id }, "code.publish");
		const locked = (await db.query("SELECT * FROM payloadbay.endpoint WHERE id=$1 FOR UPDATE", [endpoint.id])).rows[0];
		if (locked.config_version !== input.expectedVersion) throw new AppError("version_conflict", 409, "Ingress route changed; reload before updating publication history");
		const publication = (await db.query("SELECT id FROM payloadbay.publication WHERE id=$1 AND endpoint_id=$2", [input.publicationId, endpoint.id])).rows[0];
		if (!publication) throw new AppError("not_found", 404, "Publication unavailable");
		const latest = (await db.query("SELECT id FROM payloadbay.publication WHERE endpoint_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1", [endpoint.id])).rows[0];
		if (input.archived && (publication.id === locked.active_publication_id || publication.id === latest.id)) throw new AppError("publication_in_use", 409, "Active and latest publications cannot be archived");
		if (input.archived) await db.query("INSERT INTO payloadbay.publication_archive(publication_id,archived_by) VALUES($1,$2) ON CONFLICT(publication_id) DO NOTHING", [publication.id, actor.userId]);
		else await db.query("DELETE FROM payloadbay.publication_archive WHERE publication_id=$1", [publication.id]);
		await db.query("UPDATE payloadbay.endpoint SET config_version=config_version+1 WHERE id=$1", [endpoint.id]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,'project',$2,$3,$4)", [actor.userId, endpoint.project_id, input.archived ? "code.publication_archived" : "code.publication_restored", publication.id]);

		return { id: publication.id, version: locked.config_version + 1 };
	});
}
