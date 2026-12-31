import type { Pool } from "pg";
import { assignPlan, assertResourceCapacity } from "./organization-policy.ts";
import { transaction } from "./db.ts";
import { actorPermissions, instanceCascades, requirePermission, scopeAncestry } from "./membership.ts";
import { rolePermissions, type Actor, type ScopeRef } from "./authorization.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { assertNotCharged } from "./billing.ts";
import { organizationEditions } from "./ee/licensing.ts";
import { addDefaultProjectRule } from "./notification-rules.ts";

export async function listResources(pool: Pool, actor: Actor, type: "organization" | "workspace" | "project", within: { workspaceId?: string; organizationId?: string } = {}) {
	const cascade = instanceCascades();
	if (type === "organization") {
		const rows = (
			await pool.query(
				`SELECT o.id,o.name,o.slug,o.installation_id FROM payloadbay.organization o JOIN payloadbay.installation i ON i.id=o.installation_id WHERE o.archived_at IS NULL AND i.bootstrap_state='complete' AND EXISTS(SELECT 1 FROM payloadbay.admission a WHERE a.installation_id=o.installation_id AND a.user_id=$1 AND a.active) AND EXISTS(SELECT 1 FROM payloadbay.grant_record g WHERE g.user_id=$1 AND 'metadata.read'=ANY(g.permissions) AND ((g.scope_type='organization' AND g.scope_id=o.id)${cascade ? " OR (g.scope_type='instance' AND g.scope_id=o.installation_id)" : ""})) AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM payloadbay.api_token t WHERE t.id=$2 AND t.user_id=$1 AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp() AND t.workspace_ids IS NULL AND 'metadata.read'=ANY(t.permissions) AND (t.personal OR (t.scope_type='organization' AND t.scope_id=o.id)${cascade ? " OR (t.scope_type='instance' AND t.scope_id=o.installation_id)" : ""}))) ORDER BY o.name,o.id LIMIT 200`,
				[actor.userId, actor.token?.id ?? null],
			)
		).rows;
		const visible = [];
		for (const row of rows) {
			const held = await actorPermissions(pool, actor, { type, id: row.id });
			if (held.has("metadata.read")) visible.push({ ...row, permissions: [...held] });
		}

		return withEditions(pool, visible, (row) => row.id);
	}

	const project = type === "project";

	const matches = (alias: string) => `${cascade ? `(${alias}.scope_type='instance' AND ${alias}.scope_id=w.installation_id) OR ` : ""}(${alias}.scope_type='organization' AND ${alias}.scope_id=w.organization_id) OR (${alias}.scope_type='workspace' AND ${alias}.scope_id=w.id)${project ? ` OR (${alias}.scope_type='project' AND ${alias}.scope_id=p.id)` : ""}`;

	const query = `SELECT ${project ? "p.id,p.name,p.slug,p.workspace_id,w.organization_id,EXISTS(SELECT 1 FROM payloadbay.notification_rule rule WHERE rule.enabled AND rule.removed_at IS NULL AND (rule.project_id=p.id OR rule.workspace_id=p.workspace_id)) AS has_alert_rule" : "w.id,w.name,w.slug,w.installation_id,w.organization_id"} FROM ${project ? "payloadbay.project p JOIN payloadbay.workspace w ON w.id=p.workspace_id" : "payloadbay.workspace w"} JOIN payloadbay.organization o ON o.id=w.organization_id AND o.installation_id=w.installation_id JOIN payloadbay.installation i ON i.id=w.installation_id WHERE o.archived_at IS NULL AND w.archived_at IS NULL AND i.bootstrap_state='complete' ${project ? "AND p.archived_at IS NULL AND ($3::uuid IS NULL OR p.workspace_id=$3) AND ($4::uuid IS NULL OR w.organization_id=$4)" : ""} AND EXISTS(SELECT 1 FROM payloadbay.admission a WHERE a.installation_id=w.installation_id AND a.user_id=$1 AND a.active) AND EXISTS(SELECT 1 FROM payloadbay.grant_record g WHERE g.user_id=$1 AND 'metadata.read'=ANY(g.permissions) AND (${matches("g")})) AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM payloadbay.api_token t WHERE t.id=$2 AND t.user_id=$1 AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp() AND (t.workspace_ids IS NULL OR w.id=ANY(t.workspace_ids)) AND 'metadata.read'=ANY(t.permissions) AND (t.personal OR ${matches("t")}))) ORDER BY ${project ? "p.name,p.id" : "w.name,w.id"} LIMIT 200`;
	const rows = (await pool.query(query, project ? [actor.userId, actor.token?.id ?? null, within.workspaceId ?? null, within.organizationId ?? null] : [actor.userId, actor.token?.id ?? null])).rows;
	const visible = [];
	for (const row of rows) {
		try {
			const held = await actorPermissions(pool, actor, { type, id: row.id });
			if (held.has("metadata.read")) visible.push({ ...row, permissions: [...held] });
		} catch (error) {
			if (!(error instanceof AppError && [401, 404].includes(error.status))) throw error;
		}
	}

	return withEditions(pool, visible, (row) => row.organization_id);
}

/** Says with every place what its organization can use, so a page can tell before someone tries. */
async function withEditions<Row>(pool: Pool, rows: Row[], organizationOf: (row: Row) => string) {
	const editionOf = await organizationEditions(pool, [...new Set(rows.map(organizationOf))]);

	return rows.map((row) => ({ ...row, ...editionOf(organizationOf(row)) }));
}

export async function createResource(
	pool: Pool,
	actor: Actor,
	input: {
		type: "organization" | "workspace" | "project";
		parentId: string;
		name: string;
		slug: string;
		/** Starts a new organization on the Free plan, on an instance that sells plans. */
		freePlan?: boolean;
	},
) {
	if (!input.name.trim() || input.name.length > 100 || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.slug)) throw new AppError("invalid_input", 400, "Provide a name and lowercase slug");

	return transaction(pool, async (db) => {
		// The creator becomes the owner; the lock keeps them from deleting their account before that is recorded.
		await db.query("SELECT 1 FROM payloadbay.admission WHERE user_id=$1 AND active FOR SHARE", [actor.userId]);
		const parent: ScopeRef = { type: input.type === "organization" ? "instance" : input.type === "workspace" ? "organization" : "workspace", id: input.parentId };
		await requirePermission(db, actor, parent, input.type === "organization" ? "organizations.create" : input.type === "workspace" ? "workspaces.create" : "projects.create");
		// Creating a new explicitly owned scope assigns full owner rights. Require that authority.
		await requirePermission(db, actor, parent, "ownership.transfer");
		if (input.type !== "organization") {
			const organization = (await scopeAncestry(db, parent)).find((scope) => scope.type === "organization")!;
			await assertResourceCapacity(db, organization.id, input.type);
		}

		const row =
			input.type === "organization"
				? (await db.query("INSERT INTO payloadbay.organization(installation_id,name,slug,owner_user_id) VALUES($1,$2,$3,$4) RETURNING id,name,slug,installation_id", [input.parentId, input.name.trim(), input.slug, actor.userId])).rows[0]
				: input.type === "workspace"
					? (await db.query("INSERT INTO payloadbay.workspace(installation_id,organization_id,name,slug,owner_user_id) VALUES($1,$2,$3,$4,$5) RETURNING id,name,slug,organization_id", [(await scopeAncestry(db, parent))[0].id, input.parentId, input.name.trim(), input.slug, actor.userId])).rows[0]
					: (await db.query("INSERT INTO payloadbay.project(workspace_id,name,slug,owner_user_id) VALUES($1,$2,$3,$4) RETURNING id,name,slug,workspace_id", [input.parentId, input.name.trim(), input.slug, actor.userId])).rows[0];
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES($1,$2,$3,'owner',$4)", [actor.userId, input.type, row.id, rolePermissions.owner]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,$2,$3::uuid,'scope.created',$3::text)", [actor.userId, input.type, row.id]);
		if (input.type === "organization" && input.freePlan) await assignPlan(db, row.id, "free");
		if (input.type === "project") await addDefaultProjectRule(db, row.id, actor.userId);

		return row;
	}).catch((error) => {
		if (error?.code === "23505") throw new AppError("slug_conflict", 409, "This slug is already in use");
		throw error;
	});
}

type ScopeResource = "organization" | "workspace" | "project";

/** Renames an organization, workspace or project. Admins (`members.manage`) may rename; the URL name stays. */
export async function renameResource(pool: Pool, actor: Actor, input: { type: ScopeResource; id: string; name: string }) {
	const name = input.name.trim();
	if (!name || name.length > 100) throw new AppError("invalid_input", 400, "Enter a name of up to 100 characters", { fieldErrors: { name: ["Enter a name of up to 100 characters"] } });

	return transaction(pool, async (db) => {
		await requirePermission(db, actor, { type: input.type, id: input.id }, "members.manage");
		const before = (await db.query(`SELECT name FROM payloadbay.${input.type} WHERE id=$1 AND archived_at IS NULL FOR UPDATE`, [input.id])).rows[0];
		if (!before) throw new AppError("not_found", 404, "Resource unavailable");
		const row = (await db.query(`UPDATE payloadbay.${input.type} SET name=$1 WHERE id=$2 RETURNING id,name,slug`, [name, input.id])).rows[0];
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,$2,$3::uuid,'scope.renamed',$3::text,$4)", [actor.userId, input.type, input.id, JSON.stringify({ name: { from: before.name, to: name } })]);

		return row as { id: string; name: string; slug: string };
	});
}

/**
 * Archives an organization, workspace or project. Only owners (`ownership.transfer`) may archive. Archived scopes
 * leave every list, stop accepting webhooks at once and keep their data; deliveries already queued still finish.
 */
export async function archiveResource(pool: Pool, actor: Actor, input: { type: ScopeResource; id: string }) {
	return transaction(pool, async (db) => {
		await requirePermission(db, actor, { type: input.type, id: input.id }, "ownership.transfer");
		if (input.type === "organization") await assertNotCharged(db, input.id);
		const row = (await db.query(`UPDATE payloadbay.${input.type} SET archived_at=clock_timestamp() WHERE id=$1 AND archived_at IS NULL RETURNING id`, [input.id])).rows[0];
		if (!row) throw new AppError("not_found", 404, "Resource unavailable");
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,$2,$3::uuid,'scope.archived',$3::text)", [actor.userId, input.type, input.id]);

		return { archived: true };
	});
}
