import test from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { authFixture, identity } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { accountDeletionCheck, deleteAccount } from "../../packages/domain/src/account-deletion.ts";
import { listAudit } from "../../packages/domain/src/audit.ts";
import { rolePermissions } from "../../packages/domain/src/authorization.ts";
import { database } from "../../packages/domain/src/db.ts";
import { listMembers, listOwnAccess, setGrant } from "../../packages/domain/src/membership.ts";
import { provisionCustomerOrganization } from "../../packages/domain/src/onboarding.ts";
import { previewReviewerEmail } from "../../packages/domain/src/preview.ts";
import { decryptPrivate, encryptPrivate } from "../../packages/domain/src/private-crypto.ts";
import { provisionRuntimeLogins } from "../../packages/domain/src/runtime-logins.ts";
import { listSecrets } from "../../packages/domain/src/secrets.ts";
import { authenticateToken, createPersonalToken, createToken, listTokens } from "../../packages/domain/src/tokens.ts";

const encryptionKey = "fixture-encryption-key-32-characters";

const owner = { userId: "fixture-owner" };

const now = () => ({ signedInAt: new Date(), encryptionKey });

const inAnHour = () => new Date(Date.now() + 3_600_000);

async function grant(db: PoolClient, userId: string, type: string, id: string, role: keyof typeof rolePermissions = "owner") {
	await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES($1,$2,$3,$4,$5)", [userId, type, id, role, rolePermissions[role]]);
}

/** The seeded organization belongs to `fixture-owner`; further people are admitted without any access. */
async function people(db: PoolClient, ...others: string[]) {
	const scope = await seedScope(db);
	await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete' WHERE id=$1", [scope.installation]);
	await identity(db, owner.userId);
	await grant(db, owner.userId, "organization", scope.organization);
	for (const other of others) {
		await identity(db, other);
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,$2)", [scope.installation, other]);
	}

	return scope;
}

async function count(db: PoolClient, sql: string, values: unknown[]) {
	return Number((await db.query("SELECT count(*) AS count FROM " + sql, values)).rows[0].count);
}

async function invite(db: PoolClient, scope: { installation: string; organization: string }, email: string, createdBy: string, state = "pending") {
	const id = (await db.query("INSERT INTO payloadbay.invitation(installation_id,scope_type,scope_id,email,token_digest,grants,created_by,state) VALUES($1,'organization',$2,$3,gen_random_uuid()::text,'[]',$4,$5) RETURNING id", [scope.installation, scope.organization, email, createdBy, state])).rows[0].id as string;
	await db.query("INSERT INTO payloadbay.platform_job(kind,state,encrypted_payload,job_key) VALUES('invitation_mail','succeeded',$1,$2)", [encryptPrivate({ email, inviterName: createdBy }, encryptionKey), "invitation:" + id]);

	return id;
}

async function codeMail(db: PoolClient, email: string, expiry: string) {
	return (await db.query("INSERT INTO payloadbay.platform_job(kind,state,encrypted_payload,job_key,expiry) VALUES('otp_mail','succeeded',$1,'otp:'||gen_random_uuid(),clock_timestamp()+$2::interval) RETURNING id", [encryptPrivate({ email, otp: "123456" }, encryptionKey), expiry])).rows[0].id as string;
}

test("deleting an account removes the person everywhere, keeps their work and frees the address, with the rights of the web login", async () => {
	await authFixture(async (fixture) => {
		const { db, pool } = fixture;
		const passwords = { app: "fixture-app-password-32-characters-long", worker: "fixture-worker-password-32-characters" };
		const scope = await people(db, "leaver", "guest");
		const actor = { userId: "leaver" };
		for (const [type, id] of [
			["organization", scope.organization],
			["project", scope.project],
		])
			await grant(db, "leaver", type, id);
		await db.query("UPDATE payloadbay.organization SET owner_user_id='leaver'");
		await db.query("UPDATE payloadbay.workspace SET owner_user_id='leaver'");
		await db.query("UPDATE payloadbay.project SET owner_user_id='leaver'");
		await db.query("INSERT INTO payloadbay.organization_security(organization_id,require_passkey) VALUES($1,true)", [scope.organization]);
		await db.query(`INSERT INTO auth.passkey(id,name,"publicKey","userId","credentialID",counter,"deviceType","backedUp") VALUES('leaver-passkey','Laptop','key','leaver','credential',0,'singleDevice',false)`);
		await db.query(`INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES('leaver-session','leaver-token','leaver',now()+interval '1 day',now(),now())`);
		await db.query(`INSERT INTO auth.account(id,"accountId","providerId","userId","createdAt","updatedAt") VALUES('leaver-account','external','github','leaver',now(),now())`);
		await db.query(`INSERT INTO auth.verification(id,identifier,value,"expiresAt","createdAt","updatedAt") VALUES('own','sign-in-otp-leaver@example.test','hash:0',now()+interval '5 minutes',now(),now()),('other','sign-in-otp-guest@example.test','hash:0',now()+interval '5 minutes',now(),now())`);

		const scoped = await createToken(pool, actor, {
			scope: { type: "organization", id: scope.organization },
			name: "Deploy",
			permissions: ["metadata.read"],
			expiresAt: inAnHour(),
		});
		const personal = await createPersonalToken(pool, actor, { name: "Leaver laptop", permissions: ["metadata.read"], expiresAt: inAnHour() });
		const crane = (await db.query("INSERT INTO payloadbay.runner_credential(project_id,token_digest,created_by,name) VALUES($1,'digest','leaver','Studio') RETURNING id", [scope.project])).rows[0].id;
		const addressed = await invite(db, scope, "leaver@example.test", owner.userId);
		const accepted = await invite(db, scope, "leaver@example.test", owner.userId, "accepted");
		const sent = await invite(db, scope, "guest@example.test", "leaver");
		const expiredMail = await codeMail(db, "guest@example.test", "-1 hour");
		const ownMail = await codeMail(db, "leaver@example.test", "5 minutes");
		const otherMail = await codeMail(db, "guest@example.test", "5 minutes");
		await db.query("INSERT INTO payloadbay.customer_onboarding(user_id,organization_id,workspace_id) VALUES('leaver',$1,$2)", [scope.organization, scope.workspace]);

		const check = await accountDeletionCheck(pool, actor, new Date());
		assert.equal(check.signedInRecently, true);
		assert.deepEqual(check.blockedBy, []);
		assert.deepEqual(check.apiKeys, [{ id: scoped.id, name: "Deploy", scope: { type: "organization", id: scope.organization, name: "Fixture organization" } }]);
		assert.deepEqual(check.cranes, [{ id: crane, name: "Studio", project: { id: scope.project, name: "Fixture" } }]);

		await provisionRuntimeLogins(fixture.databaseUrl, passwords);
		const url = new URL(fixture.databaseUrl);
		url.username = "payloadbay_web";
		url.password = passwords.app;
		const web = database(url.toString());
		try {
			await deleteAccount(web, actor, now());
		} finally {
			await web.end();
		}

		assert.equal(await count(db, 'auth."user" WHERE id=$1', ["leaver"]), 0);
		for (const table of ["session", "account", "passkey"]) assert.equal(await count(db, `auth.${table} WHERE "userId"=$1`, ["leaver"]), 0, table);
		for (const table of ["grant_record", "notification_subscription", "notification_recipient_state", "customer_onboarding"]) assert.equal(await count(db, `payloadbay.${table} WHERE user_id=$1`, ["leaver"]), 0, table);
		assert.deepEqual((await db.query("SELECT id FROM auth.verification")).rows, [{ id: "other" }]);
		assert.equal(await authenticateToken(pool, scoped.secret), null);
		assert.equal(await authenticateToken(pool, personal.secret), null);
		assert.equal(await count(db, "payloadbay.runner_credential WHERE id=$1 AND revoked_at IS NOT NULL", [crane]), 1);

		for (const table of ["organization", "workspace", "project"]) assert.equal(await count(db, `payloadbay.${table} WHERE owner_user_id=$1`, [owner.userId]), 1, table);
		const invitations = Object.fromEntries((await db.query("SELECT id,state,email FROM payloadbay.invitation")).rows.map((row) => [row.id, [row.state, row.email]]));
		assert.deepEqual(invitations, { [addressed]: ["cancelled", "deleted-user"], [accepted]: ["accepted", "deleted-user"], [sent]: ["cancelled", "guest@example.test"] });
		for (const job of (await db.query("SELECT id,kind,encrypted_payload FROM payloadbay.platform_job")).rows) {
			const payload = decryptPrivate<{ email?: string }>(job.encrypted_payload, encryptionKey);
			assert.deepEqual(payload.email, job.id === otherMail ? "guest@example.test" : undefined, `${job.kind} ${[expiredMail, ownMail].indexOf(job.id)}`);
		}

		await db.query("UPDATE payloadbay.organization_security SET require_passkey=false");

		// What the person made stays and is shown without their name.
		const keys = await listTokens(pool, owner, { type: "organization", id: scope.organization });
		assert.equal(keys.find((key) => key.id === scoped.id)?.created_by, "Deleted user");
		await db.query("INSERT INTO payloadbay.secret_version(scope_type,scope_id,name,version,encrypted_value,key_id,created_at,created_by) VALUES('organization',$1,'SIGNING',1,$2,'v1',now(),'leaver')", [scope.organization, encryptPrivate({}, encryptionKey)]);
		assert.equal((await listSecrets(pool, owner, { type: "organization", id: scope.organization }))[0].created_by_name, "Deleted user");
		const log = await listAudit(pool, owner, { type: "organization", id: scope.organization }, { actor: "leaver", facets: "true" });
		assert.ok(log.items.some((item) => item.operation === "membership.removed"));
		assert.ok(log.items.every((item) => item.actorName === "Deleted user"));
		assert.equal(log.facets?.actors.find((item) => item.id === "leaver")?.name, "Deleted user");
		assert.equal(await count(db, "payloadbay.audit WHERE operation='account.deleted' AND actor='leaver' AND scope_type='instance'", []), 1);
		assert.ok(!(await listMembers(pool, owner, { type: "organization", id: scope.organization })).some((member: { email?: string }) => member.email === "leaver@example.test"));

		await assert.rejects(deleteAccount(pool, actor, now()), { code: "unauthenticated" });

		// The same address starts over as a new person.
		await db.query(`INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt") VALUES('returned','Returned','leaver@example.test',true,now(),now())`);
		const fresh = await provisionCustomerOrganization(pool, { userId: "returned", name: "Second try", slug: "second-try" }, "organization");
		assert.notEqual(fresh.organizationId, scope.organization);
		assert.deepEqual(
			(await listOwnAccess(pool, { userId: "returned" })).map((item: { scope: { id: string } }) => item.scope.id),
			[fresh.organizationId],
		);
	});
});

test("the only owner of an organization or the instance cannot delete their account, and the refusal names the place", async () => {
	await authFixture(async ({ db, pool }) => {
		const scope = await people(db, "admin", "member");
		const before = await accountDeletionCheck(pool, owner, new Date());
		assert.deepEqual(before.blockedBy, [{ type: "organization", id: scope.organization, name: "Fixture organization" }]);
		await assert.rejects(deleteAccount(pool, owner, now()), { code: "last_owner", status: 409, publicMessage: /Fixture organization/ });

		await grant(db, "admin", "instance", scope.installation);
		await assert.rejects(deleteAccount(pool, { userId: "admin" }, now()), { code: "last_owner", publicMessage: /this Payload Bay instance/ });

		// An owner without active access can't manage anything, so they don't count.
		await grant(db, "member", "organization", scope.organization);
		await db.query("UPDATE payloadbay.admission SET active=false WHERE user_id='member'");
		await assert.rejects(deleteAccount(pool, owner, now()), { code: "last_owner" });
		assert.equal(await count(db, 'auth."user" WHERE id=$1', [owner.userId]), 1);

		// An archived organization needs no owner.
		await db.query("UPDATE payloadbay.organization SET archived_at=now() WHERE id=$1", [scope.organization]);
		await deleteAccount(pool, owner, now());
		assert.equal(await count(db, 'auth."user" WHERE id=$1', [owner.userId]), 0);
	});
});

test("deleting an account needs a browser session from the last minutes and never the preview reviewer", async () => {
	await authFixture(async ({ db, pool }) => {
		await people(db, "member");
		const actor = { userId: "member" };
		const stale = new Date(Date.now() - 11 * 60_000);
		assert.equal((await accountDeletionCheck(pool, actor, stale)).signedInRecently, false);
		for (const signedInAt of [stale, null]) await assert.rejects(deleteAccount(pool, actor, { signedInAt, encryptionKey }), { code: "fresh_sign_in_required", status: 403 });

		const personal = await createPersonalToken(pool, actor, { name: "Script", permissions: ["metadata.read"], expiresAt: inAnHour() });
		const viaToken = (await authenticateToken(pool, personal.secret))!;
		await assert.rejects(deleteAccount(pool, viaToken, now()), { code: "forbidden" });
		await assert.rejects(accountDeletionCheck(pool, viaToken, null), { code: "forbidden" });

		await db.query('UPDATE auth."user" SET email=$1 WHERE id=$2', [previewReviewerEmail, "member"]);
		const previous = process.env.IS_PREVIEW;
		process.env.IS_PREVIEW = "true";
		try {
			await assert.rejects(deleteAccount(pool, actor, now()), { code: "preview_identity_protected" });
		} finally {
			if (previous === undefined) delete process.env.IS_PREVIEW;
			else process.env.IS_PREVIEW = previous;
		}

		assert.equal(await count(db, 'auth."user" WHERE id=$1', ["member"]), 1);
	});
});

test("two owners deleting their accounts at once always leave one owner", async () => {
	await authFixture(async ({ db, pool }) => {
		const scope = await people(db, "second");
		await grant(db, "second", "organization", scope.organization);
		const results = await Promise.allSettled([deleteAccount(pool, owner, now()), deleteAccount(pool, { userId: "second" }, now())]);
		const rejected = results.filter((result) => result.status === "rejected");
		assert.equal(rejected.length, 1);
		assert.equal((rejected[0].reason as { code?: string }).code, "last_owner");
		assert.equal(await count(db, "payloadbay.grant_record g JOIN payloadbay.admission a ON a.user_id=g.user_id AND a.active JOIN auth.\"user\" u ON u.id=g.user_id WHERE g.scope_id=$1 AND g.role_preset='owner'", [scope.organization]), 1);
	});
});

test("access given while the deletion waits is removed as well, and nobody can be given access afterwards", async () => {
	await authFixture(async ({ db, pool }) => {
		const scope = await people(db, "leaver");
		await grant(db, "leaver", "project", scope.project, "viewer");
		await db.query("BEGIN");
		await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["grant:project:" + scope.project]);
		const deletion = deleteAccount(pool, { userId: "leaver" }, now());
		for (;;) {
			if ((await pool.query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted")).rowCount) break;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}

		await grant(db, "leaver", "workspace", scope.workspace, "viewer");
		await db.query("COMMIT");
		await deletion;
		assert.equal(await count(db, "payloadbay.grant_record WHERE user_id=$1", ["leaver"]), 0);

		await assert.rejects(
			setGrant(pool, owner, {
				scope: { type: "project", id: scope.project },
				userId: "leaver",
				role: "viewer",
				permissions: rolePermissions.viewer,
				expectedVersion: null,
			}),
			(error: { status?: number }) => (error.status ?? 500) < 500,
		);
		assert.equal(await count(db, "payloadbay.grant_record WHERE user_id=$1", ["leaver"]), 0);
	});
});
