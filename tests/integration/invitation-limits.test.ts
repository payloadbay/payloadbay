import test from "node:test";
import assert from "node:assert/strict";
import { mailName } from "../../apps/worker/src/tasks/platform-job.ts";
import { planPresets } from "../../packages/contracts/src/plans.ts";
import { createAuth } from "../../packages/domain/src/auth-runtime.ts";
import { rolePermissions } from "../../packages/domain/src/authorization.ts";
import { bootstrapOwner } from "../../packages/domain/src/bootstrap.ts";
import { cancelInvitation, createInvitation, resendInvitation } from "../../packages/domain/src/invitations.ts";
import { removeMember, setGrant } from "../../packages/domain/src/membership.ts";
import { needsOrganization, provisionCustomerOrganization } from "../../packages/domain/src/onboarding.ts";
import { createResource } from "../../packages/domain/src/resources.ts";
import { authFixture, fixtureConfig, identity, setupSecret } from "../helpers/auth-fixtures.ts";

type Fixture = Parameters<Parameters<typeof authFixture>[0]>[0];

async function invitationFixture(run: (f: Fixture & { organizationId: string; invite: (email: string) => ReturnType<typeof createInvitation>; resend: (id: string) => ReturnType<typeof resendInvitation> }) => Promise<void>) {
	await authFixture(async (f) => {
		await identity(f.db, "operator");
		const { organizationId } = await bootstrapOwner(f.pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const config = fixtureConfig(f);
		const service = createAuth(f.pool, config);
		const scope = { type: "organization" as const, id: organizationId };
		try {
			await run({
				...f,
				organizationId,
				invite: (email) => createInvitation(f.pool, { userId: "operator" }, { scope, email, grants: [{ scope, role: "owner", permissions: rolePermissions.owner }] }, service, config.encryptionKey, config.publicUrl),
				resend: (id) => resendInvitation(f.pool, { userId: "operator" }, id, config.encryptionKey, config.publicUrl),
			});
		} finally {
			await service.close();
		}
	});
}

test("a cancelled invitation does not lock the person out of open registration", async () => {
	await invitationFixture(async ({ pool, db, invite }) => {
		const invitation = await invite("person@example.test");
		const user = (await db.query('UPDATE auth."user" SET "emailVerified"=true WHERE email=$1 RETURNING id', ["person@example.test"])).rows[0].id;
		assert.equal(await needsOrganization(pool, user), true, "an invited person without any access may start their own");
		await cancelInvitation(pool, { userId: "operator" }, invitation.id);
		assert.equal((await db.query("SELECT 1 FROM payloadbay.admission WHERE user_id=$1", [user])).rowCount, 0);
		assert.equal(await needsOrganization(pool, user), true);

		const again = await invite("person@example.test");
		await provisionCustomerOrganization(pool, { userId: user, name: "Person", slug: "person" }, "organization");
		assert.equal(await needsOrganization(pool, user), false);
		await cancelInvitation(pool, { userId: "operator" }, again.id);
		assert.equal((await db.query("SELECT active FROM payloadbay.admission WHERE user_id=$1", [user])).rows[0].active, true, "somebody with an organization keeps their access");

		await db.query("UPDATE payloadbay.admission SET active=false WHERE user_id=$1", [user]);
		await db.query("DELETE FROM payloadbay.grant_record WHERE user_id=$1", [user]);
		await db.query("DELETE FROM payloadbay.customer_onboarding WHERE user_id=$1", [user]);
		assert.equal(await needsOrganization(pool, user), false, "a blocked person stays blocked");
	});
});

test("invitations are limited per day only where organizations have a plan", async () => {
	await invitationFixture(async ({ db, organizationId, invite, resend }) => {
		const invitation = await invite("often@example.test");
		for (let i = 0; i < 5; i++) await resend(invitation.id);
		await db.query("INSERT INTO payloadbay.organization_policy(organization_id,version,limits,processing_concurrency,updated_by,plan) VALUES($1,1,$2,4,'operator',$3)", [organizationId, JSON.stringify({ workspaces: null, projects: null, admission: null }), JSON.stringify(planPresets.business)]);
		await assert.rejects(resend(invitation.id), { code: "invitation_limit", status: 429 });
		await invite("other@example.test");
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation) SELECT 'operator','organization',$1,'invitation.created' FROM generate_series(1,43)", [organizationId]);
		await assert.rejects(invite("third@example.test"), { code: "invitation_limit" });
		assert.equal((await db.query("SELECT 1 FROM payloadbay.invitation WHERE email='third@example.test'")).rowCount, 0);
	});
});

test("invitation emails leave out names that carry an address to visit", () => {
	for (const name of ["Acme", "acme.com", "Ada L. Lovelace", "person@example.test", "Müller & Söhne"]) assert.equal(mailName(name), name);
	for (const name of ["https://evil.test", "You won, visit evil.test", "www.evil.test", "evil.test/claim", "", " ", undefined]) assert.equal(mailName(name), null);
});

test("on a hosted instance nobody is added to an organization without an invitation", async () => {
	await invitationFixture(async ({ pool, db, organizationId }) => {
		const actor = { userId: "operator" };
		const scope = { type: "organization" as const, id: organizationId };
		await identity(db, "stranger");
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) SELECT id,'stranger' FROM payloadbay.installation");
		const grant = {
			scope,
			userId: "stranger",
			role: "owner" as const,
			permissions: rolePermissions.owner,
			expectedVersion: null,
		};
		await assert.rejects(setGrant(pool, actor, grant), { code: "invitation_required", status: 409 });

		const join = () => db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('stranger','organization',$1,'owner',$2)", [organizationId, rolePermissions.owner]);

		await join();
		const workspace = await createResource(pool, actor, {
			type: "workspace",
			parentId: organizationId,
			name: "Second",
			slug: "second",
		});
		await setGrant(pool, actor, { ...grant, scope: { type: "workspace", id: workspace.id } });
		await removeMember(pool, actor, { scope: { type: "workspace", id: workspace.id }, userId: "stranger", expectedVersion: null });

		await removeMember(pool, { userId: "stranger" }, { scope, userId: "stranger", expectedVersion: null });
		await assert.rejects(setGrant(pool, actor, grant), { code: "invitation_required" }, "somebody who left stays out");
		await join();
		await removeMember(pool, actor, { scope, userId: "stranger", expectedVersion: null });
		await setGrant(pool, actor, grant);
	});
});
