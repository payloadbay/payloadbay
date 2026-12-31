import { randomBytes, createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db.ts";
import { requireGrantEdition } from "./ee/licensing.ts";
import { instanceCascades, requirePermission, scopeAncestry } from "./membership.ts";
import { assertGrantSubset, type Actor, type ScopeRef } from "./authorization.ts";
import { permissions as allPermissions, type Permission } from "../../contracts/src/permissions.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { snapshotNotificationChannel } from "./email-settings.ts";
import { encryptPrivate } from "./private-crypto.ts";
import type { createAuth } from "./auth-runtime.ts";

type InvitationGrant = { scope: ScopeRef; role: "owner" | "admin" | "operator" | "viewer" | "custom"; permissions: Permission[] };

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

/** The display name of an organization, workspace or project, so an invitee can tell which invitation this is. */
async function scopeDisplayName(db: Pool | PoolClient, scope: ScopeRef): Promise<string | null> {
	if (scope.type !== "organization" && scope.type !== "workspace" && scope.type !== "project") return null;
	const row = (await db.query(`SELECT name FROM payloadbay.${scope.type} WHERE id::text=$1`, [scope.id])).rows[0];

	return row?.name ?? null;
}

async function userDisplayName(db: Pool | PoolClient, userId: string | null | undefined): Promise<string | null> {
	if (!userId) return null;
	const row = (await db.query('SELECT name,email FROM auth."user" WHERE id=$1', [userId])).rows[0];

	return row?.name || row?.email || null;
}

async function authorizeAdmission(db: Pool | PoolClient, actor: Actor, ancestry: ScopeRef[], userId?: string) {
	if (userId) {
		const admission = (await db.query("SELECT active FROM payloadbay.admission WHERE installation_id=$1 AND user_id=$2", [ancestry[0].id, userId])).rows[0];
		if (admission?.active === false) throw new AppError("inactive_admission", 403, "Instance access must be restored by an operator before inviting this person");
		if (admission?.active) return true;
	}

	const organization = ancestry.find((scope) => scope.type === "organization");
	await requirePermission(db, actor, organization ?? ancestry[0], "members.admit");

	return false;
}

/**
 * Invitations send email to addresses that never asked for it. An organization with a plan shares the sender address with
 * everybody else on the instance, so it can send only so many a day. Installations without plans have no limit.
 */
const invitationsPerDay = { sender: 50, recipient: 5 };

async function limitInvitations(db: PoolClient, actor: Actor, ancestry: ScopeRef[], email: string) {
	const organization = ancestry.find((scope) => scope.type === "organization");
	if (!organization || !(await db.query("SELECT 1 FROM payloadbay.organization_policy WHERE organization_id=$1 AND plan IS NOT NULL", [organization.id])).rowCount) return;
	await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["invitations:" + actor.userId]);
	const sent = (
		await db.query(
			`SELECT count(*) FILTER (WHERE a.actor=$1)::int AS sender,count(*) FILTER (WHERE i.email=$2)::int AS recipient
			FROM payloadbay.audit a LEFT JOIN payloadbay.invitation i ON i.id::text=a.resource_id
			WHERE a.operation IN ('invitation.created','invitation.resent') AND a.created_at>clock_timestamp()-interval '1 day'`,
			[actor.userId, email],
		)
	).rows[0];
	if (sent.sender >= invitationsPerDay.sender) throw new AppError("invitation_limit", 429, "You sent a lot of invitations today. Try again tomorrow");
	if (sent.recipient >= invitationsPerDay.recipient) throw new AppError("invitation_limit", 429, "This address already got several invitations today. Try again tomorrow");
}

/** Queues the invitation email and returns the link, which the inviter may also share directly. */
async function queueInvitationMail(
	db: PoolClient,
	input: {
		id: string;
		expiresAt: Date;
		email: string;
		scope: ScopeRef;
		grants: InvitationGrant[];
		token: string;
		actor: Actor;
		encryptionKey: string;
		publicUrl: string;
		resent?: boolean;
	},
) {
	const broadest = input.grants.find((grant) => grant.scope.type === input.scope.type && grant.scope.id === input.scope.id) ?? input.grants[0];
	const url = new URL("/invitations/" + input.token, input.publicUrl).href;
	const payload = {
		email: input.email,
		invitationId: input.id,
		scopeName: await scopeDisplayName(db, input.scope),
		inviterName: await userDisplayName(db, input.actor.userId),
		role: broadest?.role ?? null,
		url,
		channelSnapshot: await snapshotNotificationChannel(db, "smtp", input.publicUrl),
	};
	const job = (await db.query("INSERT INTO payloadbay.platform_job(kind,encrypted_payload,job_key,expiry,claim_deadline_at) VALUES('invitation_mail',$1,$2,$3,clock_timestamp()+interval '30 seconds') RETURNING id,generation", [encryptPrivate(payload, input.encryptionKey), input.resent ? "invitation:" + input.id + ":" + digest(input.token).slice(0, 16) : "invitation:" + input.id, input.expiresAt])).rows[0];
	await db.query("SELECT payloadbay.enqueue('platform_job',$1::json,clock_timestamp(),$2,20::smallint)", [JSON.stringify({ jobId: job.id, generation: job.generation }), `platform:${job.id}:${job.generation}`]);

	return url;
}

export async function createInvitation(pool: Pool, actor: Actor, input: { scope: ScopeRef; email: string; grants: InvitationGrant[] }, identity: ReturnType<typeof createAuth>, encryptionKey: string, publicUrl: string) {
	const email = input.email.trim().toLowerCase();
	const ancestry = await scopeAncestry(pool, input.scope);
	await requirePermission(pool, actor, input.scope, "members.manage");
	for (const grant of input.grants) {
		if (!(await scopeAncestry(pool, grant.scope)).some((parent) => parent.type === input.scope.type && parent.id === input.scope.id)) throw new AppError("invalid_scope", 400, "Invited access must belong to this scope");
		const held = await requirePermission(pool, actor, grant.scope, "members.manage");
		assertGrantSubset(held, grant.permissions);
		if (grant.role === "owner") {
			await requirePermission(pool, actor, grant.scope, "ownership.transfer");
			if (allPermissions.some((permission) => !grant.permissions.includes(permission))) throw new AppError("owner_permissions", 400, "Owner requires all permissions");
		}

		await requireGrantEdition(pool, grant);
	}

	let user = (await pool.query('SELECT id FROM auth."user" WHERE lower(email)=$1', [email])).rows[0];
	const admitted = await authorizeAdmission(pool, actor, ancestry, user?.id);
	if (!user) {
		try {
			user = (await identity.api.createUser({ body: { email, name: email.split("@")[0] } })).user;
		} catch (cause) {
			user = (await pool.query('SELECT id FROM auth."user" WHERE lower(email)=$1', [email])).rows[0];
			if (!user) throw cause;
		}
	}

	const token = randomBytes(32).toString("base64url");

	return transaction(pool, async (db) => {
		await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["invitation:" + ancestry[0].id + ":" + email]);
		for (const grant of input.grants) {
			const held = await requirePermission(db, actor, grant.scope, "members.manage");
			assertGrantSubset(held, grant.permissions);
			if ((await db.query("SELECT 1 FROM payloadbay.grant_record WHERE user_id=$1 AND scope_type=$2 AND scope_id=$3", [user.id, grant.scope.type, grant.scope.id])).rowCount) throw new AppError("already_member", 409, "This person already has direct access to one of the selected scopes");
		}

		const pending = await db.query("SELECT 1 FROM payloadbay.invitation WHERE installation_id=$1 AND email=$2 AND state='pending' AND expires_at>clock_timestamp() AND scope_type=$3 AND scope_id=$4", [ancestry[0].id, email, input.scope.type, input.scope.id]);
		if (pending.rowCount) throw new AppError("invitation_pending", 409, "An invitation is already pending for this email and scope");
		await limitInvitations(db, actor, ancestry, email);
		if (!admitted) {
			await authorizeAdmission(db, actor, ancestry, user.id);
			await db.query("INSERT INTO payloadbay.admission(installation_id,user_id,active) VALUES($1,$2,true) ON CONFLICT(installation_id,user_id) DO NOTHING", [ancestry[0].id, user.id]);
			const current = await db.query("SELECT 1 FROM payloadbay.admission WHERE installation_id=$1 AND user_id=$2 AND active FOR SHARE", [ancestry[0].id, user.id]);
			if (!current.rowCount) throw new AppError("inactive_admission", 403, "Instance access is not active");
		}

		// An expired invitation for the same address and scope is replaced by the new one.
		await db.query("UPDATE payloadbay.invitation SET state='cancelled' WHERE installation_id=$1 AND email=$2 AND state='pending' AND expires_at<=clock_timestamp() AND scope_type=$3 AND scope_id=$4", [ancestry[0].id, email, input.scope.type, input.scope.id]);
		const invitation = (await db.query("INSERT INTO payloadbay.invitation(installation_id,scope_type,scope_id,email,token_digest,grants,created_by,newly_admitted) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,expires_at", [ancestry[0].id, input.scope.type, input.scope.id, email, digest(token), JSON.stringify(input.grants), actor.userId, !admitted])).rows[0];
		const url = await queueInvitationMail(db, {
			id: invitation.id,
			expiresAt: invitation.expires_at,
			email,
			scope: input.scope,
			grants: input.grants,
			token,
			actor,
			encryptionKey,
			publicUrl,
		});
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,$2,$3,'invitation.created',$4)", [actor.userId, input.scope.type, input.scope.id, invitation.id]);

		return {
			id: invitation.id,
			email,
			state: "pending",
			expiresAt: invitation.expires_at,
			url,
		};
	});
}

export async function listInvitations(pool: Pool, actor: Actor, scope: ScopeRef) {
	await requirePermission(pool, actor, scope, "members.manage");
	const ancestry = await scopeAncestry(pool, scope);

	// Expired invitations stay listed for 30 days so they can be resent instead of silently vanishing.
	return (await pool.query("SELECT id,email,grants,expires_at,state,expires_at<=clock_timestamp() AS expired FROM payloadbay.invitation WHERE installation_id=$3 AND state='pending' AND expires_at>clock_timestamp()-interval '30 days' AND ((scope_type=$1 AND scope_id=$2) OR ($1<>'instance' AND grants @> $4::jsonb) OR ($1='instance' AND $5::boolean)) ORDER BY created_at DESC LIMIT 200", [scope.type, scope.id, ancestry[0].id, JSON.stringify([{ scope }]), instanceCascades()])).rows;
}

export type ClosedInvitationReason = "expired" | "cancelled" | "accepted";

/**
 * What the holder of an invitation link may see. A pending invitation shows its places, roles and who sent it.
 * A known link that can no longer be used says why (expired, cancelled or accepted) so the page can explain it;
 * only an accepted one names its places again, so the person can open them. Unknown links stay a plain 404.
 */
export async function invitationDetails(pool: Pool, token: string) {
	if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new AppError("not_found", 404, "Invitation unavailable");
	const row = (await pool.query("SELECT email,state,expires_at,grants,created_by FROM payloadbay.invitation WHERE token_digest=$1", [digest(token)])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Invitation unavailable");

	const named = async () => Promise.all((row.grants as InvitationGrant[]).map(async (grant) => ({ scope: { ...grant.scope, name: await scopeDisplayName(pool, grant.scope) }, role: grant.role })));

	const expired = row.state === "pending" && new Date(row.expires_at).getTime() <= Date.now();

	if (row.state !== "pending" || expired) {
		const reason: ClosedInvitationReason = row.state === "accepted" ? "accepted" : row.state === "cancelled" ? "cancelled" : "expired";

		return {
			state: reason,
			expiresAt: row.expires_at,
			grants: reason === "accepted" ? await named() : [],
		};
	}

	// The token holder may see whom the invitation is from and the names of the places it opens, nothing else.
	return {
		state: "pending" as const,
		email: row.email,
		expiresAt: row.expires_at,
		grants: await named(),
		invitedBy: await userDisplayName(pool, row.created_by),
	};
}

export async function acceptInvitation(pool: Pool, actor: Actor, token: string) {
	if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new AppError("not_found", 404, "Invitation unavailable");

	return transaction(pool, async (db) => {
		const row = (await db.query("SELECT * FROM payloadbay.invitation WHERE token_digest=$1 AND state='pending' AND expires_at>clock_timestamp() FOR UPDATE", [digest(token)])).rows[0];
		const user = (await db.query('SELECT email,"emailVerified" FROM auth."user" WHERE id=$1', [actor.userId])).rows[0];
		if (!row || !user?.emailVerified || user.email.toLowerCase() !== row.email) throw new AppError("invitation_identity", 403, "Sign in with the email address that received this invitation");
		await requirePermission(db, { userId: row.created_by }, { type: row.scope_type, id: row.scope_id }, "members.manage");
		const admission = await db.query("SELECT 1 FROM payloadbay.admission WHERE installation_id=$1 AND user_id=$2 AND active FOR SHARE", [row.installation_id, actor.userId]);
		if (!admission.rowCount) throw new AppError("inactive_admission", 403, "Your instance access is not active");
		for (const grant of [...(row.grants as InvitationGrant[])].sort((a, b) => (a.scope.type + a.scope.id).localeCompare(b.scope.type + b.scope.id))) {
			await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["grant:" + grant.scope.type + ":" + grant.scope.id]);
			const held = await requirePermission(db, { userId: row.created_by }, grant.scope, "members.manage");
			assertGrantSubset(held, grant.permissions);
			if (grant.role === "owner") await requirePermission(db, { userId: row.created_by }, grant.scope, "ownership.transfer");
			await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,scope_type,scope_id) DO NOTHING", [actor.userId, grant.scope.type, grant.scope.id, grant.role, grant.permissions]);
		}

		await db.query("UPDATE payloadbay.invitation SET state='accepted',accepted_by=$2 WHERE id=$1", [row.id, actor.userId]);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,$2,$3,'invitation.accepted',$4)", [actor.userId, row.scope_type, row.scope_id, row.id]);

		return { accepted: true };
	});
}

export async function cancelInvitation(pool: Pool, actor: Actor, id: string) {
	return transaction(pool, async (db) => {
		const row = (await db.query("SELECT * FROM payloadbay.invitation WHERE id=$1 FOR UPDATE", [id])).rows[0];
		if (!row) throw new AppError("not_found", 404, "Invitation unavailable");
		await requirePermission(db, actor, { type: row.scope_type, id: row.scope_id }, "members.manage");
		if (row.state !== "pending") throw new AppError("invitation_closed", 409, "Invitation is no longer pending");
		await db.query("UPDATE payloadbay.invitation SET state='cancelled' WHERE id=$1", [id]);
		// The invitation let this person in, so without it they are back to where they were: not admitted, but not blocked either.
		if (row.newly_admitted)
			await db.query(
				"DELETE FROM payloadbay.admission a USING auth.\"user\" u WHERE a.user_id=u.id AND a.active AND NOT EXISTS(SELECT 1 FROM payloadbay.organization o WHERE o.owner_user_id=u.id) AND NOT EXISTS(SELECT 1 FROM payloadbay.workspace w WHERE w.owner_user_id=u.id) AND NOT EXISTS(SELECT 1 FROM payloadbay.project p WHERE p.owner_user_id=u.id) AND a.installation_id=$1 AND lower(u.email)=$2 AND NOT EXISTS(SELECT 1 FROM payloadbay.grant_record g WHERE g.user_id=u.id) AND NOT EXISTS(SELECT 1 FROM payloadbay.invitation i WHERE i.email=$2 AND i.state='pending' AND i.expires_at>clock_timestamp())",
				[row.installation_id, row.email],
			);
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,$2,$3,'invitation.cancelled',$4)", [actor.userId, row.scope_type, row.scope_id, id]);

		return { cancelled: true };
	});
}

/** Sends a pending or expired invitation again with a fresh link and a new seven day expiry; the old link stops working. */
export async function resendInvitation(pool: Pool, actor: Actor, id: string, encryptionKey: string, publicUrl: string) {
	return transaction(pool, async (db) => {
		const row = (await db.query("SELECT * FROM payloadbay.invitation WHERE id=$1 FOR UPDATE", [id])).rows[0];
		if (!row) throw new AppError("not_found", 404, "Invitation unavailable");
		const scope: ScopeRef = { type: row.scope_type, id: row.scope_id };
		await requirePermission(db, actor, scope, "members.manage");
		if (row.state !== "pending") throw new AppError("invitation_closed", 409, "Invitation is no longer pending");
		for (const grant of row.grants as InvitationGrant[]) {
			assertGrantSubset(await requirePermission(db, actor, grant.scope, "members.manage"), grant.permissions);
			await requireGrantEdition(db, grant);
		}

		await limitInvitations(db, actor, await scopeAncestry(db, scope), row.email);
		const token = randomBytes(32).toString("base64url");
		const updated = (await db.query("UPDATE payloadbay.invitation SET token_digest=$2,expires_at=clock_timestamp()+interval '7 days' WHERE id=$1 RETURNING expires_at", [id, digest(token)])).rows[0];
		const url = await queueInvitationMail(db, {
			id,
			expiresAt: updated.expires_at,
			email: row.email,
			scope,
			grants: row.grants,
			token,
			actor,
			encryptionKey,
			publicUrl,
			resent: true,
		});
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES($1,$2,$3,'invitation.resent',$4)", [actor.userId, scope.type, scope.id, id]);

		return {
			id,
			email: row.email as string,
			state: "pending",
			expiresAt: updated.expires_at,
			url,
		};
	});
}
