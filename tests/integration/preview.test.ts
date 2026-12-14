import test from "node:test";
import assert from "node:assert/strict";
import { authFixture, fixtureConfig } from "../helpers/auth-fixtures.ts";
import { createAuth } from "../../packages/domain/src/auth-runtime.ts";
import { seedPreviewDemo } from "../../packages/domain/src/preview-demo.ts";

test("U320 preview seed provisions a repeatable admitted demo owner and project", async () => {
	await authFixture(async (f) => {
		const config = fixtureConfig(f);
		const identity = createAuth(f.pool, config);
		try {
			await assert.rejects(seedPreviewDemo(f.pool, config, identity, { IS_PREVIEW: "true", NODE_ENV: "production" }), /only available in disposable previews/);
			assert.equal((await f.db.query('SELECT count(*)::int AS count FROM auth."user"')).rows[0].count, 0);
			const env = { IS_PREVIEW: "true", NODE_ENV: "development" };
			await seedPreviewDemo(f.pool, config, identity, env);
			await seedPreviewDemo(f.pool, config, identity, env);
			const users = (await f.db.query('SELECT id,email,"emailVerified" FROM auth."user"')).rows;
			assert.equal(users.length, 4);
			const owner = users.find((user) => user.email === "reviewer@preview.payloadbay.test");
			assert.ok(owner);
			assert.equal(owner.emailVerified, true);
			assert.equal((await f.db.query("SELECT bootstrap_state FROM payloadbay.installation")).rows[0].bootstrap_state, "complete");
			assert.equal((await f.db.query("SELECT active FROM payloadbay.admission WHERE user_id=$1", [owner.id])).rows[0].active, true);
			assert.equal((await f.db.query("SELECT count(*)::int AS count FROM payloadbay.workspace")).rows[0].count, 2);
			assert.equal((await f.db.query("SELECT count(*)::int AS count FROM payloadbay.project")).rows[0].count, 3);
			assert.equal((await f.db.query("SELECT count(*)::int AS count FROM payloadbay.endpoint")).rows[0].count, 2);
			const groups = (await f.db.query("SELECT g.id,g.name,t.delivery_url FROM payloadbay.target_group g JOIN payloadbay.target t ON t.group_id=g.id")).rows;
			assert.equal(groups.length, 2, "Repeated seeding must not duplicate either organization target");
			const primary = groups.find((group) => group.name === "Demo receiver")!;
			assert.equal(primary.delivery_url, "http://localhost:3000/api/preview/receiver");
			assert.equal((await f.db.query("SELECT count(*)::int AS count FROM payloadbay.endpoint WHERE forward_group_id IS NULL")).rows[0].count, 0, "Every demo route delivers to its target group");
			assert.equal((await f.db.query("SELECT count(*)::int AS count FROM payloadbay.shared_module_revision WHERE name='DemoHelpers'")).rows[0].count, 1);
			assert.equal((await f.db.query("SELECT count(*)::int AS count FROM payloadbay.event")).rows[0].count, 4);
			assert.equal((await f.db.query("SELECT count(*)::int AS count FROM payloadbay.receipt")).rows[0].count, 4);
			assert.equal((await f.db.query("SELECT count(*)::int AS count FROM payloadbay.execution WHERE state='queued'")).rows[0].count, 4);
			const { listResources } = await import("../../packages/domain/src/resources.ts");
			const { actorPermissions, requirePermission } = await import("../../packages/domain/src/membership.ts");
			const projects = await listResources(f.pool, { userId: owner.id }, "project");
			assert.equal(projects.length, 2, "Platform ownership must not reveal the separate customer demo project");
			const demo = projects.find((project) => project.slug === "webhook-playground")!;
			const privateProject = projects.find((project) => project.slug === "admin-only")!;
			const instanceId = (await f.db.query("SELECT id FROM payloadbay.installation")).rows[0].id;
			for (const email of ["project-admin@preview.payloadbay.test", "project-viewer@preview.payloadbay.test"]) {
				const member = users.find((user) => user.email === email)!;
				const scopedActor = { userId: member.id };
				assert.deepEqual(
					(await listResources(f.pool, scopedActor, "project")).map((project) => project.id),
					[demo.id],
				);
				assert.deepEqual(await listResources(f.pool, scopedActor, "workspace"), []);
				assert.equal((await actorPermissions(f.pool, scopedActor, { type: "instance", id: instanceId })).size, 0);
				await assert.rejects(requirePermission(f.pool, scopedActor, { type: "project", id: privateProject.id }, "metadata.read"), { code: "forbidden" });
				const rights = await actorPermissions(f.pool, scopedActor, { type: "project", id: demo.id });
				assert.equal(rights.has("code.publish"), email.startsWith("project-admin"));
				assert.equal(rights.has("payload.read"), email.startsWith("project-admin"));
			}

			const customer = users.find((user) => user.email === "organization-owner@preview.payloadbay.test")!;
			assert.ok(customer);
			const customerProjects = await listResources(f.pool, { userId: customer.id }, "project");
			assert.deepEqual(
				customerProjects.map((project) => project.slug),
				["customer-events"],
			);
			assert.equal((await listResources(f.pool, { userId: customer.id }, "organization")).length, 1);
			assert.equal((await actorPermissions(f.pool, { userId: customer.id }, { type: "instance", id: instanceId })).size, 0);
			await assert.rejects(requirePermission(f.pool, { userId: customer.id }, { type: "project", id: demo.id }, "metadata.read"), { code: "forbidden" });

			await identity.api.sendVerificationOTP({ body: { email: owner.email, type: "sign-in" } });
			assert.equal((await f.db.query("SELECT count(*)::int AS count FROM payloadbay.platform_job WHERE kind='otp_mail'")).rows[0].count, 1, "reviewers can use real queued OTP email without a maintainer account");
		} finally {
			await identity.close();
		}
	});
});

import { nextFixture } from "../helpers/next-fixture.ts";

test("U321 preview warning is shown by runtime mode and absent outside previews", async () => {
	await nextFixture(
		async (f) => {
			// A fresh installation sends every page to setup; sign-in shows once setup is complete.
			await f.db.query("INSERT INTO payloadbay.installation(bootstrap_state) VALUES('complete') ON CONFLICT(singleton) DO UPDATE SET bootstrap_state='complete'");
			const html = await (await fetch(f.url + "/login")).text();
			assert.match(html, /PR preview: use test webhooks only, never real credentials\. Demo data resets on redeploy\./);
			assert.doesNotMatch(html, /Demo access/);
			assert.doesNotMatch(html, /aria-label="Sign-in information"/);
			assert.equal((await fetch(f.url + "/api/preview/receiver", { method: "POST", body: "synthetic event" })).status, 204);
			// The demo target's health check uses the same receiver.
			assert.equal((await fetch(f.url + "/api/preview/receiver")).status, 204);
			assert.match(html, /never real credentials/);
		},
		{ preview: true },
	);
	await nextFixture(
		async (f) => {
			await f.db.query("INSERT INTO payloadbay.installation(bootstrap_state) VALUES('complete') ON CONFLICT(singleton) DO UPDATE SET bootstrap_state='complete'");
			const html = await (await fetch(f.url + "/login")).text();
			assert.doesNotMatch(html, /PR preview/);
			assert.match(html, /Optional operator sign-in information/);
			assert.equal((await fetch(f.url + "/api/preview/receiver", { method: "POST" })).status, 404);
			assert.equal((await fetch(f.url + "/api/preview/receiver")).status, 404);
		},
		{ loginHint: "Optional operator sign-in information" },
	);
});

import { setGrant } from "../../packages/domain/src/membership.ts";
import { rolePermissions } from "../../packages/domain/src/authorization.ts";

test("U322 preview reviewer cannot be locked out by adding another owner then demoting the demo account", async () => {
	await authFixture(async (f) => {
		const config = fixtureConfig(f);
		const identity = createAuth(f.pool, config);
		const previous = process.env.IS_PREVIEW;
		try {
			await seedPreviewDemo(f.pool, config, identity, { IS_PREVIEW: "true", NODE_ENV: "development" });
			const owner = (await f.db.query('SELECT id FROM auth."user" WHERE email=$1', ["reviewer@preview.payloadbay.test"])).rows[0].id;
			const instance = (await f.db.query("SELECT id FROM payloadbay.installation")).rows[0].id;
			const other = (await identity.api.createUser({ body: { email: "other@preview.payloadbay.test", name: "Other Reviewer" } })).user;
			await f.db.query("INSERT INTO payloadbay.admission(installation_id,user_id,active) VALUES($1,$2,true)", [instance, other.id]);
			const scope = { type: "instance" as const, id: instance };
			await setGrant(
				f.pool,
				{ userId: owner },
				{
					scope,
					userId: other.id,
					role: "owner",
					permissions: rolePermissions.owner,
					expectedVersion: null,
				},
			);
			const version = (await f.db.query("SELECT version FROM payloadbay.grant_record WHERE user_id=$1 AND scope_type='instance'", [owner])).rows[0].version;
			process.env.IS_PREVIEW = "true";
			await assert.rejects(
				setGrant(
					f.pool,
					{ userId: owner },
					{
						scope,
						userId: owner,
						role: "viewer",
						permissions: rolePermissions.viewer,
						expectedVersion: version,
					},
				),
				/Preview reviewer access cannot be removed/,
			);
		} finally {
			if (previous === undefined) delete process.env.IS_PREVIEW;
			else process.env.IS_PREVIEW = previous;
			await identity.close();
		}
	});
});
