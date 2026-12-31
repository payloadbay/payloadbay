import { test } from "node:test";
import assert from "node:assert/strict";
import type { Permission } from "../../packages/contracts/src/permissions.ts";
import { listAudit } from "../../packages/domain/src/audit.ts";
import { createAuth } from "../../packages/domain/src/auth-runtime.ts";
import { rolePermissions, type ScopeRef } from "../../packages/domain/src/authorization.ts";
import { currentLicense, readLicense, removeLicense, saveLicense } from "../../packages/domain/src/ee/licensing.ts";
import { developmentLicenses } from "../../packages/domain/src/ee/development-licenses.ts";
import { acceptInvitation, createInvitation, resendInvitation } from "../../packages/domain/src/invitations.ts";
import { actorPermissions, removeMember, setGrant } from "../../packages/domain/src/membership.ts";
import { saveOrganizationSecurity } from "../../packages/domain/src/organization-security.ts";
import { planPresets } from "../../packages/contracts/src/plans.ts";
import { listResources } from "../../packages/domain/src/resources.ts";
import { createToken } from "../../packages/domain/src/tokens.ts";
import { authFixture, fixtureConfig, identity } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";

type Fixture = Parameters<Parameters<typeof authFixture>[0]>[0];

const owner = { userId: "fixture-owner" };

const needs = (edition: "registered" | "business" | "enterprise") => (error: { code?: string; status?: number; details?: { edition?: string } }) => error.code === "edition_required" && error.status === 403 && error.details?.edition === edition;

/** An instance without a license, its owner and one admitted person without any role. */
async function freeInstance(f: Fixture) {
	await identity(f.db, "fixture-owner");
	await identity(f.db, "member");
	const scope = await seedScope(f.db);
	await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete',license_key=NULL");
	await f.db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'member')", [scope.installation]);
	for (const [type, id] of [
		["instance", scope.installation],
		["organization", scope.organization],
	])
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner',$1,$2,'owner',$3)", [type, id, rolePermissions.owner]);

	// Known in the organization, but without any permission: a stranger could only be invited.
	await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('member','workspace',$1,'custom','{}')", [scope.workspace]);

	const project: ScopeRef = { type: "project", id: scope.project };

	const license = (key: string | null) => f.db.query("UPDATE payloadbay.installation SET license_key=$1", [key]);

	const grant = (role: "owner" | "admin" | "operator" | "viewer" | "custom", permissions: readonly Permission[], expectedVersion: number | null = null) =>
		setGrant(f.pool, owner, {
			scope: project,
			userId: "member",
			role,
			permissions: [...permissions],
			expectedVersion,
		});

	const access = async () => [...(await actorPermissions(f.pool, { userId: "member" }, project))].sort();

	return {
		...scope,
		projectScope: project,
		license,
		grant,
		access,
	};
}

test("ED01 without a license new members can only become Owner", async () => {
	await authFixture(async (f) => {
		const s = await freeInstance(f);
		await assert.rejects(s.grant("viewer", rolePermissions.viewer), needs("business"));
		await assert.rejects(s.grant("custom", ["metadata.read"]), needs("enterprise"));
		assert.deepEqual(await s.access(), []);
		await s.grant("owner", rolePermissions.owner);
		assert.ok((await s.access()).includes("ownership.transfer"));
	});
});

test("ED02 Business gives the preset roles; other permissions under a preset name still need Enterprise", async () => {
	await authFixture(async (f) => {
		const s = await freeInstance(f);
		await s.license(developmentLicenses.business);
		await assert.rejects(s.grant("custom", ["metadata.read"]), needs("enterprise"));
		await assert.rejects(s.grant("viewer", [...rolePermissions.viewer, "secrets.manage"]), needs("enterprise"));
		// A preset without the permissions that mean nothing in a project is still the preset.
		await s.grant("admin", rolePermissions.admin);
		await s.license(developmentLicenses.enterprise);
		await s.grant("custom", ["metadata.read"], 1);
		assert.deepEqual(await s.access(), ["metadata.read"]);
	});
});

test("ED03 an expired or removed license keeps every existing grant exactly as it is", async () => {
	await authFixture(async (f) => {
		const s = await freeInstance(f);
		await s.license(developmentLicenses.enterprise);
		await s.grant("custom", ["metadata.read", "payload.read"]);
		for (const key of [developmentLicenses.expired, "payloadbay1.broken.key", null]) {
			await s.license(key);
			assert.equal((await currentLicense(f.pool)).edition, "free");
			assert.deepEqual(await s.access(), ["metadata.read", "payload.read"]);
			await assert.rejects(s.grant("custom", ["metadata.read"], 1), needs("enterprise"));
			await assert.rejects(s.grant("viewer", rolePermissions.viewer, 1), needs("business"));
		}

		// Saving the unchanged grant and taking it away never need a license.
		await s.grant("custom", ["metadata.read", "payload.read"], 1);
		await removeMember(f.pool, owner, { scope: s.projectScope, userId: "member", expectedVersion: null });
	});
});

test("ED04 invitations follow the edition, and one that was already sent still works after expiry", async () => {
	await authFixture(async (f) => {
		const s = await freeInstance(f);
		const config = fixtureConfig(f);
		const auth = createAuth(f.pool, config);

		const invite = (email: string, role: "owner" | "viewer") => createInvitation(f.pool, owner, { scope: s.projectScope, email, grants: [{ scope: s.projectScope, role, permissions: rolePermissions[role] }] }, auth, config.encryptionKey, config.publicUrl);

		await assert.rejects(invite("viewer@example.test", "viewer"), needs("business"));
		assert.equal((await f.db.query("SELECT 1 FROM payloadbay.invitation")).rowCount, 0);
		assert.equal((await f.db.query("SELECT 1 FROM auth.\"user\" WHERE email='viewer@example.test'")).rowCount, 0);
		await invite("owner@example.test", "owner");

		await s.license(developmentLicenses.business);
		const sent = await invite("viewer@example.test", "viewer");
		await s.license(null);
		await assert.rejects(resendInvitation(f.pool, owner, sent.id, config.encryptionKey, config.publicUrl), needs("business"));
		const invited = (await f.db.query('UPDATE auth."user" SET "emailVerified"=true WHERE email=\'viewer@example.test\' RETURNING id')).rows[0].id;
		await acceptInvitation(f.pool, { userId: invited }, sent.url.match(/[A-Za-z0-9_-]{43}/)![0]);
		assert.deepEqual([...(await actorPermissions(f.pool, { userId: invited }, s.projectScope))].sort(), [...rolePermissions.viewer].sort());
	});
});

test("ED05 the audit log records without a license and shows its whole history with one", async () => {
	await authFixture(async (f) => {
		const s = await freeInstance(f);
		await s.grant("owner", rolePermissions.owner);
		await assert.rejects(listAudit(f.pool, owner, s.projectScope, { limit: 50 }), needs("registered"));
		// Someone without access learns nothing about the license.
		await assert.rejects(listAudit(f.pool, { userId: "member" }, s.installation, { limit: 50 }), { code: "forbidden" });
		await s.license(developmentLicenses.business);
		assert.ok((await listAudit(f.pool, owner, s.projectScope, { limit: 50 })).items.length > 0);
	});
});

test("ED06 requiring passkeys needs Business, but an active requirement stays and can be turned off", async () => {
	await authFixture(async (f) => {
		const s = await freeInstance(f);
		await f.db.query("INSERT INTO auth.passkey(id,\"userId\",name,\"publicKey\",\"credentialID\",counter,\"deviceType\",\"backedUp\") VALUES('p1','fixture-owner','Key','public','credential',0,'singleDevice',false)");
		await assert.rejects(saveOrganizationSecurity(f.pool, owner, s.organization, { version: 0, requirePasskey: true }), needs("registered"));
		await s.license(developmentLicenses.business);
		await saveOrganizationSecurity(f.pool, owner, s.organization, { version: 0, requirePasskey: true });
		await s.license(null);
		await saveOrganizationSecurity(f.pool, owner, s.organization, { version: 1, requirePasskey: true });
		assert.equal((await f.db.query("SELECT require_passkey FROM payloadbay.organization_security")).rows[0].require_passkey, true);
		await saveOrganizationSecurity(f.pool, owner, s.organization, { version: 2, requirePasskey: false });
		await assert.rejects(saveOrganizationSecurity(f.pool, owner, s.organization, { version: 3, requirePasskey: true }), needs("registered"));
	});
});

test("ED07 API keys keep selectable permissions without a license", async () => {
	await authFixture(async (f) => {
		const s = await freeInstance(f);
		const token = await createToken(f.pool, owner, {
			scope: s.projectScope,
			name: "Reader",
			permissions: ["metadata.read"],
			expiresAt: new Date(Date.now() + 3_600_000),
		});
		assert.ok(token);
	});
});

test("ED08 only instance owners change the license, and neither the API nor the audit log reveals the key", async () => {
	await authFixture(async (f) => {
		const s = await freeInstance(f);
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('member','instance',$1,'admin',$2)", [s.installation, rolePermissions.admin]);
		const admin = { userId: "member" };
		const key = developmentLicenses.business;
		await assert.rejects(saveLicense(f.pool, admin, s.installation, { key }), { code: "forbidden" });
		await assert.rejects(saveLicense(f.pool, owner, s.installation, { key: key.slice(0, -5) }), { code: "invalid_license", status: 400 });
		await assert.rejects(saveLicense(f.pool, owner, s.installation, { key: developmentLicenses.expired }), { code: "license_expired", status: 400 });

		const saved = await saveLicense(f.pool, owner, s.installation, { key: `\n${key}  ` });
		assert.deepEqual(saved, {
			edition: "business",
			license: {
				edition: "business",
				holder: "Example GmbH",
				expiresAt: "2090-06-30T23:59:59Z",
				expired: false,
				online: null,
			},
		});
		assert.deepEqual(await readLicense(f.pool, admin, s.installation), saved);
		// A mistyped replacement leaves the working license alone.
		await assert.rejects(saveLicense(f.pool, owner, s.installation, { key: "nonsense" }), { code: "invalid_license" });
		assert.deepEqual(await currentLicense(f.pool), saved);

		await assert.rejects(removeLicense(f.pool, admin, s.installation), { code: "forbidden" });
		assert.deepEqual(await removeLicense(f.pool, owner, s.installation), { edition: "free", license: null });
		const entries = (await f.db.query("SELECT actor,operation,redacted_diff FROM payloadbay.audit WHERE operation LIKE 'license.%' ORDER BY created_at,id")).rows;
		assert.deepEqual(entries.map((entry) => [entry.actor, entry.operation]).sort(), [
			["fixture-owner", "license.activated"],
			["fixture-owner", "license.removed"],
		]);
		assert.ok(!JSON.stringify(entries).includes(key.split(".")[2]));
	});
});

test("ED09 the development key is refused unless the build allows it", async () => {
	await authFixture(async (f) => {
		const s = await freeInstance(f);
		const allowed = process.env.PAYLOADBAY_DEVELOPMENT_LICENSES;
		process.env.PAYLOADBAY_DEVELOPMENT_LICENSES = "false";
		try {
			await assert.rejects(saveLicense(f.pool, owner, s.installation, { key: developmentLicenses.enterprise }), { code: "invalid_license" });
		} finally {
			process.env.PAYLOADBAY_DEVELOPMENT_LICENSES = allowed;
		}
	});
});

test("ED11 a plan decides for its organization and never opens more than the license", async () => {
	await authFixture(async (f) => {
		const s = await freeInstance(f);
		await s.license(developmentLicenses.enterprise);

		const plan = (id: "free" | "starter" | "business") => f.db.query("INSERT INTO payloadbay.organization_policy(organization_id,limits,plan,updated_by) VALUES($1,$2,$3,'fixture-owner') ON CONFLICT(organization_id) DO UPDATE SET plan=EXCLUDED.plan", [s.organization, JSON.stringify({ workspaces: null, projects: null, admission: null }), JSON.stringify(planPresets[id])]);

		for (const id of ["free", "starter"] as const) {
			await plan(id);
			await assert.rejects(s.grant("viewer", rolePermissions.viewer), needs("business"));
			await assert.rejects(listAudit(f.pool, owner, s.projectScope, { limit: 50 }), needs("business"));
			await assert.rejects(saveOrganizationSecurity(f.pool, owner, s.organization, { version: 0, requirePasskey: true }), needs("business"));
		}

		// The instance itself has no plan and keeps its license.
		await listAudit(f.pool, owner, { type: "instance", id: s.installation }, { limit: 50 });
		await plan("business");
		await s.grant("viewer", rolePermissions.viewer);
		await assert.rejects(s.grant("custom", ["metadata.read"], 1), needs("enterprise"));
		const [project] = await listResources(f.pool, owner, "project");
		assert.equal(project.edition, "business");
		assert.equal(project.plan, "business");
		await s.license(null);
		await assert.rejects(listAudit(f.pool, owner, s.projectScope, { limit: 50 }), needs("business"));
	});
});
