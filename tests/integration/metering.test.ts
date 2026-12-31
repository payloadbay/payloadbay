import test from "node:test";
import assert from "node:assert/strict";
import { authFixture, identity, setupSecret } from "../helpers/auth-fixtures.ts";
import { bootstrapOwner } from "../../packages/domain/src/bootstrap.ts";
import { transaction } from "../../packages/domain/src/db.ts";

test("FT07a duplicate usage facts increment durable totals only once", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { recordUsage } = await import("../../packages/domain/src/usage.ts");
		const input = {
			organizationId: setup.organizationId,
			workspaceId: setup.workspaceId,
			metric: "ingress.recorded" as const,
			sourceKey: "fixture-event",
		};
		await Promise.all(Array.from({ length: 8 }, () => transaction(pool, (client) => recordUsage(client, input))));
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.usage_fact")).rows[0].n, 1);
		assert.equal((await db.query("SELECT quantity::text FROM payloadbay.usage_counter WHERE organization_id=$1 AND metric=$2", [setup.organizationId, input.metric])).rows[0].quantity, "1");
		await assert.rejects(db.query("UPDATE payloadbay.usage_fact SET quantity=2"), /immutable history/);
	});
});

test("FT07b an enclosing rollback removes facts and both durable rollups", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { recordUsage } = await import("../../packages/domain/src/usage.ts");
		await assert.rejects(
			transaction(pool, async (client) => {
				await recordUsage(client, { organizationId: setup.organizationId, metric: "ingress.recorded", sourceKey: "rolled-back-event" });
				throw Error("fixture_rollback");
			}),
			/fixture_rollback/,
		);
		for (const table of ["usage_fact", "usage_counter", "usage_hour"]) assert.equal((await db.query(`SELECT count(*)::int AS n FROM payloadbay.${table}`)).rows[0].n, 0);
	});
});

test("FT07c usage attribution cannot mix an organization with another organization's workspace", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { createResource } = await import("../../packages/domain/src/resources.ts");
		const { recordUsage } = await import("../../packages/domain/src/usage.ts");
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
		await assert.rejects(
			transaction(pool, (client) =>
				recordUsage(client, {
					organizationId: other.id,
					workspaceId: setup.workspaceId,
					metric: "ingress.recorded",
					sourceKey: "wrong-tenant",
				}),
			),
			{ code: "23503" },
		);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.usage_fact")).rows[0].n, 0);
	});
});

test("FT07d usage windows are UTC, half-open, authorized and reconcile with durable rollups", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { recordUsage, readOrganizationUsage } = await import("../../packages/domain/src/usage.ts");
		await transaction(pool, (client) => recordUsage(client, { organizationId: setup.organizationId, metric: "ingress.recorded", sourceKey: "retained-counter" }));
		const fact = (await db.query("SELECT occurred_at FROM payloadbay.usage_fact")).rows[0];
		const from = fact.occurred_at.toISOString();
		const to = new Date(fact.occurred_at.getTime() + 1000).toISOString();
		const report = await readOrganizationUsage(pool, { userId: "operator" }, setup.organizationId, { from, to });
		assert.equal(report.metrics["ingress.recorded"].window, "1");
		assert.equal(report.metrics["ingress.recorded"].lifetime, "1");
		assert.equal(report.metrics["execution.failed"].window, "0");
		const excluded = await readOrganizationUsage(pool, { userId: "operator" }, setup.organizationId, { from: new Date(fact.occurred_at.getTime() - 1000).toISOString(), to: from });
		assert.equal(excluded.metrics["ingress.recorded"].window, "0");
		await identity(db, "outsider");
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'outsider')", [setup.installationId]);
		await assert.rejects(readOrganizationUsage(pool, { userId: "outsider" }, setup.organizationId, { from, to }), { code: "forbidden" });
		await assert.rejects(readOrganizationUsage(pool, { userId: "operator" }, setup.organizationId, { from: to, to: from }), { code: "invalid_usage_window" });
		await assert.rejects(readOrganizationUsage(pool, { userId: "operator" }, setup.organizationId, { from: "2026-01-01T01:00:00+01:00", to }), { code: "invalid_usage_window" });
		const reconciliation = await db.query("SELECT c.quantity::text AS total, (SELECT sum(quantity)::text FROM payloadbay.usage_fact f WHERE f.organization_id=c.organization_id AND f.metric=c.metric) AS facts, (SELECT sum(quantity)::text FROM payloadbay.usage_hour h WHERE h.organization_id=c.organization_id AND h.metric=c.metric) AS hours FROM payloadbay.usage_counter c");
		assert.deepEqual(reconciliation.rows, [{ total: "1", facts: "1", hours: "1" }]);
	});
});

test("FT07e removing event history cannot cascade into retained usage facts or totals", async () => {
	await authFixture(async ({ pool, db }) => {
		const { seedScope, seedEvent } = await import("../helpers/domain-fixtures.ts");
		const { rolePermissions } = await import("../../packages/domain/src/authorization.ts");
		const { recordEndpointUsage, readOrganizationUsage, recordUsage } = await import("../../packages/domain/src/usage.ts");
		await identity(db, "fixture-owner");
		const scope = await seedScope(db);
		await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, rolePermissions.owner]);
		const eventId = await seedEvent(db, scope);
		await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id) VALUES($1,$2,$3)", [eventId, scope.endpoint, scope.publication]);
		await transaction(pool, (client) => recordEndpointUsage(client, scope.endpoint, "ingress.recorded", eventId));
		const window = { from: new Date(Date.now() - 60000).toISOString(), to: new Date(Date.now() + 60000).toISOString() };
		const before = await readOrganizationUsage(pool, { userId: "fixture-owner" }, scope.organization, window);
		// Owner-only fixture maintenance removes the entire source graph. No runtime role receives TRUNCATE.
		await db.query("TRUNCATE payloadbay.event CASCADE");
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.event")).rows[0].n, 0);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.execution")).rows[0].n, 0);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.usage_fact")).rows[0].n, 1);
		assert.deepEqual(await readOrganizationUsage(pool, { userId: "fixture-owner" }, scope.organization, window), before);
		assert.equal(
			await transaction(pool, (client) =>
				recordUsage(client, {
					organizationId: scope.organization,
					workspaceId: scope.workspace,
					projectId: scope.project,
					metric: "ingress.recorded",
					sourceKey: eventId,
				}),
			),
			false,
		);
		assert.equal((await db.query("SELECT quantity::text FROM payloadbay.usage_counter WHERE metric='ingress.recorded'")).rows[0].quantity, "1");
	});
});

test("FT07f usage report carries current resource counts and the acceptance window use", async () => {
	await authFixture(async ({ pool, db }) => {
		await identity(db, "operator");
		const setup = await bootstrapOwner(pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const { recordUsage, readOrganizationUsage } = await import("../../packages/domain/src/usage.ts");
		const { setOrganizationPolicy } = await import("../../packages/domain/src/organization-policy.ts");
		const window = { from: new Date(Date.now() - 3600000).toISOString(), to: new Date(Date.now() + 3600000).toISOString() };
		const range = { from: window.from, to: window.to };
		await db.query("INSERT INTO payloadbay.project(workspace_id,name,slug,owner_user_id) VALUES($1,'Meter','meter','operator')", [setup.workspaceId]);
		const unlimited = await readOrganizationUsage(pool, { userId: "operator" }, setup.organizationId, range);
		assert.deepEqual(unlimited.resources, { workspaces: 1, projects: 1 });
		assert.equal(unlimited.admission, null);
		await setOrganizationPolicy(
			pool,
			{ userId: "operator" },
			{
				organizationId: setup.organizationId,
				expectedVersion: 0,
				limits: { workspaces: 3, projects: 5, admission: { limit: 10, ...window } },
				processingConcurrency: 4,
			},
		);
		await transaction(pool, (client) => recordUsage(client, { organizationId: setup.organizationId, metric: "ingress.accepted", sourceKey: "meter-1" }));
		await transaction(pool, (client) => recordUsage(client, { organizationId: setup.organizationId, metric: "ingress.accepted", sourceKey: "meter-2" }));
		assert.deepEqual((await readOrganizationUsage(pool, { userId: "operator" }, setup.organizationId, range)).admission, { ...window, used: "2" });
		await db.query("UPDATE payloadbay.project SET archived_at=now()");
		assert.deepEqual((await readOrganizationUsage(pool, { userId: "operator" }, setup.organizationId, range)).resources, { workspaces: 1, projects: 0 });
		await db.query("UPDATE payloadbay.workspace SET archived_at=now()");
		assert.deepEqual((await readOrganizationUsage(pool, { userId: "operator" }, setup.organizationId, range)).resources, { workspaces: 0, projects: 0 });
	});
});

test("FT07g measured compute adds up per window, month and lifetime and is never rewritten", async () => {
	await authFixture(async ({ pool, db }) => {
		const { seedScope } = await import("../helpers/domain-fixtures.ts");
		const { recordComputeUsage, saveComputeUsage } = await import("../../packages/domain/src/compute-usage.ts");
		const { readOrganizationUsage } = await import("../../packages/domain/src/usage.ts");
		const { usageReportSchema } = await import("../../packages/contracts/src/usage.ts");
		await identity(db, "operator");
		const scope = await seedScope(db);
		const organizationId = scope.organization as string;
		await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'operator')", [scope.installation]);
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('operator','organization',$1,'viewer',ARRAY['metadata.read'])", [organizationId]);
		const usage = {
			runs: 2,
			cpuMs: 30,
			wallMs: 80,
			memoryMibMs: 5000,
		};
		const origin = { source: "processing" as const, endpointId: scope.endpoint };
		await Promise.all(Array.from({ length: 8 }, () => transaction(pool, (client) => recordComputeUsage(client, origin, usage))));
		await saveComputeUsage(pool, origin, {
			runs: 0,
			cpuMs: 0,
			wallMs: 0,
			memoryMibMs: 0,
		});
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.compute_usage")).rows[0].n, 8, "nothing is stored when no script ran");
		await assert.rejects(
			transaction(pool, async (client) => {
				await recordComputeUsage(client, origin, usage);
				throw Error("fixture rollback");
			}),
			/fixture rollback/,
		);
		await db.query("INSERT INTO payloadbay.usage_hour(organization_id,metric,window_start,quantity) VALUES($1,'compute.cpu_ms',date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'-interval '1 hour',7),($1,'compute.cpu_ms',now()-interval '2 years',9)", [organizationId]);

		const total = {
			runs: "16",
			cpuMs: "240",
			wallMs: "640",
			memoryMibMs: "40000",
		};
		const report = await readOrganizationUsage(pool, { userId: "operator" }, organizationId, { from: new Date(Date.now() - 3600000).toISOString(), to: new Date(Date.now() + 3600000).toISOString() });
		assert.deepEqual(report.compute, { lifetime: total, window: total });
		assert.equal(report.months.length, 2, "months older than a year are left out");
		assert.deepEqual(report.months[0].compute, total);
		assert.equal(report.months[1].compute.cpuMs, "7");
		assert.ok(report.months[0].month > report.months[1].month, "the newest month comes first");
		assert.ok(usageReportSchema.safeParse(report).success, "the published response contract matches");
		const earlier = await readOrganizationUsage(pool, { userId: "operator" }, organizationId, { from: "2020-01-01T00:00:00Z", to: "2020-02-01T00:00:00Z" });
		assert.deepEqual(earlier.compute.window, {
			runs: "0",
			cpuMs: "0",
			wallMs: "0",
			memoryMibMs: "0",
		});
		await assert.rejects(db.query("UPDATE payloadbay.compute_usage SET cpu_ms=0"), /immutable history/);
	});
});
