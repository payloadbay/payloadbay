import { requiresPasskey } from "./organization-security.ts";
import { transaction } from "./db.ts";
import { requireGrantEdition } from "./ee/licensing.ts";
import type { Pool, PoolClient } from "pg";
import { previewReviewerEmail } from "./preview.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { permissionLabels, permissions, type Permission } from "../../contracts/src/permissions.ts";
import { readDeploymentMode } from "./config.ts";
import { effectivePermissions, assertGrantSubset, rolePermissions, type ScopeRef, type Actor } from "./authorization.ts";

export async function scopeAncestry(db: Pool | PoolClient, scope: ScopeRef): Promise<ScopeRef[]> {
	if (scope.type === "instance") {
		const result = await db.query("SELECT id FROM payloadbay.installation WHERE id=$1 AND bootstrap_state='complete'", [scope.id]);
		if (!result.rowCount) throw new AppError("not_found", 404, "Resource unavailable");

		return [scope];
	}

	if (scope.type === "organization") {
		const result = (await db.query("SELECT o.installation_id FROM payloadbay.organization o JOIN payloadbay.installation i ON i.id=o.installation_id WHERE o.id=$1 AND o.archived_at IS NULL AND i.bootstrap_state='complete'", [scope.id])).rows[0];
		if (!result) throw new AppError("not_found", 404, "Resource unavailable");

		return [{ type: "instance", id: result.installation_id }, scope];
	}

	if (scope.type === "workspace") {
		const result = (await db.query("SELECT w.installation_id,w.organization_id FROM payloadbay.workspace w JOIN payloadbay.organization o ON o.id=w.organization_id AND o.installation_id=w.installation_id JOIN payloadbay.installation i ON i.id=w.installation_id WHERE w.id=$1 AND w.archived_at IS NULL AND o.archived_at IS NULL AND i.bootstrap_state='complete'", [scope.id])).rows[0];
		if (!result) throw new AppError("not_found", 404, "Resource unavailable");

		return [{ type: "instance", id: result.installation_id }, { type: "organization", id: result.organization_id }, scope];
	}

	const result = (await db.query("SELECT p.workspace_id,w.installation_id,w.organization_id FROM payloadbay.project p JOIN payloadbay.workspace w ON w.id=p.workspace_id JOIN payloadbay.organization o ON o.id=w.organization_id AND o.installation_id=w.installation_id JOIN payloadbay.installation i ON i.id=w.installation_id WHERE p.id=$1 AND p.archived_at IS NULL AND w.archived_at IS NULL AND o.archived_at IS NULL AND i.bootstrap_state='complete'", [scope.id])).rows[0];
	if (!result) throw new AppError("not_found", 404, "Resource unavailable");

	return [{ type: "instance", id: result.installation_id }, { type: "organization", id: result.organization_id }, { type: "workspace", id: result.workspace_id }, scope];
}

/** Customer authority and configured code start at the organization boundary in every deployment. */
export async function dataAncestry(db: Pool | PoolClient, scope: ScopeRef): Promise<ScopeRef[]> {
	const ancestry = await scopeAncestry(db, scope);

	return scope.type === "instance" ? ancestry : ancestry.filter((parent) => parent.type !== "instance");
}

/** Whether instance-scope grants reach organizations, workspaces and projects (self-hosted only). */
export function instanceCascades() {
	return readDeploymentMode(process.env) === "self-hosted";
}

export async function actorPermissions(db: Pool | PoolClient, actor: Actor, scope: ScopeRef) {
	const ancestry = await scopeAncestry(db, scope);
	const active = await db.query("SELECT 1 FROM payloadbay.admission a WHERE a.installation_id=$1 AND a.user_id=$2 AND a.active", [ancestry[0].id, actor.userId]);
	if (!active.rowCount) throw new AppError("unauthenticated", 401, "Authentication required");
	const authorizationAncestry = scope.type !== "instance" && !instanceCascades() ? ancestry.filter((parent) => parent.type !== "instance") : ancestry;
	const rows = (await db.query("SELECT scope_type,scope_id,permissions FROM payloadbay.grant_record WHERE user_id=$1", [actor.userId])).rows;
	let result = effectivePermissions(
		rows.map((row) => ({ scopeType: row.scope_type, scopeId: row.scope_id, permissions: row.permissions })),
		authorizationAncestry,
	);
	if (actor.token) {
		const token = (await db.query("SELECT id,scope_type,scope_id,permissions,workspace_ids,personal FROM payloadbay.api_token WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp()", [actor.token.id, actor.userId])).rows[0];
		if (!token) throw new AppError("unauthenticated", 401, "This API key was revoked or has expired", { reason: "token_revoked" });
		if (!token.personal && !authorizationAncestry.some((s) => s.type === token.scope_type && s.id === token.scope_id)) throw new AppError("forbidden", 403, `This API key only reaches its own ${token.scope_type}`, { reason: "out_of_scope", scope: { type: scope.type, id: scope.id } });
		if (token.workspace_ids !== null && !ancestry.some((s) => s.type === "workspace" && token.workspace_ids.includes(s.id))) return new Set<Permission>();
		result = new Set([...result].filter((permission) => token.permissions.includes(permission)));
	}

	const organization = ancestry.find((parent) => parent.type === "organization");
	if (organization && (await requiresPasskey(db, actor.userId, organization.id))) return new Set<Permission>();

	return result;
}

export async function requirePermission(db: Pool | PoolClient, actor: Actor, scope: ScopeRef, permission: Permission) {
	const effective = await actorPermissions(db, actor, scope);
	if (!effective.has(permission)) throw new AppError("forbidden", 403, `This needs the "${permissionLabels[permission]}" permission`, { reason: "missing_permission", permission, scope: { type: scope.type, id: scope.id } });

	return effective;
}

export async function setGrant(
	pool: Pool,
	actor: Actor,
	input: {
		scope: ScopeRef;
		userId: string;
		role: keyof typeof rolePermissions | "custom";
		permissions: readonly Permission[];
		expectedVersion: number | null;
	},
) {
	return transaction(pool, async (db) => {
		// All membership changes in a scope serialize, including insertion of its first grant.
		await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["grant:" + input.scope.type + ":" + input.scope.id]);
		const held = await requirePermission(db, actor, input.scope, "members.manage");
		if (process.env.IS_PREVIEW === "true" && input.scope.type === "instance" && input.role !== "owner") {
			const demo = await db.query('SELECT 1 FROM auth."user" WHERE id=$1 AND email=$2', [input.userId, previewReviewerEmail]);
			if (demo.rowCount) throw new AppError("preview_identity_protected", 403, "Preview reviewer access cannot be removed");
		}

		assertGrantSubset(held, input.permissions);
		if (input.role === "owner") {
			await requirePermission(db, actor, input.scope, "ownership.transfer");
			if (permissions.some((p) => !input.permissions.includes(p))) throw new AppError("owner_permissions", 400, "Owner requires all permissions");
		}

		if (input.permissions.some((p) => !permissions.includes(p))) throw new AppError("invalid_permissions", 400, "Unknown permission");
		const ancestry = await scopeAncestry(db, input.scope);
		// The lock keeps the person from deleting their account between this check and the new grant.
		const admitted = await db.query("SELECT 1 FROM payloadbay.admission WHERE installation_id=$1 AND user_id=$2 AND active FOR SHARE", [ancestry[0].id, input.userId]);
		if (!admitted.rowCount) throw new AppError("member_not_admitted", 400, "Member must first be admitted to the instance");
		const existing = (await db.query("SELECT id,role_preset,permissions,version FROM payloadbay.grant_record WHERE user_id=$1 AND scope_type=$2 AND scope_id=$3 FOR UPDATE", [input.userId, input.scope.type, input.scope.id])).rows[0];
		if ((existing?.version ?? null) !== input.expectedVersion) throw new AppError("version_conflict", 409, "Membership changed; reload and try again");
		// Saving a grant exactly as it is adds nothing, so it needs no license.
		if (existing?.role_preset !== input.role || [...existing.permissions].sort().join() !== [...input.permissions].sort().join()) await requireGrantEdition(db, input);
		if (!existing) await requireKnownMember(db, actor, ancestry, input);
		if (existing?.role_preset === "owner" && input.role !== "owner") {
			await requirePermission(db, actor, input.scope, "ownership.transfer");
			const owners = await db.query("SELECT g.user_id FROM payloadbay.grant_record g JOIN payloadbay.admission a ON a.user_id=g.user_id AND a.installation_id=$3 AND a.active WHERE g.scope_type=$1 AND g.scope_id=$2 AND g.role_preset='owner'", [input.scope.type, input.scope.id, ancestry[0].id]);
			if (owners.rowCount! <= 1) throw new AppError("last_owner", 409, "A scope must retain an active owner");
			if (input.scope.type !== "instance") {
				const replacement = owners.rows.find((row) => row.user_id !== input.userId).user_id;
				await db.query(`UPDATE payloadbay.${input.scope.type} SET owner_user_id=$1 WHERE id=$2 AND owner_user_id=$3`, [replacement, input.scope.id, input.userId]);
			}
		}

		const result = await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,scope_type,scope_id) DO UPDATE SET role_preset=EXCLUDED.role_preset,permissions=EXCLUDED.permissions,version=payloadbay.grant_record.version+1 RETURNING id,version", [input.userId, input.scope.type, input.scope.id, input.role, input.permissions]);
		await db.query("INSERT INTO payloadbay.audit(actor,operation,scope_type,scope_id,redacted_diff) VALUES($1,'membership.changed',$2,$3,$4)", [actor.userId, input.scope.type, input.scope.id, JSON.stringify({ userId: input.userId, role: input.role, permissions: input.permissions })]);

		return result.rows[0] as { id: string; version: number };
	});
}

/**
 * On a hosted instance organizations are strangers to each other, so nobody is added to one without accepting an invitation.
 * Someone who already has access inside the organization can get more, and whoever removed a person can undo that for a while.
 */
async function requireKnownMember(db: PoolClient, actor: Actor, ancestry: ScopeRef[], input: { scope: ScopeRef; userId: string }) {
	const organization = ancestry.find((scope) => scope.type === "organization");
	if (!organization || instanceCascades() || input.userId === actor.userId) return;
	const known = await db.query(
		`SELECT 1 FROM payloadbay.grant_record g
LEFT JOIN payloadbay.project p ON g.scope_type='project' AND p.id=g.scope_id
LEFT JOIN payloadbay.workspace w ON w.id=COALESCE(p.workspace_id,CASE WHEN g.scope_type='workspace' THEN g.scope_id END)
WHERE g.user_id=$1 AND ((g.scope_type='organization' AND g.scope_id=$2) OR w.organization_id=$2)
UNION ALL
SELECT 1 FROM payloadbay.audit WHERE operation='membership.removed' AND actor=$3 AND scope_type=$4 AND scope_id=$5 AND redacted_diff->>'userId'=$1 AND created_at>clock_timestamp()-interval '15 minutes'
LIMIT 1`,
		[input.userId, organization.id, actor.userId, input.scope.type, input.scope.id],
	);
	if (!known.rowCount) throw new AppError("invitation_required", 409, "Invite this person first. They join when they accept.");
}

const roleRank: Record<string, number> = {
	owner: 4,
	admin: 3,
	operator: 2,
	viewer: 1,
	custom: 0,
};

/**
 * Removes a person's direct access to a scope. Members need `members.manage`; anyone may remove their own direct
 * access ("leave"). Owners can only be removed by someone who may transfer ownership, and never the last owner.
 * Access inherited from a parent scope stays; at the instance this removes the instance role, not admission.
 */
export async function removeMember(pool: Pool, actor: Actor, input: { scope: ScopeRef; userId: string; expectedVersion: number | null }) {
	return transaction(pool, async (db) => {
		await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["grant:" + input.scope.type + ":" + input.scope.id]);
		const leaving = input.userId === actor.userId;
		if (leaving) {
			// Leaving needs a signed-in person; an API key cannot take its own user out of a scope.
			if (actor.token) throw new AppError("forbidden", 403, "Leave a scope from the dashboard");
			await actorPermissions(db, actor, input.scope);
		} else await requirePermission(db, actor, input.scope, "members.manage");
		if (process.env.IS_PREVIEW === "true" && input.scope.type === "instance") {
			const demo = await db.query('SELECT 1 FROM auth."user" WHERE id=$1 AND email=$2', [input.userId, previewReviewerEmail]);
			if (demo.rowCount) throw new AppError("preview_identity_protected", 403, "Preview reviewer access cannot be removed");
		}

		const existing = (await db.query("SELECT id,role_preset,permissions,version FROM payloadbay.grant_record WHERE user_id=$1 AND scope_type=$2 AND scope_id=$3 FOR UPDATE", [input.userId, input.scope.type, input.scope.id])).rows[0];
		if (!existing) throw new AppError("not_found", 404, "This person has no direct access here");
		if (input.expectedVersion !== null && existing.version !== input.expectedVersion) throw new AppError("version_conflict", 409, "Membership changed; reload and try again");
		const ancestry = await scopeAncestry(db, input.scope);
		const owner = input.scope.type === "instance" ? null : (await db.query(`SELECT owner_user_id FROM payloadbay.${input.scope.type} WHERE id=$1`, [input.scope.id])).rows[0]?.owner_user_id;
		if (existing.role_preset === "owner" || owner === input.userId) {
			if (!leaving) await requirePermission(db, actor, input.scope, "ownership.transfer");
			const owners = (await db.query("SELECT g.user_id FROM payloadbay.grant_record g JOIN payloadbay.admission a ON a.user_id=g.user_id AND a.installation_id=$3 AND a.active WHERE g.scope_type=$1 AND g.scope_id=$2 AND g.role_preset='owner' AND g.user_id<>$4 ORDER BY g.user_id", [input.scope.type, input.scope.id, ancestry[0].id, input.userId])).rows;
			if (!owners.length) throw new AppError("last_owner", 409, "Make someone else an owner first; a scope must keep an owner");
			if (owner === input.userId) await db.query(`UPDATE payloadbay.${input.scope.type} SET owner_user_id=$1 WHERE id=$2 AND owner_user_id=$3`, [owners[0].user_id, input.scope.id, input.userId]);
		}

		await db.query("DELETE FROM payloadbay.grant_record WHERE id=$1", [existing.id]);
		await db.query("INSERT INTO payloadbay.audit(actor,operation,scope_type,scope_id,redacted_diff) VALUES($1,'membership.removed',$2,$3,$4)", [
			actor.userId,
			input.scope.type,
			input.scope.id,
			JSON.stringify({
				userId: input.userId,
				role: existing.role_preset,
				permissions: existing.permissions,
				left: leaving,
			}),
		]);

		return { removed: true, role: existing.role_preset as string, permissions: existing.permissions as Permission[] };
	});
}

/**
 * Lists the people with access to a scope. Anyone who can see the scope can see who else works in it; changing
 * access still needs `members.manage`. Instance listings never enumerate people holding no instance grant in hosted
 * mode; those are customers.
 */
export async function listMembers(pool: Pool, actor: Actor, scope: ScopeRef) {
	await requirePermission(pool, actor, scope, "metadata.read");
	const ancestry = await scopeAncestry(pool, scope);
	const cascade = instanceCascades();
	const authorizedAncestry = cascade ? ancestry : await dataAncestry(pool, scope);
	const parents = authorizedAncestry.slice(0, -1);
	const members = (
		await pool.query(
			`
SELECT u.id AS user_id,u.name,u.email,COALESCE(g.role_preset,$4) AS role_preset,
       COALESCE(g.permissions,ARRAY[]::text[]) AS permissions,g.version
FROM payloadbay.admission a JOIN auth."user" u ON u.id=a.user_id
LEFT JOIN payloadbay.grant_record g ON g.user_id=u.id AND g.scope_type=$1 AND g.scope_id=$2
WHERE a.installation_id=$3 AND a.active
  AND (($1='instance' AND ($6::boolean OR g.user_id IS NOT NULL)) OR ($1<>'instance' AND EXISTS (
    SELECT 1 FROM payloadbay.grant_record inherited,
      jsonb_to_recordset($5::jsonb) AS parent(type text,id uuid)
    WHERE inherited.user_id=u.id AND inherited.scope_type=parent.type AND inherited.scope_id=parent.id
  )))
ORDER BY u.name,u.id LIMIT 200`,
			[scope.type, scope.id, ancestry[0].id, scope.type === "instance" ? "member" : "inherited", JSON.stringify(authorizedAncestry), cascade],
		)
	).rows;

	for (const member of members) {
		const grants = (await pool.query("SELECT scope_type,scope_id,role_preset,permissions FROM payloadbay.grant_record WHERE user_id=$1", [member.user_id])).rows;
		const inherited = grants.filter((row) => parents.some((parent) => parent.type === row.scope_type && parent.id === row.scope_id));
		member.inherited_permissions = [
			...effectivePermissions(
				inherited.map((row) => ({ scopeType: row.scope_type, scopeId: row.scope_id, permissions: row.permissions })),
				parents,
			),
		];
		// The strongest grant a parent gives, so the list can say "Owner, set in Acme" instead of only "Inherited".
		const strongest = inherited.sort((a, b) => (roleRank[b.role_preset] ?? 0) - (roleRank[a.role_preset] ?? 0))[0];
		member.inherited_role = strongest?.role_preset ?? null;
		member.inherited_from = strongest ? { type: strongest.scope_type, id: strongest.scope_id } : null;
	}

	return members;
}

/** The signed-in person's own direct grants with scope names, for the account page. */
export async function listOwnAccess(pool: Pool, actor: Actor) {
	if (actor.token) throw new AppError("forbidden", 403, "Read your access from the dashboard");
	const rows = (
		await pool.query(
			`
SELECT g.scope_type,g.scope_id,g.role_preset,g.version,
       COALESCE(o.name,w.name,p.name) AS name,
       COALESCE(w.organization_id,pw.organization_id) AS organization_id,
       p.workspace_id
FROM payloadbay.grant_record g
JOIN payloadbay.admission a ON a.user_id=g.user_id AND a.active
LEFT JOIN payloadbay.organization o ON g.scope_type='organization' AND o.id=g.scope_id AND o.archived_at IS NULL
LEFT JOIN payloadbay.workspace w ON g.scope_type='workspace' AND w.id=g.scope_id AND w.archived_at IS NULL
LEFT JOIN payloadbay.project p ON g.scope_type='project' AND p.id=g.scope_id AND p.archived_at IS NULL
LEFT JOIN payloadbay.workspace pw ON pw.id=p.workspace_id
WHERE g.user_id=$1 AND (g.scope_type='instance' OR COALESCE(o.id,w.id,p.id) IS NOT NULL)
ORDER BY CASE g.scope_type WHEN 'instance' THEN 0 WHEN 'organization' THEN 1 WHEN 'workspace' THEN 2 ELSE 3 END,name
LIMIT 200`,
			[actor.userId],
		)
	).rows;

	return rows.map((row) => ({
		scope: { type: row.scope_type as ScopeRef["type"], id: String(row.scope_id) },
		name: row.scope_type === "instance" ? null : (row.name as string),
		organizationId: row.organization_id ? String(row.organization_id) : null,
		workspaceId: row.workspace_id ? String(row.workspace_id) : null,
		role: row.role_preset as string,
		version: row.version as number,
	}));
}
