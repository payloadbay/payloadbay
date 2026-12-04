import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { authFixture, identity } from "../helpers/auth-fixtures.ts";
import { seedScope, seedEvent } from "../helpers/domain-fixtures.ts";
import { readDeploymentMode, readServerConfig } from "../../packages/domain/src/config.ts";
import { actorPermissions, listMembers } from "../../packages/domain/src/membership.ts";
import { listResources } from "../../packages/domain/src/resources.ts";
import { listAudit } from "../../packages/domain/src/audit.ts";
import { listInvitations } from "../../packages/domain/src/invitations.ts";
import { dashboardOverview, readJobAdministration } from "../../packages/domain/src/overview.ts";
import { listAccountNotifications } from "../../packages/domain/src/notifications.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";

async function withMode<T>(mode: string | undefined, run: () => Promise<T>) {
	const previous = process.env.PAYLOADBAY_DEPLOYMENT_MODE;
	if (mode === undefined) delete process.env.PAYLOADBAY_DEPLOYMENT_MODE;
	else process.env.PAYLOADBAY_DEPLOYMENT_MODE = mode;
	try {
		return await run();
	} finally {
		if (previous === undefined) delete process.env.PAYLOADBAY_DEPLOYMENT_MODE;
		else process.env.PAYLOADBAY_DEPLOYMENT_MODE = previous;
	}
}

/** One instance owner plus a customer organization with its own member, audit row, invitation, execution and incident. */
async function seedInstance(db: PoolClient) {
	const scope = await seedScope(db);
	await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
	await identity(db, "fixture-owner");
	await identity(db, "customer-member");
	await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'customer-member')", [scope.installation]);
	await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','instance',$1,'owner',$2)", [scope.installation, permissions]);
	await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('customer-member','organization',$1,'owner',$2)", [scope.organization, permissions]);
	await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES('customer-member','project',$1,'code.published',$2)", [scope.project, scope.publication]);
	await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id) VALUES('fixture-owner','instance',$1::uuid,'installation.settings_updated',$1::text)", [scope.installation]);
	await db.query("INSERT INTO payloadbay.invitation(installation_id,scope_type,scope_id,email,token_digest,grants,created_by) VALUES($1,'project',$2,'department@example.test','department-digest','[]','customer-member')", [scope.installation, scope.project]);
	await db.query("INSERT INTO payloadbay.invitation(installation_id,scope_type,scope_id,email,token_digest,grants,created_by) VALUES($1,'instance',$1,'platform@example.test','platform-digest','[]','fixture-owner')", [scope.installation]);
	const event = await seedEvent(db, scope);
	await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id) VALUES($1,$2,$3)", [event, scope.endpoint, scope.publication]);
	await db.query("INSERT INTO payloadbay.notification_incident(condition_key,revision,kind,scope_type,scope_id,subject,severity,status) VALUES('dm-condition','1','delivery.failing','project',$1,'Delivery failing','warning','active')", [scope.project]);

	return { ...scope, owner: { userId: "fixture-owner" }, instance: { type: "instance" as const, id: scope.installation } };
}

test("DM01 deployment mode is validated and defaults to hosted", () => {
	assert.equal(readDeploymentMode({}), "hosted");
	assert.equal(readDeploymentMode({ PAYLOADBAY_DEPLOYMENT_MODE: "  " }), "hosted");
	assert.equal(readDeploymentMode({ PAYLOADBAY_DEPLOYMENT_MODE: "hosted" }), "hosted");
	assert.equal(readDeploymentMode({ PAYLOADBAY_DEPLOYMENT_MODE: "self-hosted" }), "self-hosted");
	for (const bad of ["Hosted", "selfhosted", "cloud", "true"]) assert.throws(() => readDeploymentMode({ PAYLOADBAY_DEPLOYMENT_MODE: bad }), { code: "configuration_required", status: 503 });
	const base = {
		DATABASE_URL: "postgres://u@localhost/db",
		PUBLIC_URL: "http://localhost:3000",
		SMTP_HOST: "127.0.0.1",
		SMTP_PORT: "25",
		SMTP_FROM: "a@example.test",
		BETTER_AUTH_SECRET: "fixture-auth-secret-32-characters",
		PAYLOADBAY_ENCRYPTION_KEY: "fixture-encryption-key-32-characters",
		PAYLOADBAY_BOOTSTRAP_SECRET: "fixture-bootstrap-secret-32-characters",
		PAYLOADBAY_EXECUTOR: "disabled",
	};
	assert.equal(readServerConfig(base).deploymentMode, "hosted");
	assert.equal(readServerConfig({ ...base, PAYLOADBAY_DEPLOYMENT_MODE: "self-hosted" }).deploymentMode, "self-hosted");
	assert.throws(() => readServerConfig({ ...base, PAYLOADBAY_DEPLOYMENT_MODE: "nope" }), { code: "configuration_required" });
});

test("DM02 hosted: the instance owner sees aggregates only and no customer-identifying data", async () => {
	await authFixture(async ({ pool, db }) => {
		const s = await seedInstance(db);
		for (const mode of [undefined, "hosted"])
			await withMode(mode, async () => {
				for (const scope of [
					{ type: "organization" as const, id: s.organization },
					{ type: "workspace" as const, id: s.workspace },
					{ type: "project" as const, id: s.project },
				])
					assert.deepEqual([...(await actorPermissions(pool, s.owner, scope))], [], "instance grants must not reach " + scope.type);
				assert.deepEqual(await listResources(pool, s.owner, "organization"), []);
				assert.deepEqual(await listResources(pool, s.owner, "workspace"), []);
				assert.deepEqual(await listResources(pool, s.owner, "project"), []);
				assert.equal((await dashboardOverview(pool, s.owner)).totals.executions, 0);
				await assert.rejects(listAudit(pool, s.owner, { type: "project", id: s.project }, {}), { code: "forbidden" });
				const audit = await listAudit(pool, s.owner, s.instance, {});
				assert.deepEqual(
					audit.items.map((item) => item.operation),
					["installation.settings_updated"],
				);
				const members = await listMembers(pool, s.owner, s.instance);
				assert.deepEqual(
					members.map((member) => member.user_id),
					["fixture-owner"],
				);
				assert.equal(JSON.stringify(members).includes("customer-member"), false);
				await assert.rejects(listMembers(pool, s.owner, { type: "organization", id: s.organization }), { code: "forbidden" });
				assert.deepEqual(
					(await listInvitations(pool, s.owner, s.instance)).map((row) => row.email),
					["platform@example.test"],
				);
				assert.deepEqual(await listAccountNotifications(pool, s.owner), []);
				const jobs = JSON.stringify(await readJobAdministration(pool, s.owner, s.installation));
				for (const secret of ["Fixture organization", "customer-member", "department@example.test", s.project, s.organization]) assert.equal(jobs.includes(secret), false);
			});
		// Customers keep their own authority regardless of mode.
		assert.equal((await listResources(pool, { userId: "customer-member" }, "organization")).length, 1);
	});
});

test("DM03 self-hosted: the instance owner views and manages every organization", async () => {
	await authFixture(async ({ pool, db }) => {
		const s = await seedInstance(db);
		await withMode("self-hosted", async () => {
			for (const scope of [
				{ type: "organization" as const, id: s.organization },
				{ type: "workspace" as const, id: s.workspace },
				{ type: "project" as const, id: s.project },
			])
				assert.deepEqual([...(await actorPermissions(pool, s.owner, scope))].sort(), [...permissions].sort(), "instance grants must cascade to " + scope.type);
			assert.deepEqual(
				(await listResources(pool, s.owner, "organization")).map((row) => row.id),
				[s.organization],
			);
			assert.deepEqual(
				(await listResources(pool, s.owner, "workspace")).map((row) => row.id),
				[s.workspace],
			);
			assert.deepEqual(
				(await listResources(pool, s.owner, "project")).map((row) => row.id),
				[s.project],
			);
			assert.equal((await dashboardOverview(pool, s.owner)).totals.executions, 1);
			const customerAudit = await listAudit(pool, s.owner, { type: "project", id: s.project }, {});
			assert.deepEqual(
				customerAudit.items.map((item) => item.operation),
				["code.published"],
			);
			const instanceAudit = await listAudit(pool, s.owner, s.instance, {});
			assert.deepEqual(instanceAudit.items.map((item) => item.operation).sort(), ["code.published", "installation.settings_updated"]);
			const members = await listMembers(pool, s.owner, s.instance);
			assert.deepEqual(members.map((member) => member.user_id).sort(), ["customer-member", "fixture-owner"]);
			const orgMembers = await listMembers(pool, s.owner, { type: "organization", id: s.organization });
			assert.deepEqual(orgMembers.map((member) => member.user_id).sort(), ["customer-member", "fixture-owner"]);
			assert.deepEqual((await listInvitations(pool, s.owner, s.instance)).map((row) => row.email).sort(), ["department@example.test", "platform@example.test"]);
			assert.equal((await listAccountNotifications(pool, s.owner)).length, 1, "customer incidents reach the instance owner");
			// A token stays capped by its own stored permissions even when the user can do more.
			const token = (await db.query("INSERT INTO payloadbay.api_token(user_id,scope_type,scope_id,name,permissions,hash,expires_at) VALUES('fixture-owner','instance',$1,'capped',ARRAY['metadata.read'],'capped-hash',clock_timestamp()+interval '1 hour') RETURNING id", [s.installation])).rows[0].id;
			const capped = { userId: "fixture-owner", token: { id: token, scope: s.instance, permissions: ["metadata.read" as const] } };
			assert.deepEqual([...(await actorPermissions(pool, capped, { type: "project", id: s.project }))], ["metadata.read"]);
			assert.deepEqual(
				(await listResources(pool, capped, "organization")).map((row) => row.id),
				[s.organization],
			);
			assert.deepEqual(
				(await listResources(pool, capped, "project")).map((row) => row.id),
				[s.project],
			);
		});
		// Switching back to hosted removes all of it without data changes.
		await withMode("hosted", async () => {
			assert.deepEqual([...(await actorPermissions(pool, s.owner, { type: "project", id: s.project }))], []);
			assert.deepEqual(await listResources(pool, s.owner, "organization"), []);
		});
		await withMode("bogus", async () => {
			await assert.rejects(actorPermissions(pool, s.owner, { type: "project", id: s.project }), { code: "configuration_required" });
		});
	});
});
