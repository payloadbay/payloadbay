import type { Pool, PoolClient } from "pg";
import { AppError } from "../../contracts/src/errors.ts";
import type { AccountDeletionCheck } from "../../contracts/src/account.ts";
import type { Actor, ScopeRef } from "./authorization.ts";
import { revokeCreatorCredentials } from "./crane.ts";
import { transaction } from "./db.ts";
import { previewReviewerEmail } from "./preview.ts";
import { decryptPrivate, encryptPrivate } from "./private-crypto.ts";

type Db = Pool | PoolClient;

/** The same limit as for connecting a sign-in provider. */
const freshSignInMs = 10 * 60_000;

const maxAttempts = 5;

/** What an invitation shows instead of the address once the account behind it is gone. */
const deletedEmail = "deleted-user";

class ScopesChanged extends Error {}

function signedInRecently(signedInAt: Date | null) {
	return signedInAt !== null && Date.now() - signedInAt.getTime() <= freshSignInMs;
}

async function ownAccount(db: Db, actor: Actor) {
	if (actor.token) throw new AppError("forbidden", 403, "Delete your account from the dashboard");
	const row = (await db.query('SELECT a.installation_id,u.email FROM payloadbay.admission a JOIN auth."user" u ON u.id=a.user_id WHERE a.user_id=$1 AND a.active', [actor.userId])).rows[0];
	if (!row) throw new AppError("unauthenticated", 401, "Authentication required");

	return { installationId: row.installation_id as string, email: row.email as string };
}

/** The instance or an organization the person is the only active owner of; without them nobody could manage it. */
async function ownerlessWithout(db: Db, userId: string, installationId: string) {
	const rows = (
		await db.query(
			`SELECT s.type,s.id,s.name FROM (
 SELECT 'instance' AS type,i.id,NULL::text AS name,NULL::text AS owner_user_id,i.id AS installation_id FROM payloadbay.installation i WHERE i.id=$2
 UNION ALL SELECT 'organization',o.id,o.name,o.owner_user_id,o.installation_id FROM payloadbay.organization o WHERE o.installation_id=$2 AND o.archived_at IS NULL
) s
WHERE (s.owner_user_id=$1 OR EXISTS(SELECT 1 FROM payloadbay.grant_record g WHERE g.user_id=$1 AND g.scope_type=s.type AND g.scope_id=s.id AND g.role_preset='owner'))
 AND NOT EXISTS(SELECT 1 FROM payloadbay.grant_record g JOIN payloadbay.admission a ON a.user_id=g.user_id AND a.installation_id=s.installation_id AND a.active WHERE g.user_id<>$1 AND g.scope_type=s.type AND g.scope_id=s.id AND g.role_preset='owner')
ORDER BY s.type,s.name,s.id`,
			[userId, installationId],
		)
	).rows;

	return rows.map((row) => ({ type: row.type as "instance" | "organization", id: String(row.id), name: row.name as string | null }));
}

/** Everything the dialog has to say before the person decides: what blocks the deletion and what stops working with it. */
export async function accountDeletionCheck(pool: Pool, actor: Actor, signedInAt: Date | null): Promise<AccountDeletionCheck> {
	const { installationId } = await ownAccount(pool, actor);
	const blockedBy = await ownerlessWithout(pool, actor.userId, installationId);
	const apiKeys = (
		await pool.query(
			`SELECT t.id,t.name,t.scope_type,t.scope_id,COALESCE(o.name,w.name,p.name) AS scope_name FROM payloadbay.api_token t
LEFT JOIN payloadbay.organization o ON t.scope_type='organization' AND o.id=t.scope_id
LEFT JOIN payloadbay.workspace w ON t.scope_type='workspace' AND w.id=t.scope_id
LEFT JOIN payloadbay.project p ON t.scope_type='project' AND p.id=t.scope_id
WHERE t.user_id=$1 AND NOT t.personal AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp() AND COALESCE(o.id,w.id,p.id) IS NOT NULL AND COALESCE(o.archived_at,w.archived_at,p.archived_at) IS NULL
ORDER BY t.name,t.id LIMIT 200`,
			[actor.userId],
		)
	).rows;
	const cranes = (await pool.query("SELECT c.id,c.name,c.project_id,p.name AS project_name FROM payloadbay.runner_credential c JOIN payloadbay.project p ON p.id=c.project_id WHERE c.created_by=$1 AND c.revoked_at IS NULL AND p.archived_at IS NULL ORDER BY p.name,c.name,c.id LIMIT 200", [actor.userId])).rows;

	return {
		signedInRecently: signedInRecently(signedInAt),
		blockedBy,
		apiKeys: apiKeys.map((row) => ({ id: row.id, name: row.name, scope: { type: row.scope_type, id: row.scope_id, name: row.scope_name } })),
		cranes: cranes.map((row) => ({ id: row.id, name: row.name, project: { id: row.project_id, name: row.project_name } })),
	};
}

/** Every place whose ownership or membership the deletion touches, in the order membership commands lock them. */
async function heldScopes(db: PoolClient, userId: string) {
	const rows = (
		await db.query(
			`SELECT scope_type AS type,scope_id::text AS id FROM payloadbay.grant_record WHERE user_id=$1
UNION SELECT 'organization',id::text FROM payloadbay.organization WHERE owner_user_id=$1
UNION SELECT 'workspace',id::text FROM payloadbay.workspace WHERE owner_user_id=$1
UNION SELECT 'project',id::text FROM payloadbay.project WHERE owner_user_id=$1
UNION SELECT 'organization',organization_id::text FROM payloadbay.workspace WHERE owner_user_id=$1
UNION SELECT 'workspace',workspace_id::text FROM payloadbay.project WHERE owner_user_id=$1
UNION SELECT 'organization',w.organization_id::text FROM payloadbay.project p JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE p.owner_user_id=$1`,
			[userId],
		)
	).rows as ScopeRef[];

	return rows.map((row) => row.type + ":" + row.id).sort((a, b) => a.replace(":", "").localeCompare(b.replace(":", "")));
}

/**
 * Hands recorded ownership to another active owner of the place, or else of the nearest parent. An archived place
 * without any other owner keeps the opaque ID; restoring it is an operator's task anyway.
 */
async function reassignOwnership(db: PoolClient, userId: string) {
	const owner = (type: string, id: string) => `(SELECT g.user_id FROM payloadbay.grant_record g JOIN payloadbay.admission a ON a.user_id=g.user_id AND a.active WHERE g.scope_type='${type}' AND g.scope_id=${id} AND g.role_preset='owner' AND g.user_id<>$1 ORDER BY g.user_id LIMIT 1)`;

	await db.query(`UPDATE payloadbay.organization o SET owner_user_id=COALESCE(${owner("organization", "o.id")},o.owner_user_id) WHERE o.owner_user_id=$1`, [userId]);
	await db.query(`UPDATE payloadbay.workspace w SET owner_user_id=COALESCE(${owner("workspace", "w.id")},${owner("organization", "w.organization_id")},w.owner_user_id) WHERE w.owner_user_id=$1`, [userId]);
	await db.query(`UPDATE payloadbay.project p SET owner_user_id=COALESCE(${owner("project", "p.id")},${owner("workspace", "p.workspace_id")},(SELECT ${owner("organization", "w.organization_id")} FROM payloadbay.workspace w WHERE w.id=p.workspace_id),p.owner_user_id) WHERE p.owner_user_id=$1`, [userId]);
}

/**
 * Finished mail jobs keep an encrypted copy of the address they were sent to. A job names its recipient only inside
 * that copy, so expired sign-in codes are emptied for everyone (they are useless by then) and only the few live ones
 * are opened to find this person's.
 */
async function forgetCodeMails(pool: Pool, email: string, encryptionKey: string) {
	const empty = encryptPrivate({}, encryptionKey);
	for (;;) {
		const emptied = await pool.query("UPDATE payloadbay.platform_job SET encrypted_payload=$1 WHERE id IN (SELECT id FROM payloadbay.platform_job WHERE kind='otp_mail' AND state NOT IN ('queued','running') AND expiry<=clock_timestamp() AND octet_length(encrypted_payload)>$2 ORDER BY id LIMIT 2000 FOR UPDATE SKIP LOCKED)", [empty, empty.length]);
		if (emptied.rowCount! < 2000) break;
	}

	const live = (await pool.query("SELECT id,encrypted_payload FROM payloadbay.platform_job WHERE kind='otp_mail' AND octet_length(encrypted_payload)>$1 ORDER BY created_at DESC LIMIT 5000", [empty.length])).rows;
	const own = live.filter((job) => {
		try {
			return decryptPrivate<{ email?: string }>(job.encrypted_payload, encryptionKey).email?.toLowerCase() === email.toLowerCase();
		} catch {
			return false;
		}
	});
	if (own.length) await pool.query("UPDATE payloadbay.platform_job SET encrypted_payload=$1 WHERE id=ANY($2::uuid[])", [empty, own.map((job) => job.id)]);
}

/**
 * Deletes the signed-in person's account at once. The sign-in identity, every way to sign in, sessions, memberships,
 * notification settings and keys go; what the person made stays and refers to an opaque ID that no longer has a name.
 * The admission row stays inactive for that ID, so the same address can register again as a new person.
 */
export async function deleteAccount(pool: Pool, actor: Actor, input: { signedInAt: Date | null; encryptionKey: string }) {
	const { email } = await ownAccount(pool, actor);
	if (process.env.IS_PREVIEW === "true" && email === previewReviewerEmail) throw new AppError("preview_identity_protected", 403, "The preview reviewer account cannot be deleted");
	if (!signedInRecently(input.signedInAt)) throw new AppError("fresh_sign_in_required", 403, "Sign in again before deleting your account");

	for (let attempt = 1; ; attempt++) {
		try {
			await transaction(pool, (db) => removeAccount(db, actor, input.encryptionKey));
			break;
		} catch (error) {
			// A deadlock means another command touched the same places in between, which is the same case.
			if (!(error instanceof ScopesChanged) && (error as { code?: string }).code !== "40P01") throw error;
			if (attempt === maxAttempts) throw new AppError("account_changed", 409, "Your access changed meanwhile; try again");
		}
	}

	// The account is gone at this point. Leftover encrypted mail copies must not turn that into an error.
	await forgetCodeMails(pool, email, input.encryptionKey).catch(() => console.error("Sign-in mail cleanup failed"));
}

async function removeAccount(db: PoolClient, actor: Actor, encryptionKey: string) {
	const userId = actor.userId;
	const { installationId, email } = await ownAccount(db, actor);

	// Locks follow the order of accepting an invitation: invitations, then scopes, then the admission.
	const invitations = (await db.query("SELECT id,scope_type,scope_id,state FROM payloadbay.invitation WHERE created_by=$1 OR lower(email)=lower($2) ORDER BY id FOR UPDATE", [userId, email])).rows;
	const scopes = await heldScopes(db, userId);
	for (const scope of scopes) await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["grant:" + scope]);
	const admission = await db.query("SELECT 1 FROM payloadbay.admission WHERE installation_id=$1 AND user_id=$2 AND active FOR UPDATE", [installationId, userId]);
	if (!admission.rowCount) throw new AppError("unauthenticated", 401, "Authentication required");
	// From here on nobody can give this person a new place. One that appeared before the lock starts the deletion over.
	const current = await heldScopes(db, userId);
	if (current.some((scope) => !scopes.includes(scope))) throw new ScopesChanged();

	const blockedBy = await ownerlessWithout(db, userId, installationId);
	if (blockedBy.length) {
		const names = blockedBy.map((scope) => scope.name ?? "this Payload Bay instance").join(", ");
		throw new AppError("last_owner", 409, `Make someone else an owner first: you are the only owner of ${names}`);
	}

	const audit = (operation: string, scope: ScopeRef, resourceId: string | null, diff: Record<string, unknown> = {}) => db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,$2,$3,$4,$5,$6)", [userId, scope.type, scope.id, operation, resourceId, JSON.stringify(diff)]);

	await reassignOwnership(db, userId);

	// Grants go before passkeys: the database refuses to remove a required passkey while a grant depends on it.
	const grants = (await db.query("DELETE FROM payloadbay.grant_record WHERE user_id=$1 RETURNING scope_type,scope_id,role_preset,permissions", [userId])).rows;
	for (const grant of grants)
		await audit("membership.removed", { type: grant.scope_type, id: grant.scope_id }, null, {
			userId,
			role: grant.role_preset,
			permissions: grant.permissions,
			left: true,
			accountDeleted: true,
		});

	const keys = (await db.query("UPDATE payloadbay.api_token SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL RETURNING id,scope_type,scope_id,personal", [userId])).rows;
	for (const key of keys) if (!key.personal) await audit("token.revoked", { type: key.scope_type, id: key.scope_id }, key.id);
	await db.query("UPDATE payloadbay.api_token SET name='Deleted key' WHERE user_id=$1 AND personal", [userId]);
	await revokeCreatorCredentials(db, actor);

	// An invitation only works while its sender may manage members, so the open ones this person sent are dead as well.
	for (const invitation of invitations) if (invitation.state === "pending") await audit("invitation.cancelled", { type: invitation.scope_type, id: invitation.scope_id }, invitation.id);
	const ids = invitations.map((invitation) => invitation.id as string);
	await db.query("UPDATE payloadbay.invitation SET state=CASE WHEN state='pending' THEN 'cancelled' ELSE state END,email=CASE WHEN lower(email)=lower($2) THEN $3 ELSE email END WHERE id=ANY($1::uuid[])", [ids, email, deletedEmail]);
	// Invitation mails hold the recipient's address and the sender's name; an emptied one that is still queued expires unsent.
	await db.query("UPDATE payloadbay.platform_job SET encrypted_payload=$2 WHERE kind='invitation_mail' AND split_part(job_key,':',2)=ANY($1::text[])", [ids, encryptPrivate({}, encryptionKey)]);

	await db.query("DELETE FROM payloadbay.notification_subscription WHERE user_id=$1", [userId]);
	await db.query("DELETE FROM payloadbay.notification_recipient_state WHERE user_id=$1", [userId]);
	await db.query("DELETE FROM payloadbay.customer_onboarding WHERE user_id=$1", [userId]);
	await db.query("UPDATE payloadbay.admission SET active=false WHERE installation_id=$1 AND user_id=$2", [installationId, userId]);
	await audit("account.deleted", { type: "instance", id: installationId }, userId);

	// Open codes and unfinished provider or passkey steps name the address or the ID in their key or value.
	await db.query("DELETE FROM auth.verification WHERE identifier='sign-in-otp-'||lower($1) OR strpos(lower(value),lower($2))>0 OR strpos(value,$3)>0", [email, JSON.stringify(email), JSON.stringify(userId)]);
	for (const table of ["session", "account", "passkey"]) await db.query(`DELETE FROM auth.${table} WHERE "userId"=$1`, [userId]);
	await db.query('DELETE FROM auth."user" WHERE id=$1', [userId]);
}
