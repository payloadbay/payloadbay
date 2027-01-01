import test from "node:test";
import assert from "node:assert/strict";
import { authFixture, fixtureConfig, identity, setupSecret } from "../helpers/auth-fixtures.ts";
import { bootstrapOwner } from "../../packages/domain/src/bootstrap.ts";

test("FT09a self-hosted organizations default to local unlimited commercial policy", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { resolveOrganizationPolicy } = await import("../../packages/domain/src/organization-policy.ts");
		const policy = await resolveOrganizationPolicy(pool, setup.organizationId);
		assert.equal(policy.deploymentMode, "self_hosted");
		assert.equal(policy.limits.workspaces, null);
		assert.equal(policy.limits.projects, null);
		assert.equal(policy.limits.admission, null);
		assert.equal(policy.version, 0);
		assert.equal(policy.processingConcurrency, 4);
	});
});

test("FT09b hosted policy cannot silently become unlimited when missing or malformed", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { resolveOrganizationPolicy } = await import("../../packages/domain/src/organization-policy.ts");
		await db.query("UPDATE payloadbay.installation SET deployment_mode='hosted'");
		await assert.rejects(resolveOrganizationPolicy(pool, setup.organizationId), { code: "organization_policy_required" });
		await db.query("INSERT INTO payloadbay.organization_policy(organization_id,limits,updated_by) VALUES($1,'{}','operator')", [setup.organizationId]);
		await assert.rejects(resolveOrganizationPolicy(pool, setup.organizationId), { code: "organization_policy_invalid" });
	});
});

test("FT09c only an instance operator can write optimistic audited organization policy", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		await identity(db, "customer");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { rolePermissions } = await import("../../packages/domain/src/authorization.ts");
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'customer')", [setup.installationId]);
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('customer','organization',$1,'owner',$2)", [setup.organizationId, rolePermissions.owner]);
		const { setOrganizationPolicy } = await import("../../packages/domain/src/organization-policy.ts");
		const input = {
			organizationId: setup.organizationId,
			expectedVersion: 0,
			limits: { workspaces: 1, projects: 2, admission: null },
			processingConcurrency: 2,
		};
		await assert.rejects(setOrganizationPolicy(pool, { userId: "customer" }, input), { code: "forbidden" });
		const saved = await setOrganizationPolicy(pool, { userId: "operator" }, input);
		assert.equal(saved.version, 1);
		await assert.rejects(setOrganizationPolicy(pool, { userId: "operator" }, input), { code: "version_conflict" });
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.organization_policy_revision")).rows[0].n, 1);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.audit WHERE operation='organization.policy.updated'")).rows[0].n, 1);
		await assert.rejects(db.query("UPDATE payloadbay.organization_policy_revision SET snapshot='{}'"), /immutable history/);
	});
});

test("FT09d concurrent resource creation cannot overspend the last organization slot", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { setOrganizationPolicy } = await import("../../packages/domain/src/organization-policy.ts");
		const { createResource } = await import("../../packages/domain/src/resources.ts");
		await setOrganizationPolicy(
			pool,
			{ userId: "operator" },
			{
				organizationId: setup.organizationId,
				expectedVersion: 0,
				limits: { workspaces: 2, projects: null, admission: null },
				processingConcurrency: 4,
			},
		);
		const results = await Promise.allSettled(
			["a", "b"].map((slug) =>
				createResource(
					pool,
					{ userId: "operator" },
					{
						type: "workspace",
						parentId: setup.organizationId,
						name: slug,
						slug,
					},
				),
			),
		);
		assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
		assert.equal((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason.code, "organization_limit_reached");
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.workspace WHERE organization_id=$1", [setup.organizationId])).rows[0].n, 2);
	});
});

test("FT09f project ceilings stay inside their organization", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { setOrganizationPolicy } = await import("../../packages/domain/src/organization-policy.ts");
		const { createResource } = await import("../../packages/domain/src/resources.ts");
		await setOrganizationPolicy(
			pool,
			{ userId: "operator" },
			{
				organizationId: setup.organizationId,
				expectedVersion: 0,
				limits: { workspaces: null, projects: 1, admission: null },
				processingConcurrency: 4,
			},
		);
		const results = await Promise.allSettled(
			["a", "b"].map((slug) =>
				createResource(
					pool,
					{ userId: "operator" },
					{
						type: "project",
						parentId: setup.workspaceId,
						name: slug,
						slug,
					},
				),
			),
		);
		assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
		const other = await createResource(
			pool,
			{ userId: "operator" },
			{
				type: "organization",
				parentId: setup.installationId,
				name: "Other",
				slug: "other",
			},
		);
		const workspace = await createResource(
			pool,
			{ userId: "operator" },
			{
				type: "workspace",
				parentId: other.id,
				name: "Team",
				slug: "team",
			},
		);
		assert.ok(
			await createResource(
				pool,
				{ userId: "operator" },
				{
					type: "project",
					parentId: workspace.id,
					name: "Project",
					slug: "project",
				},
			),
		);
	});
});

test("FT11a policy reads require organization visibility independently of operator writes", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		await identity(db, "outsider");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'outsider')", [setup.installationId]);
		const { readOrganizationPolicy } = await import("../../packages/domain/src/organization-policy.ts");
		assert.equal((await readOrganizationPolicy(pool, { userId: "operator" }, setup.organizationId)).organizationId, setup.organizationId);
		await assert.rejects(readOrganizationPolicy(pool, { userId: "outsider" }, setup.organizationId), { code: "forbidden" });
	});
});

test("FT09g clearing and reapplying a quota window retains accepted usage and rollback releases its slot", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { setOrganizationPolicy, admissionRefusal } = await import("../../packages/domain/src/organization-policy.ts");
		const { recordUsage } = await import("../../packages/domain/src/usage.ts");
		const { transaction } = await import("../../packages/domain/src/db.ts");
		const admission = { limit: 2, from: new Date(Date.now() - 60000).toISOString(), to: new Date(Date.now() + 60000).toISOString() };
		const policy = {
			organizationId: setup.organizationId,
			expectedVersion: 0,
			limits: { workspaces: null, projects: null, admission },
			processingConcurrency: 4,
		};
		await setOrganizationPolicy(pool, { userId: "operator" }, policy);
		await assert.rejects(
			transaction(pool, async (client) => {
				assert.equal(await admissionRefusal(client, setup.organizationId), null);
				await recordUsage(client, { organizationId: setup.organizationId, metric: "ingress.accepted", sourceKey: "rolled-back" });
				throw Error("fixture_rollback");
			}),
			/fixture_rollback/,
		);
		assert.equal((await db.query("SELECT quantity::text FROM payloadbay.admission_window_counter")).rows[0].quantity, "0");
		await transaction(pool, (client) => recordUsage(client, { organizationId: setup.organizationId, metric: "ingress.accepted", sourceKey: "first" }));
		await setOrganizationPolicy(pool, { userId: "operator" }, { ...policy, expectedVersion: 1, limits: { ...policy.limits, admission: null } });
		await transaction(pool, (client) => recordUsage(client, { organizationId: setup.organizationId, metric: "ingress.accepted", sourceKey: "while-unlimited" }));
		await setOrganizationPolicy(pool, { userId: "operator" }, { ...policy, expectedVersion: 2 });
		assert.equal((await db.query("SELECT quantity::text FROM payloadbay.admission_window_counter")).rows[0].quantity, "2");
		assert.equal(await transaction(pool, (client) => admissionRefusal(client, setup.organizationId)), "organization_admission_limit");
		await setOrganizationPolicy(
			pool,
			{ userId: "operator" },
			{
				...policy,
				expectedVersion: 3,
				limits: {
					...policy.limits,
					admission: {
						...admission,
						limit: 100,
						from: "2020-01-01T00:00:00Z",
						to: "2020-02-01T00:00:00Z",
					},
				},
			},
		);
		assert.equal(await transaction(pool, (client) => admissionRefusal(client, setup.organizationId)), "organization_admission_limit");
	});
});

test("FT09h a plan counts one UTC calendar month and starts again with the next", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { setOrganizationPolicy, resolveOrganizationPolicy, admissionRefusal } = await import("../../packages/domain/src/organization-policy.ts");
		const { recordUsage, readOrganizationUsage } = await import("../../packages/domain/src/usage.ts");
		const { transaction } = await import("../../packages/domain/src/db.ts");
		const { planMonth, planPresets } = await import("../../packages/contracts/src/plans.ts");
		const month = planMonth(new Date());
		const operator = { userId: "operator" };

		const refusal = () => transaction(pool, (client) => admissionRefusal(client, setup.organizationId));

		// Last month's events never count against this one.
		await db.query("INSERT INTO payloadbay.usage_fact(organization_id,metric,source_key,occurred_at) SELECT $1,'ingress.accepted','old-'||n,$2::timestamptz-interval '1 second' FROM generate_series(1,5) n", [setup.organizationId, month.from]);
		await transaction(pool, (client) => recordUsage(client, { organizationId: setup.organizationId, metric: "ingress.accepted", sourceKey: "before-plan" }));
		const policy = { organizationId: setup.organizationId, limits: { workspaces: null, projects: null, admission: null }, processingConcurrency: 4 };
		await setOrganizationPolicy(pool, operator, { ...policy, expectedVersion: 0, plan: { ...planPresets.free, monthlyEvents: 2 } });
		assert.equal(await refusal(), null, "One of two events is used");
		await transaction(pool, (client) => recordUsage(client, { organizationId: setup.organizationId, metric: "ingress.accepted", sourceKey: "second" }));
		assert.equal(await refusal(), "organization_plan_limit");
		assert.equal((await readOrganizationUsage(pool, operator, setup.organizationId, { from: month.from, to: month.to })).currentMonth.used, "2");

		// Saving other limits keeps the plan; only null removes it.
		await setOrganizationPolicy(pool, operator, { ...policy, expectedVersion: 1 });
		assert.equal((await resolveOrganizationPolicy(pool, setup.organizationId)).plan?.monthlyEvents, 2);
		await setOrganizationPolicy(pool, operator, { ...policy, expectedVersion: 2, plan: planPresets.starter });
		assert.equal(await refusal(), null, "A bigger plan opens the same month again");
		await setOrganizationPolicy(pool, operator, { ...policy, expectedVersion: 3, plan: null });
		assert.equal((await resolveOrganizationPolicy(pool, setup.organizationId)).plan, null);
		assert.equal(await refusal(), null);
	});
});

test("FT09i plan months follow UTC across the year", async () => {
	const { planMonth } = await import("../../packages/contracts/src/plans.ts");
	assert.deepEqual(planMonth(new Date("2026-12-31T23:59:59.999Z")), { from: "2026-12-01T00:00:00.000Z", to: "2027-01-01T00:00:00.000Z" });
	assert.deepEqual(planMonth(new Date("2027-01-01T00:00:00Z")), { from: "2027-01-01T00:00:00.000Z", to: "2027-02-01T00:00:00.000Z" });
});

test("FT09j owners are warned by mail once at 80 % and once when the events are used up", async () => {
	await authFixture(async (fixture) => {
		const { pool, db } = fixture;
		await identity(db, "operator");
		await identity(db, "viewer");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'viewer')", [setup.installationId]);
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('viewer','organization',$1,'viewer',ARRAY['metadata.read','notifications.read'])", [setup.organizationId]);
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('operator','organization',$1,'owner',ARRAY['metadata.read','notifications.read']) ON CONFLICT DO NOTHING", [setup.organizationId]);
		const { setOrganizationPolicy, admissionRefusal } = await import("../../packages/domain/src/organization-policy.ts");
		const { reconcilePlanUsage, queuePlanUsageMails } = await import("../../packages/domain/src/plan-notices.ts");
		const { recordUsage } = await import("../../packages/domain/src/usage.ts");
		const { transaction } = await import("../../packages/domain/src/db.ts");
		const { platformJobTask } = await import("../../apps/worker/src/tasks/platform-job.ts");
		const config = fixtureConfig(fixture);
		const policy = { organizationId: setup.organizationId, limits: { workspaces: null, projects: null, admission: null }, processingConcurrency: 4 };
		await setOrganizationPolicy(pool, { userId: "operator" }, { ...policy, expectedVersion: 0, plan: { id: "free", monthlyEvents: 10, retentionDays: 3 } });

		let sent = 0;

		const accept = async (count: number) => {
			for (let index = 0; index < count; index++)
				await transaction(pool, async (client) => {
					assert.equal(await admissionRefusal(client, setup.organizationId), null);
					await recordUsage(client, { organizationId: setup.organizationId, metric: "ingress.accepted", sourceKey: `event-${sent++}` });
				});
		};

		const tick = async () => {
			let queued = 0;
			for (const id of await reconcilePlanUsage(pool)) queued += await queuePlanUsageMails(pool, id, config.encryptionKey, config.publicUrl);

			return queued;
		};

		await accept(7);
		assert.equal(await tick(), 0);
		await accept(1);
		assert.equal(await tick(), 1, "Only the owner gets the mail");
		assert.equal(await tick(), 0, "The same warning is not sent again");
		const job = (await db.query("SELECT id,generation FROM payloadbay.platform_job WHERE kind='notification_mail'")).rows[0];
		await platformJobTask(pool, config)({ jobId: job.id, generation: job.generation });
		assert.equal((await db.query("SELECT state FROM payloadbay.platform_job WHERE id=$1", [job.id])).rows[0].state, "succeeded");
		await accept(2);
		assert.equal(await tick(), 1, "The used-up limit is a notice of its own");
		const active = (await db.query("SELECT severity,revision FROM payloadbay.notification_incident WHERE status='active' AND kind='organization.plan-usage'")).rows;
		assert.equal(active.length, 1);
		assert.equal(active[0].severity, "critical");

		// A mail that was still waiting when the plan grew says nothing true any more.
		await setOrganizationPolicy(pool, { userId: "operator" }, { ...policy, expectedVersion: 1, plan: { id: "starter", monthlyEvents: 250000, retentionDays: 7 } });
		assert.equal(await tick(), 0);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.notification_incident WHERE status='active' AND kind='organization.plan-usage'")).rows[0].n, 0);
		const waiting = (await db.query("SELECT id,generation FROM payloadbay.platform_job WHERE kind='notification_mail' AND state='queued'")).rows[0];
		await platformJobTask(pool, config)({ jobId: waiting.id, generation: waiting.generation });
		assert.equal((await db.query("SELECT state FROM payloadbay.platform_job WHERE id=$1", [waiting.id])).rows[0].state, "expired");
	});
});

test("FT09k with paid extra events the notice says they are charged, and is critical only at the customer's own limit", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const { organizationId } = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { setOrganizationPolicy } = await import("../../packages/domain/src/organization-policy.ts");
		const { reconcilePlanUsage } = await import("../../packages/domain/src/plan-notices.ts");
		const { planMonth } = await import("../../packages/contracts/src/plans.ts");
		await setOrganizationPolicy(
			pool,
			{ userId: "operator" },
			{
				organizationId,
				limits: { workspaces: null, projects: null, admission: null },
				processingConcurrency: 4,
				expectedVersion: 0,
				plan: { id: "starter", monthlyEvents: 10, retentionDays: 7 },
			},
		);
		await db.query("INSERT INTO payloadbay.organization_subscription(subscription_id,organization_id,customer_id,plan,status,remote_updated_at,charges_extra_events) VALUES('sub_1',$1,'cust_1','starter','active',clock_timestamp(),true)", [organizationId]);

		const notice = async (used: number, limit: number | null) => {
			const month = planMonth(new Date());
			await db.query("UPDATE payloadbay.organization_subscription SET extra_events_limit=$1", [limit]);
			await db.query("INSERT INTO payloadbay.admission_window_counter(organization_id,window_start,window_end,quantity) VALUES($1,$2,$3,$4) ON CONFLICT(organization_id,window_start,window_end) DO UPDATE SET quantity=EXCLUDED.quantity", [organizationId, month.from, month.to, used]);
			await reconcilePlanUsage(pool);
			const rows = (await db.query("SELECT severity,subject,redacted_data->>'message' AS message FROM payloadbay.notification_incident WHERE status='active' AND kind='organization.plan-usage'")).rows;
			assert.equal(rows.length, 1);

			return rows[0] as { severity: string; subject: string; message: string };
		};

		assert.match((await notice(8, null)).message, /each extra event is charged/);
		assert.match((await notice(8, 0)).message, /new requests are rejected/);
		const charged = await notice(12, null);
		assert.deepEqual([charged.severity, charged.subject], ["warning", "Included events used up"]);
		assert.match(charged.message, /New requests are still accepted/);
		const stopped = await notice(15, 5);
		assert.deepEqual([stopped.severity, stopped.subject], ["critical", "Monthly events used up"]);
		assert.match(stopped.message, /the 5 extra events you allowed are used\. New requests are rejected with status 429/);
	});
});
