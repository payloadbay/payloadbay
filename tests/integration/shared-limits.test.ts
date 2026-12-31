import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { PoolClient } from "pg";
import { planPresets } from "../../packages/contracts/src/plans.ts";
import { transaction } from "../../packages/domain/src/db.ts";
import { claimDueProbes } from "../../packages/domain/src/forwarding.ts";
import { ingressHttp } from "../../packages/domain/src/ingress-http.ts";
import { admissionRefusal, assertReplayCapacity, assertTargetCapacity, measureStorage } from "../../packages/domain/src/organization-policy.ts";
import { limitRequests } from "../../packages/domain/src/request-limits.ts";
import { recordUsage } from "../../packages/domain/src/usage.ts";
import { authFixture } from "../helpers/auth-fixtures.ts";
import { seedEvent, seedScope } from "../helpers/domain-fixtures.ts";

const usePlan = (db: PoolClient, organization: string, monthlyEvents: number) => db.query("INSERT INTO payloadbay.organization_policy(organization_id,version,limits,processing_concurrency,updated_by,plan) VALUES($1,1,$2,4,'operator',$3)", [organization, JSON.stringify({ workspaces: null, projects: null, admission: null }), JSON.stringify({ ...planPresets.free, monthlyEvents })]);

const addGroup = async (db: PoolClient, project: string) => (await db.query("INSERT INTO payloadbay.target_group(project_id,name) VALUES($1,'Shared') RETURNING id", [project])).rows[0].id as string;

const addTargets = (db: PoolClient, group: string, count: number, url: string) => db.query("INSERT INTO payloadbay.target(group_id,name,kind,position,enabled,delivery_url,health_url,health_interval_seconds,health_timeout_ms,delivery_timeout_ms) SELECT $1,'t'||n,'http',n,true,$3,$3,3600,5000,5000 FROM generate_series(1,$2::int) n", [group, count, url]);

test("a script does not run for an event the plan no longer has room for", async () => {
	await authFixture(async ({ pool, db }) => {
		const scope = await seedScope(db);
		await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await usePlan(db, scope.organization, 1);
		const key = (await db.query("SELECT ingress_key FROM payloadbay.endpoint WHERE id=$1", [scope.endpoint])).rows[0].ingress_key;
		let runs = 0;
		let answer: Record<string, string> = {};

		const send = (headers: Record<string, string> = {}) =>
			ingressHttp(pool, new Request("https://fixture.test/ingress/" + key, { method: "POST", body: "fixture", headers }), key, {
				encryptionKey: "fixture-key",
				run: async (options) => {
					runs++;
					assert.equal(options.group, scope.organization, "the script service learns whose run it is");

					return {
						decision: { kind: "respondOnly", response: { status: 200, body: "ok", headers: answer } },
						logs: [],
						durationMs: 1,
						peakRssBytes: 1,
					};
				},
			});

		answer = {
			location: "https://elsewhere.test/",
			"clear-site-data": '"*"',
			"service-worker-allowed": "/",
			"x-kept": "yes",
		};
		const called = await send();
		assert.equal(called.status, 200);
		assert.equal(called.headers.get("x-kept"), "yes");
		assert.equal(called.headers.get("location"), "https://elsewhere.test/", "a calling service may be redirected");
		assert.equal(called.headers.get("clear-site-data"), null);
		assert.equal(called.headers.get("service-worker-allowed"), null);
		assert.equal((await send({ "sec-fetch-mode": "navigate" })).headers.get("location"), null, "a browser is not sent elsewhere");
		assert.equal(runs, 2);

		await transaction(pool, (client) => admissionRefusal(client, scope.organization));
		await transaction(pool, (client) => recordUsage(client, { organizationId: scope.organization, metric: "ingress.accepted", sourceKey: "first" }));
		assert.equal((await send()).status, 429);
		assert.equal(runs, 2, "no compute is spent on a refused event");
	});
});

test("stored events, targets and replays of an organization on a plan have an upper limit", async () => {
	await authFixture(async ({ pool, db }) => {
		const scope = await seedScope(db);
		await seedEvent(db, scope);

		const refusal = (bytes: number) => transaction(pool, (client) => admissionRefusal(client, scope.organization, bytes));

		const targets = () => transaction(pool, (client) => assertTargetCapacity(client, scope.project));

		const replays = () => transaction(pool, (client) => assertReplayCapacity(client, scope.project));

		const group = await addGroup(db, scope.project);
		await addTargets(db, group, 200, "https://fixture.test/");
		await db.query("INSERT INTO payloadbay.usage_hour(organization_id,metric,window_start,quantity) VALUES($1,'execution.replayed',date_trunc('hour',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',10000)", [scope.organization]);
		assert.equal(await refusal(10_000_000), null, "without a plan nothing is limited");
		await targets();
		await replays();

		await usePlan(db, scope.organization, 2);
		await measureStorage(pool, scope.organization);
		assert.equal(await refusal(65536), null);
		assert.equal(await refusal(65536), "organization_storage_limit", "what was accepted since the last measurement counts too");
		assert.equal(await refusal(100), null, "a small event still fits");
		await assert.rejects(targets(), { code: "organization_limit_reached" });
		await assert.rejects(replays(), { code: "replay_limit" });
		await db.query("UPDATE payloadbay.usage_hour SET quantity=9999");
		await replays();
	});
});

test("slow targets of one organization do not hold up the checks of another", async () => {
	await authFixture(async ({ pool, db }) => {
		const held: (() => void)[] = [];
		const server = createServer((request, response) => {
			if (request.url === "/slow") held.push(() => response.end());
			else response.end();
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
		try {
			const scope = await seedScope(db);
			await addTargets(db, await addGroup(db, scope.project), 45, base + "/slow");
			await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'other')", [scope.installation]);
			const organization = (await db.query("INSERT INTO payloadbay.organization(installation_id,name,slug,owner_user_id) VALUES($1,'Other','other','other') RETURNING id", [scope.installation])).rows[0].id;
			const workspace = (await db.query("INSERT INTO payloadbay.workspace(installation_id,organization_id,name,slug,owner_user_id) VALUES($1,$2,'Other','other','other') RETURNING id", [scope.installation, organization])).rows[0].id;
			const project = (await db.query("INSERT INTO payloadbay.project(workspace_id,name,slug,owner_user_id) VALUES($1,'Other','other','other') RETURNING id", [workspace])).rows[0].id;

			const first = await claimDueProbes(pool, "fixture-key");
			assert.equal(first.claimed, 20);
			assert.equal((await claimDueProbes(pool, "fixture-key")).claimed, 0, "twenty checks of one organization at a time");
			await addTargets(db, await addGroup(db, project), 1, base + "/fast");
			const second = await claimDueProbes(pool, "fixture-key");
			assert.equal(second.claimed, 1);
			await second.finished;
			assert.equal((await db.query("SELECT healthy FROM payloadbay.target WHERE health_url LIKE '%/fast'")).rows[0].healthy, true);
			while (held.length < 20) await new Promise((resolve) => setTimeout(resolve, 10));
			held.splice(0).forEach((answer) => answer());
			await first.finished;
			const third = await claimDueProbes(pool, "fixture-key");
			assert.equal(third.claimed, 20, "finished checks make room");
			while (held.length < 20) await new Promise((resolve) => setTimeout(resolve, 10));
			held.splice(0).forEach((answer) => answer());
			await third.finished;
		} finally {
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
		}
	});
});

test("requests are counted per key and minute, and delivery jobs name their organization", async () => {
	await authFixture(async ({ pool, db }) => {
		for (let i = 0; i < 2; i++) await limitRequests(pool, { "test:a": 2, "test:shared": 10 }, "Wait");
		await assert.rejects(limitRequests(pool, { "test:a": 2, "test:shared": 10 }, "Wait"), { code: "request_limit", status: 429 });
		await limitRequests(pool, { "test:b": 2, "test:shared": 10 }, "Wait");

		const scope = await seedScope(db);
		const event = await seedEvent(db, scope);
		const execution = (await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id,state) VALUES($1,$2,$3,'queued') RETURNING id", [event, scope.endpoint, scope.publication])).rows[0].id;
		await db.query("SELECT payloadbay.enqueue('forward_event',$1::json,clock_timestamp(),'shared-limits',0::smallint)", [JSON.stringify({ executionId: execution })]);
		assert.deepEqual((await db.query("SELECT flags FROM graphile_worker.jobs WHERE key='shared-limits'")).rows[0].flags, { ["organization:" + scope.organization]: true });
	});
});

test("the delivery lane holds back an organization that uses its share while others wait", async () => {
	const { workerLanes } = await import("../../apps/worker/src/runner-lanes.ts");
	await authFixture(async ({ pool, db }) => {
		await seedScope(db);
		await db.query("INSERT INTO payloadbay.organization(installation_id,name,slug,owner_user_id) SELECT id,'Waiting','waiting','fixture-owner' FROM payloadbay.installation LIMIT 1");
		let release!: () => void;

		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});

		const lanes = workerLanes(
			pool,
			{
				process_event: async () => {},
				forward_event: () => blocked,
				platform_job: async () => {},
			},
			4,
		);
		for (const { forbiddenFlags } of lanes.slice(0, 2)) assert.ok(Array.isArray(typeof forbiddenFlags === "function" ? await forbiddenFlags() : forbiddenFlags));
		const lane = lanes[2]!;
		const forward = (lane.taskList as Record<string, (payload: unknown, helpers: unknown) => Promise<void>>).forward_event!;
		const heldBack = lane.forbiddenFlags as () => Promise<string[]>;
		const helpers = { job: { flags: { "organization:busy": true } } };
		const running = Array.from({ length: 3 }, () => forward({}, helpers));
		assert.deepEqual(await heldBack(), ["organization:busy"]);
		release();
		await Promise.all(running);
		assert.deepEqual(await heldBack(), []);
	});
});
