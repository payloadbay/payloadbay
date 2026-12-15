import { test } from "node:test";
import assert from "node:assert/strict";
import { authFixture, identity } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { archiveResource, listResources, renameResource } from "../../packages/domain/src/resources.ts";
import { readOrganizationSecurity } from "../../packages/domain/src/organization-security.ts";

test("SA01 admins rename a scope, owners archive it, and archived scopes leave lists", async () => {
	await authFixture(async ({ pool, db }) => {
		const scope = await seedScope(db);
		await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'admin')", [scope.installation]);
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('admin','project',$1,'admin',$2)", [scope.project, permissions.filter((permission) => permission !== "ownership.transfer")]);

		await assert.rejects(renameResource(pool, { userId: "admin" }, { type: "project", id: scope.project, name: "  " }), { code: "invalid_input" });
		const renamed = await renameResource(pool, { userId: "admin" }, { type: "project", id: scope.project, name: " Payments " });
		assert.equal(renamed.name, "Payments");
		assert.equal(renamed.slug, "fixture", "the URL name stays");
		const audit = (await db.query("SELECT redacted_diff FROM payloadbay.audit WHERE operation='scope.renamed'")).rows;
		assert.deepEqual(audit[0].redacted_diff, { name: { from: "Fixture", to: "Payments" } });

		await assert.rejects(archiveResource(pool, { userId: "admin" }, { type: "project", id: scope.project }), { code: "forbidden" }, "admins cannot archive");
		await archiveResource(pool, { userId: "fixture-owner" }, { type: "project", id: scope.project });
		assert.deepEqual(await listResources(pool, { userId: "fixture-owner" }, "project"), []);
		await assert.rejects(archiveResource(pool, { userId: "fixture-owner" }, { type: "project", id: scope.project }), { code: "not_found" });
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.audit WHERE operation='scope.archived'")).rows[0].n, 1);
	});
});

test("SA02 organization security lists who has no passkey yet", async () => {
	await authFixture(async ({ pool, db }) => {
		const scope = await seedScope(db);
		await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await identity(db, "fixture-owner");
		await identity(db, "member");
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'member')", [scope.installation]);
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('member','project',$1,'viewer',ARRAY['metadata.read'])", [scope.project]);
		const policy = await readOrganizationSecurity(pool, { userId: "fixture-owner" }, scope.organization);
		assert.equal(policy.members, 2);
		assert.equal(policy.withoutPasskey.count, 2);
		assert.deepEqual(policy.withoutPasskey.names, ["fixture-owner", "member"]);
	});
});
