import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { closeServer } from "../helpers/http-server.ts";
import type { Pool, PoolClient } from "pg";
import { authFixture, fixtureConfig } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { targetGroupInput, targetGroupUpdateInput } from "../../packages/contracts/src/forwarding.ts";
import { routingLimits } from "../../packages/contracts/src/routing.ts";
import { receiveIngress } from "../../packages/domain/src/ingress.ts";
import { processEventTask } from "../../apps/worker/src/tasks/process-event.ts";
import { addTarget, createForwardEndpoint, createTargetGroup, getTargetGroup, listTargetGroups, probeDueTargets, removeTarget, updateTargetGroup } from "../../packages/domain/src/forwarding.ts";
import { eventDetails, listEvents } from "../../packages/domain/src/events.ts";
import { claimCraneDelivery, completeCraneDelivery, createTargetCraneCredential } from "../../packages/domain/src/crane.ts";
import { replayEvents } from "../../packages/domain/src/replay.ts";
import { replayEvent } from "../../packages/domain/src/replay.ts";
import { createHmac } from "node:crypto";
import { compile } from "../../apps/executor/src/compiler.ts";
import { execute } from "../../apps/executor/src/supervisor.ts";
import { getDraft } from "../../packages/domain/src/endpoints.ts";
import { publish, saveDraft } from "../../packages/domain/src/publication.ts";
import { createSecret } from "../../packages/domain/src/secrets.ts";
import { twitchTemplate } from "../../packages/script-sdk/src/templates/twitch.ts";

const owner = { userId: "fixture-owner" };
const key = "fixture-encryption-key-32-characters";

type Received = { method: string; headers: IncomingMessage["headers"]; body: Buffer };

/** A real receiving application with a health route and a delivery status the test can change. */
async function application(delivery = 200) {
	const state = { delivery, received: [] as Received[] };
	const server: Server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			if (request.url === "/health") return void response.writeHead(200).end("health");
			state.received.push({ method: request.method ?? "", headers: request.headers, body: Buffer.concat(chunks) });
			response.writeHead(state.delivery).end("delivery");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;

	const close = () => closeServer(server);

	receivers.push(close);

	return { state, base, close };
}

/** Receivers still open when a test ends, so a failed assertion cannot leave the process hanging. */
const receivers: (() => Promise<void>)[] = [];

test.afterEach(async () => {
	await Promise.all(receivers.splice(0).map((close) => close()));
});

/** The Crane endpoints as the Next routes expose them, over a real HTTP listener. */
async function core(pool: Pool) {
	const server: Server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", async () => {
			const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
			try {
				if (request.url === "/api/v1/crane/claim") {
					const delivery = await claimCraneDelivery(pool, token, key);

					return void (delivery ? response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(delivery)) : response.writeHead(204).end());
				}

				const id = /^\/api\/v1\/crane\/deliveries\/([^/]+)\/complete$/.exec(request.url ?? "")?.[1];
				const body = JSON.parse(Buffer.concat(chunks).toString());
				await completeCraneDelivery(pool, token, id!, body.leaseToken, body.result);
				response.writeHead(204).end();
			} catch (error) {
				response.writeHead((error as { status?: number }).status ?? 500).end();
			}
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

	return { url: "http://127.0.0.1:" + (server.address() as AddressInfo).port, close: () => closeServer(server) };
}

/** A Crane that keeps polling and delivers to its local receiver, like the agent's loop. */
function connectCrane(coreUrl: string, token: string, local: string) {
	let stopped = false;
	const loop = (async () => {
		while (!stopped) {
			const authorization = "Bearer " + token;
			const claim = await fetch(coreUrl + "/api/v1/crane/claim", { method: "POST", headers: { authorization } });
			if (claim.status === 200) {
				const envelope = await claim.json();
				const response = await fetch(local, {
					method: envelope.method,
					headers: envelope.headers,
					body: Buffer.from(envelope.bodyBase64, "base64"),
					redirect: "manual",
				});
				const result = { status: response.status, bodyBase64: Buffer.from(await response.arrayBuffer()).toString("base64"), contentType: response.headers.get("content-type") ?? "" };
				await fetch(coreUrl + "/api/v1/crane/deliveries/" + envelope.id + "/complete", { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify({ leaseToken: envelope.leaseToken, result }) });
			}

			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	})();

	const crane = {
		async stop() {
			stopped = true;
			await loop;
		},
	};
	running.push(crane);

	return crane;
}

const running: { stop(): Promise<void> }[] = [];

type Fixture = {
	pool: Pool;
	db: PoolClient;
	scope: Awaited<ReturnType<typeof seedScope>>;
	config: ReturnType<typeof fixtureConfig>;
	groupId: string;
	endpoint: { id: string; ingressKey: string };
};

async function fixture(run: (f: Fixture) => Promise<void>, mode?: "single" | "broadcast") {
	await authFixture(async (f) => {
		const scope = await seedScope(f.db);
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','instance',$1,'owner',$2)", [scope.installation, permissions]);
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		const group = await createTargetGroup(f.pool, owner, { projectId: scope.project, name: "app-instances", mode });
		const endpoint = await createForwardEndpoint(f.pool, owner, {
			projectId: scope.project,
			name: "Payments",
			slug: "payments",
			groupId: group.id,
		});
		try {
			await run({
				...f,
				scope,
				config: fixtureConfig(f),
				groupId: group.id,
				endpoint,
			});
		} finally {
			await Promise.all(running.splice(0).map((crane) => crane.stop()));
		}
	});
}

const noSandbox = async () => {
	throw Error("forwarding must never enter the sandbox");
};

/** Every execution of the newest event with its role and routing decision. */
const executions = async (pool: Pool) => (await pool.query("SELECT x.id,x.endpoint_id,x.dispatch_generation,x.role,x.state,x.copy_of_id,x.routing_decision,x.final_result FROM payloadbay.execution x ORDER BY x.created_at,x.role DESC,x.id")).rows;

/** A receiving application that accepts the connection and never answers, like a hung service. */
async function hanging() {
	const sockets = new Set<import("node:net").Socket>();
	const server: Server = createServer((request, response) => {
		if (request.url === "/health") return void response.writeHead(200).end("health");
		sockets.add(request.socket);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;

	const close = () =>
		new Promise<void>((resolve) => {
			for (const socket of sockets) socket.destroy();
			server.closeAllConnections();
			server.close(() => resolve());
		});

	receivers.push(close);

	return { base, close, hits: () => sockets.size };
}

const http = (pool: Pool, groupId: string, name: string, app: { base: string }, position?: number) =>
	addTarget(pool, owner, key, groupId, {
		name,
		position,
		deliveryUrl: app.base + "/hook",
		healthUrl: app.base + "/health",
	});

const json = (value: unknown) => Buffer.from(JSON.stringify(value));

/** Ingest one JSON event with extra headers and return its stored event id. */
async function ingest(pool: Pool, ingressKey: string, body: Buffer, headers: Record<string, string> = {}) {
	await receiveIngress(
		pool,
		{
			key: ingressKey,
			body,
			headers: { "content-type": "application/json", ...headers },
			method: "POST",
			url: "https://payloadbay.test/ingress/" + ingressKey,
		},
		{ encryptionKey: key, run: noSandbox },
	);

	return (await pool.query("SELECT id FROM payloadbay.event ORDER BY received_at DESC,id DESC LIMIT 1")).rows[0].id as string;
}

/** Run every waiting execution of one event once. */
async function runAll(pool: Pool, config: ReturnType<typeof fixtureConfig>, eventId: string) {
	for (const execution of (await pool.query("SELECT id,endpoint_id,dispatch_generation FROM payloadbay.execution WHERE event_id=$1 AND state IN ('queued','retry_wait') ORDER BY role DESC,created_at", [eventId])).rows) await processEventTask(pool, config)({ executionId: execution.id, endpointId: execution.endpoint_id, generation: execution.dispatch_generation });
}

const received = (...apps: { state: { received: unknown[] } }[]) => apps.map((app) => app.state.received.length);

test("RT01 the first matching rule decides, the decision is stored on the event and shown in the inspector", async () => {
	const production = await application();
	const preview = await application();
	const fallback = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		const a = await http(pool, groupId, "production", production, 1);
		const b = await http(pool, groupId, "preview-42", preview, 2);
		await http(pool, groupId, "fallback", fallback, 3);
		await probeDueTargets(pool, key);
		const group = await updateTargetGroup(pool, owner, {
			id: groupId,
			routingRules: [
				{
					name: "Preview 42",
					when: {
						source: "header",
						field: "X-Preview",
						operator: "equals",
						value: "42",
					},
					then: { type: "target", target: b.id },
				},
				{
					name: "Production",
					when: {
						source: "body",
						field: "env.name",
						operator: "equals",
						value: "production",
					},
					then: { type: "target", target: a.id },
				},
				{ name: "Never reached", when: { source: "header", field: "x-preview", operator: "exists" }, then: { type: "all" } },
			],
		});
		assert.equal(group.routingRules.length, 3);
		const first = await ingest(pool, endpoint.ingressKey, json({ env: { name: "production" } }), { "x-preview": "42" });
		await runAll(pool, config, first);
		assert.deepEqual(received(production, preview, fallback), [0, 1, 0], "the first rule wins even though a later one also matches");
		const stored = (await db.query("SELECT routing_decision FROM payloadbay.event WHERE id=$1", [first])).rows[0].routing_decision;
		assert.equal(stored.ruleIndex, 0);
		assert.equal(stored.ruleName, "Preview 42");
		assert.equal(stored.source, "rule");
		assert.equal(stored.groupVersion, group.version);
		assert.deepEqual(
			stored.targets.map((t: { name: string; role: string }) => [t.name, t.role]),
			[["preview-42", "primary"]],
		);
		const detail = await eventDetails(pool, owner, first);
		assert.equal((detail.routing as { ruleName: string }).ruleName, "Preview 42");

		const second = await ingest(pool, endpoint.ingressKey, json({ env: { name: "production" } }));
		await runAll(pool, config, second);
		assert.deepEqual(received(production, preview, fallback), [1, 1, 0], "the second rule matches a JSON body field");
		assert.equal((await eventDetails(pool, owner, second)).routing?.ruleIndex, 1);

		const third = await ingest(pool, endpoint.ingressKey, Buffer.from("not json"));
		await runAll(pool, config, third);
		assert.deepEqual(received(production, preview, fallback), [2, 1, 0], "no rule matches: the group mode (first healthy by position) applies");
		const decision = (await eventDetails(pool, owner, third)).routing as { source: string; ruleIndex: number | null; action: string };
		assert.deepEqual([decision.source, decision.ruleIndex, decision.action], ["mode", null, "first_healthy"]);
	});
	await production.close();
	await preview.close();
	await fallback.close();
});

test("RT02 conditional routing: matching events go to every target, the rest to one specific target", async () => {
	const stable = await application();
	const one = await application();
	const two = await application();
	await fixture(async ({ pool, config, groupId, endpoint }) => {
		await http(pool, groupId, "stable", stable, 1);
		const a = await http(pool, groupId, "one", one, 2);
		await http(pool, groupId, "two", two, 3);
		await probeDueTargets(pool, key);
		await updateTargetGroup(pool, owner, {
			id: groupId,
			routingRules: [
				{
					name: "Release",
					when: {
						source: "body",
						field: "events[1].type",
						operator: "contains",
						value: "release",
					},
					then: { type: "all" },
				},
			],
			defaultAction: { type: "target", target: a.id },
		});
		const broadcastEvent = await ingest(pool, endpoint.ingressKey, json({ events: [{ type: "push" }, { type: "release.published" }] }));
		await runAll(pool, config, broadcastEvent);
		assert.deepEqual(received(stable, one, two), [1, 1, 1]);
		const quiet = await ingest(pool, endpoint.ingressKey, json({ events: [{ type: "push" }] }));
		await runAll(pool, config, quiet);
		assert.deepEqual(received(stable, one, two), [1, 2, 1], "the default action delivers to the one named target only");
		assert.equal((await eventDetails(pool, owner, quiet)).routing?.source, "default");
	});
	await stable.close();
	await one.close();
	await two.close();
});

test("RT03 route conditions and not_equals match on the route key", async () => {
	const first = await application();
	const second = await application();
	await fixture(async ({ pool, config, groupId, endpoint }) => {
		await http(pool, groupId, "first", first, 1);
		const b = await http(pool, groupId, "second", second, 2);
		await probeDueTargets(pool, key);
		await updateTargetGroup(pool, owner, { id: groupId, routingRules: [{ when: { source: "route", operator: "not_equals", value: "payments" }, then: { type: "target", target: b.id } }] });
		await runAll(pool, config, await ingest(pool, endpoint.ingressKey, json({})));
		assert.deepEqual(received(first, second), [1, 0], "this route is payments, so the rule does not match");
		await updateTargetGroup(pool, owner, { id: groupId, routingRules: [{ when: { source: "route", operator: "contains", value: "pay" }, then: { type: "target", target: b.id } }] });
		await runAll(pool, config, await ingest(pool, endpoint.ingressKey, json({})));
		assert.deepEqual(received(first, second), [1, 1]);
	});
	await first.close();
	await second.close();
});

test("RT04 random_healthy only ever picks healthy targets and spreads across them", async () => {
	const apps = [await application(), await application(), await application()];
	const sick = await application();
	await fixture(async ({ pool, config, groupId, endpoint, db }) => {
		for (const [index, app] of apps.entries()) await http(pool, groupId, "healthy-" + index, app, index + 1);
		await http(pool, groupId, "sick", sick, 4);
		await probeDueTargets(pool, key);
		await sick.close();
		await db.query("UPDATE payloadbay.target SET next_check_at=clock_timestamp()");
		await probeDueTargets(pool, key);
		await updateTargetGroup(pool, owner, { id: groupId, defaultAction: { type: "random_healthy" } });
		for (let index = 0; index < 45; index++) await runAll(pool, config, await ingest(pool, endpoint.ingressKey, json({ index })));
		const counts = received(...apps);
		assert.equal(
			counts.reduce((sum, n) => sum + n, 0),
			45,
			"every event reached exactly one healthy target",
		);
		assert.ok(
			counts.every((n) => n > 0),
			"each healthy target is picked sometimes: " + counts,
		);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt WHERE target_name='sick'")).rows[0].n, 0);
	});
	for (const app of apps) await app.close();
});

test("RT05 a random pick with no healthy target waits, then picks once and keeps the choice", async () => {
	const only = await application();
	await fixture(async ({ pool, config, groupId, endpoint, db }) => {
		await http(pool, groupId, "only", only, 1);
		await updateTargetGroup(pool, owner, { id: groupId, defaultAction: { type: "random_healthy" } });
		const id = await ingest(pool, endpoint.ingressKey, json({}));
		const stored = (await eventDetails(pool, owner, id)).routing as { unresolved?: boolean };
		assert.equal(stored.unresolved, true);
		await runAll(pool, config, id);
		assert.equal((await executions(pool))[0].state, "retry_wait", "nothing healthy yet: the event waits");
		assert.deepEqual(received(only), [0]);
		await db.query("UPDATE payloadbay.execution SET due_at=clock_timestamp()");
		await probeDueTargets(pool, key);
		await runAll(pool, config, id);
		const [execution] = await executions(pool);
		assert.equal(execution.state, "succeeded");
		assert.equal(execution.routing_decision.unresolved, undefined);
		assert.deepEqual(
			execution.routing_decision.targets.map((t: { name: string }) => t.name),
			["only"],
		);
		assert.deepEqual(received(only), [1]);
	});
	await only.close();
});

test("RT06 preferKind crane delivers to a connected Crane and falls back to HTTP when it is away", async () => {
	const cloud = await application();
	const laptop = await application();
	await fixture(async ({ pool, config, groupId, endpoint, db }) => {
		const server = await core(pool);
		try {
			await http(pool, groupId, "cloud", cloud, 1);
			const crane = await addTarget(pool, owner, key, groupId, { kind: "crane", name: "laptop", position: 2 });
			const credential = await createTargetCraneCredential(pool, owner, crane.id);
			await probeDueTargets(pool, key);
			await updateTargetGroup(pool, owner, { id: groupId, defaultAction: { type: "first_healthy", preferKind: "crane" } });
			const loop = connectCrane(server.url, credential.token, laptop.base + "/hook");
			await new Promise((resolve) => setTimeout(resolve, 400));
			const connected = await ingest(pool, endpoint.ingressKey, json({ n: 1 }));
			await runAll(pool, config, connected);
			assert.deepEqual(received(cloud, laptop), [0, 1], "the connected Crane is preferred although the HTTP target is first by position");
			await loop.stop();
			await db.query("UPDATE payloadbay.target SET runner_seen_at=clock_timestamp()-interval '1 hour' WHERE id=$1", [crane.id]);
			await runAll(pool, config, await ingest(pool, endpoint.ingressKey, json({ n: 2 })));
			assert.deepEqual(received(cloud, laptop), [1, 1], "without a connected Crane the HTTP target receives it");
		} finally {
			await server.close();
		}
	});
	await cloud.close();
	await laptop.close();
});

test("RT07 primary plus copy: both receive, the copy has its own execution and attempts, the primary decides the event", async () => {
	const production = await application();
	const local = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint, scope }) => {
		const primary = await http(pool, groupId, "production", production, 1);
		const copy = await http(pool, groupId, "local", local, 2);
		await probeDueTargets(pool, key);
		await updateTargetGroup(pool, owner, { id: groupId, defaultAction: { type: "primary_copy", primary: primary.id, copies: [copy.id] } });
		const id = await ingest(pool, endpoint.ingressKey, json({ n: 1 }));
		const rows = await executions(pool);
		assert.deepEqual(
			rows.map((row) => row.role),
			["primary", "copy"],
		);
		assert.equal(rows[1].copy_of_id, rows[0].id);
		await runAll(pool, config, id);
		assert.deepEqual(received(production, local), [1, 1]);
		assert.equal(local.state.received[0].headers["x-payloadbay-delivery-role"], "copy");
		assert.equal(production.state.received[0].headers["x-payloadbay-delivery-role"], undefined);
		const detail = await eventDetails(pool, owner, id);
		assert.deepEqual(detail.attempts.map((a) => [a.target_name, a.role]).sort(), [
			["local", "copy"],
			["production", "primary"],
		]);
		assert.deepEqual(
			detail.copies.map((c) => [c.target?.name, c.state]),
			[["local", "succeeded"]],
		);
		const items = (await listEvents(pool, owner, { projectId: scope.project })).items as { deliveryState: string | null; deliveryAttempts: number; executionId: string }[];
		assert.equal(items[0].deliveryState, "delivered");
		assert.equal(items[0].deliveryAttempts, 1, "only the primary's attempts count for the event");
		assert.equal(items[0].executionId, rows[0].id);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.execution_target")).rows[0].n, 0);
	});
	await production.close();
	await local.close();
});

test("RT08 a failing copy never changes the primary's success, status or retries", async () => {
	const production = await application();
	const broken = await application(400);
	await fixture(async ({ pool, groupId, endpoint, config, scope }) => {
		const primary = await http(pool, groupId, "production", production, 1);
		const copy = await http(pool, groupId, "local", broken, 2);
		await probeDueTargets(pool, key);
		await updateTargetGroup(pool, owner, { id: groupId, defaultAction: { type: "primary_copy", primary: primary.id, copies: [copy.id] } });
		const id = await ingest(pool, endpoint.ingressKey, json({ n: 1 }));
		await runAll(pool, config, id);
		const [first, second] = await executions(pool);
		assert.equal(first.role, "primary");
		assert.equal(first.state, "succeeded");
		assert.equal(first.final_result.kind, "complete");
		assert.equal(second.role, "copy");
		assert.equal(second.state, "failed_terminal", "the copy was refused and is over");
		assert.equal(second.final_result.reason, "target_rejected_400");
		assert.equal(production.state.received.length, 1, "the primary is never re-sent because a copy failed");
		const detail = await eventDetails(pool, owner, id);
		assert.deepEqual(
			detail.copies.map((c) => [c.target?.name, c.state]),
			[["local", "failed_terminal"]],
		);
		assert.equal(((await listEvents(pool, owner, { projectId: scope.project })).items[0] as { deliveryState: string; state: string }).deliveryState, "delivered");
		assert.equal(((await listEvents(pool, owner, { projectId: scope.project })).items[0] as { state: string }).state, "succeeded");
	});
	await production.close();
	await broken.close();
});

test("RT09 a copy that hangs does not delay the primary, and a failing primary does not stop the copy", async () => {
	const production = await application(400);
	const stuck = await hanging();
	await fixture(async ({ pool, config, groupId, endpoint }) => {
		const primary = await http(pool, groupId, "production", production, 1);
		const copy = await addTarget(pool, owner, key, groupId, {
			name: "stuck",
			position: 2,
			deliveryUrl: stuck.base + "/hook",
			healthUrl: stuck.base + "/health",
			deliveryTimeoutMs: 1000,
		});
		await probeDueTargets(pool, key);
		await updateTargetGroup(pool, owner, { id: groupId, defaultAction: { type: "primary_copy", primary: primary.id, copies: [copy.id] } });
		const id = await ingest(pool, endpoint.ingressKey, json({ n: 1 }));
		const [primaryRow, copyRow] = await executions(pool);
		let copySettled = false;
		const copyRun = processEventTask(
			pool,
			config,
		)({ executionId: copyRow.id, endpointId: copyRow.endpoint_id, generation: copyRow.dispatch_generation }).then(() => {
			copySettled = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 200));
		assert.equal(stuck.hits(), 1, "the copy is in flight and the receiver never answers");
		const started = Date.now();
		await processEventTask(pool, config)({ executionId: primaryRow.id, endpointId: primaryRow.endpoint_id, generation: primaryRow.dispatch_generation });
		assert.ok(Date.now() - started < 900, "the primary finished while the copy was still hanging");
		assert.equal(copySettled, false);
		const finished = (await executions(pool))[0];
		assert.equal(finished.state, "failed_terminal", "the primary's own refusal decides the primary");
		assert.equal(finished.final_result.reason, "target_rejected_400");
		await copyRun;
		assert.equal((await executions(pool))[0].state, "failed_terminal");
		void id;
	});
	await production.close();
	await stuck.close();
});

test("RT10 replay re-uses the stored decision by default and re-evaluates only on request", async () => {
	const first = await application();
	const second = await application();
	const copy = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		const a = await http(pool, groupId, "first", first, 1);
		const b = await http(pool, groupId, "second", second, 2);
		const c = await http(pool, groupId, "copy", copy, 3);
		await probeDueTargets(pool, key);
		await updateTargetGroup(pool, owner, { id: groupId, defaultAction: { type: "primary_copy", primary: a.id, copies: [c.id] } });
		const id = await ingest(pool, endpoint.ingressKey, json({ n: 1 }));
		await runAll(pool, config, id);
		assert.deepEqual(received(first, second, copy), [1, 0, 1]);

		await updateTargetGroup(pool, owner, { id: groupId, defaultAction: { type: "target", target: b.id } });
		const same = await replayEvent(pool, owner, { eventId: id, key: "same" });
		await runAll(pool, config, id);
		assert.deepEqual(received(first, second, copy), [2, 0, 2], "the stored decision (primary plus copy) is replayed unchanged");
		assert.equal((await db.query("SELECT routing_decision->>'action' AS action FROM payloadbay.execution WHERE id=$1", [same.id])).rows[0].action, "primary_copy");

		const fresh = await replayEvent(pool, owner, { eventId: id, key: "fresh", reevaluate: true });
		await runAll(pool, config, id);
		assert.deepEqual(received(first, second, copy), [2, 1, 2], "re-evaluation applies the current rules");
		assert.equal((await db.query("SELECT routing_decision->>'action' AS action FROM payloadbay.execution WHERE id=$1", [fresh.id])).rows[0].action, "target");
		assert.equal((await db.query("SELECT routing_decision->>'action' AS action FROM payloadbay.event WHERE id=$1", [id])).rows[0].action, "primary_copy", "the event keeps the decision made at accept time");
		assert.equal((await replayEvent(pool, owner, { eventId: id, key: "fresh", reevaluate: true })).reused, true);
		await assert.rejects(replayEvent(pool, owner, { eventId: id, key: "fresh", reevaluate: false }), { code: "replay_input_changed" });

		const bulk = await replayEvents(pool, owner, {
			eventIds: [id],
			key: "bulk",
			publicationPolicy: "original",
			reevaluate: true,
		});
		assert.equal(bulk.count, 1);
	});
	await first.close();
	await second.close();
	await copy.close();
});

test("RT11 routing is validated strictly when it is written", async () => {
	const app = await application();
	await fixture(async ({ pool, groupId, scope }) => {
		const real = await http(pool, groupId, "real", app, 1);
		const copyTarget = await http(pool, groupId, "other", app, 2);

		const rule = (then: object, when: object = { source: "route", operator: "equals", value: "payments" }) => ({ when, then }) as never;

		const bad = async (input: Record<string, unknown>, code = "invalid_routing") => assert.rejects(updateTargetGroup(pool, owner, { id: groupId, ...input } as never), { code });

		await bad({ routingRules: Array.from({ length: routingLimits.maxRules + 1 }, () => rule({ type: "all" })) });
		await bad({ routingRules: [rule({ type: "target", target: "6f1d7a5e-7b0a-4e4d-9a39-111111111111" })] });
		await bad({ routingRules: [rule({ type: "primary_copy", primary: real.id, copies: [real.id] })] });
		await bad({ routingRules: [rule({ type: "primary_copy", primary: real.id, copies: [copyTarget.id, copyTarget.id] })] });
		await bad({ routingRules: [rule({ type: "all" }, { source: "body", field: "a".repeat(routingLimits.maxPathLength + 1), operator: "exists" })] });
		await bad({ routingRules: [rule({ type: "all" }, { source: "body", field: Array.from({ length: routingLimits.maxPathSegments + 1 }, () => "a").join("."), operator: "exists" })] });
		await bad({
			routingRules: [
				rule(
					{ type: "all" },
					{
						source: "header",
						field: "bad header",
						operator: "equals",
						value: "x",
					},
				),
			],
		});
		await bad({
			routingRules: [
				rule(
					{ type: "all" },
					{
						source: "header",
						field: "x-a",
						operator: "exists",
						value: "x",
					},
				),
			],
		});
		await bad({ routingRules: [rule({ type: "all" }, { source: "header", field: "x-a", operator: "equals" })] });
		await bad({ routingRules: [rule({ type: "all" }, { source: "body", field: "__proto__..x", operator: "exists" })] });
		await bad({ routingRules: [rule({ type: "unknown" })] });
		await bad({ defaultAction: { type: "target", target: "6f1d7a5e-7b0a-4e4d-9a39-111111111111" } });
		await bad({ routingRules: [{ when: { source: "route", operator: "equals", value: "payments" }, then: { type: "all" }, extra: true }] });
		const version = (await getTargetGroup(pool, owner, groupId)).version;
		assert.equal((await getTargetGroup(pool, owner, groupId)).routingRules.length, 0, "rejected writes change nothing");

		const saved = await updateTargetGroup(pool, owner, { id: groupId, routingRules: [rule({ type: "primary_copy", primary: real.id, copies: [copyTarget.id] })] });
		assert.equal(saved.version, version + 1);
		assert.deepEqual((await listTargetGroups(pool, owner, scope.project))[0].routingRules, saved.routingRules);
		assert.equal((await updateTargetGroup(pool, owner, { id: groupId, name: "renamed" })).routingRules.length, 1, "other updates keep the rules");
		await assert.rejects(removeTarget(pool, owner, copyTarget.id), { code: "target_in_routing" });
		assert.equal((await updateTargetGroup(pool, owner, { id: groupId, routingRules: [], defaultAction: null })).routingRules.length, 0);
		await removeTarget(pool, owner, copyTarget.id);
		await assert.rejects(createTargetGroup(pool, owner, { projectId: scope.project, name: "with-rules", routingRules: [rule({ type: "target", target: real.id })] }), { code: "invalid_routing" });
	});
	await app.close();
});

test("RT12 the API contract carries routing fields and rejects unknown ones", () => {
	const valid = {
		name: "g",
		routingRules: [
			{
				name: "n",
				when: {
					source: "body",
					field: "pull_request.number",
					operator: "equals",
					value: "42",
				},
				then: { type: "random_healthy" },
			},
		],
		defaultAction: { type: "first_healthy", preferKind: "crane" },
	};
	assert.equal(targetGroupInput.safeParse(valid).success, true);
	assert.equal(targetGroupUpdateInput.safeParse({ routingRules: [], defaultAction: null }).success, true);
	assert.equal(targetGroupInput.safeParse({ ...valid, routing: {} }).success, false);
	assert.equal(targetGroupInput.safeParse({ name: "g", defaultAction: { type: "first_healthy", preferKind: "other" } }).success, false);
	assert.equal(targetGroupInput.safeParse({ name: "g", defaultAction: { type: "primary_copy", primary: "6f1d7a5e-7b0a-4e4d-9a39-111111111111", copies: [] } }).success, false);
});

/** Publish an ingress script on the fixture's target group route, with optional secret bindings. */
async function publishIngress(pool: Pool, endpointId: string, body: string, secretBindings?: Record<string, string>) {
	const ingress = await getDraft(pool, owner, endpointId, "ingress");
	const saved = await saveDraft(pool, owner, {
		endpointId,
		stage: "ingress",
		body,
		secretBindings,
		expectedVersion: ingress.version,
	});
	const processing = await getDraft(pool, owner, endpointId, "processing");
	const version = (await pool.query("SELECT config_version FROM payloadbay.endpoint WHERE id=$1", [endpointId])).rows[0].config_version;

	return publish(pool, owner, {
		endpointId,
		expectedVersion: version,
		draftVersions: { ingress: saved.version, processing: processing.version },
		compile,
	});
}

/** Send one request through the route's ingress script and return the provider's response. */
const send = (pool: Pool, ingressKey: string, body: Buffer, headers: Record<string, string> = {}) =>
	receiveIngress(
		pool,
		{
			key: ingressKey,
			body,
			headers: { "content-type": "application/json", ...headers },
			method: "POST",
			url: "https://payloadbay.test/ingress/" + ingressKey,
		},
		{ encryptionKey: key, run: execute },
	);

const newest = async (pool: Pool) => (await pool.query("SELECT id FROM payloadbay.event ORDER BY received_at DESC,id DESC LIMIT 1")).rows[0]?.id as string | undefined;

test("RT13 a target group route starts with empty drafts and keeps working without a script", async () => {
	const app = await application();
	await fixture(async ({ pool, config, groupId, endpoint }) => {
		await http(pool, groupId, "app", app, 1);
		await probeDueTargets(pool, key);
		assert.equal((await getDraft(pool, owner, endpoint.id, "ingress")).body, "");
		assert.equal((await getDraft(pool, owner, endpoint.id, "processing")).body, "");
		const id = await ingest(pool, endpoint.ingressKey, json({ n: 1 }));
		await runAll(pool, config, id);
		assert.deepEqual(received(app), [1], "no script: the request is delivered as received");
	});
	await app.close();
});

test("RT14 an ingress script on a target group route checks the request and delivers what it accepts", async () => {
	const app = await application();
	await fixture(async ({ pool, config, groupId, endpoint }) => {
		await http(pool, groupId, "app", app, 1);
		await probeDueTargets(pool, key);
		await publishIngress(pool, endpoint.id, 'if (ctx.request.headers["x-token"] !== "ok") return ctx.reject({status:401,body:"no"}); return ctx.accept({event:{body:new TextEncoder().encode("checked"),contentType:"text/plain"},response:{status:202,body:"yes"}});');
		const refused = await send(pool, endpoint.ingressKey, json({}));
		assert.equal(refused.status, 401);
		assert.equal((await executions(pool)).length, 0, "a rejected request is never delivered");
		const accepted = await send(pool, endpoint.ingressKey, json({}), { "x-token": "ok" });
		assert.equal(accepted.status, 202);
		await runAll(pool, config, (await newest(pool))!);
		assert.deepEqual(received(app), [1]);
		assert.equal(app.state.received[0].body.toString(), "checked", "the target receives the event the script accepted");
	});
	await app.close();
});

test("RT15 the Twitch template answers the challenge without delivery and delivers notifications to the group", async () => {
	const app = await application();
	await fixture(async ({ pool, config, groupId, endpoint, scope }) => {
		await http(pool, groupId, "app", app, 1);
		await probeDueTargets(pool, key);
		const secret = await createSecret(pool, owner, { scope: { type: "project", id: scope.project }, name: "TWITCH_WEBHOOK_SECRET", value: "twitch-fixture-secret" }, key);
		await publishIngress(pool, endpoint.id, twitchTemplate.source, { TWITCH_WEBHOOK_SECRET: secret.id });

		const signed = (type: string, body: Buffer) => {
			const id = "message-" + type;
			const timestamp = new Date().toISOString();
			const signature =
				"sha256=" +
				createHmac("sha256", "twitch-fixture-secret")
					.update(id + timestamp)
					.update(body)
					.digest("hex");

			return {
				"twitch-eventsub-message-id": id,
				"twitch-eventsub-message-timestamp": timestamp,
				"twitch-eventsub-message-signature": signature,
				"twitch-eventsub-message-type": type,
			};
		};

		const challenge = json({ challenge: "pogchamp" });
		const verification = await send(pool, endpoint.ingressKey, challenge, signed("webhook_callback_verification", challenge));
		assert.equal(verification.status, 200);
		assert.equal(Buffer.from(verification.body).toString(), "pogchamp");
		assert.equal((await executions(pool)).length, 0, "the challenge is answered, never delivered");

		const notification = json({ subscription: { type: "channel.follow" }, event: { user_name: "viewer" } });
		const response = await send(pool, endpoint.ingressKey, notification, signed("notification", notification));
		assert.equal(response.status, 204);
		await runAll(pool, config, (await newest(pool))!);
		assert.deepEqual(received(app), [1]);
		assert.equal(app.state.received[0].body.toString(), notification.toString());
	});
	await app.close();
});

test("RT16 setTarget sends to the named target only, waits while it is away and never moves to another", async () => {
	const first = await application();
	const second = await application();
	await fixture(async ({ pool, config, groupId, endpoint, db }) => {
		await http(pool, groupId, "first", first, 1);
		await http(pool, groupId, "second", second, 2);
		await probeDueTargets(pool, key);
		await publishIngress(pool, endpoint.id, 'const wanted = ctx.request.headers["x-target"]; if (wanted) ctx.setTarget(wanted); return ctx.accept({event:{body:ctx.request.body,contentType:ctx.request.contentType},response:{status:202,body:"ok"}});');

		await send(pool, endpoint.ingressKey, json({}), { "x-target": "second" });
		const chosen = (await newest(pool))!;
		assert.equal(((await eventDetails(pool, owner, chosen)).routing as { source: string }).source, "script");
		await runAll(pool, config, chosen);
		assert.deepEqual(received(first, second), [0, 1], "the named target receives it, the first healthy one does not");

		second.state.delivery = 503;
		await send(pool, endpoint.ingressKey, json({}), { "x-target": "second" });
		const failing = (await newest(pool))!;
		await runAll(pool, config, failing);
		assert.deepEqual(received(first, second), [0, 2], "a failing named target is retried, never replaced by another");
		assert.equal((await pool.query("SELECT state FROM payloadbay.execution WHERE event_id=$1", [failing])).rows[0].state, "retry_wait");

		await send(pool, endpoint.ingressKey, json({}), { "x-target": "later" });
		const unknown = (await newest(pool))!;
		assert.equal(((await eventDetails(pool, owner, unknown)).routing as { unresolved?: boolean }).unresolved, true);
		await runAll(pool, config, unknown);
		assert.equal((await pool.query("SELECT state FROM payloadbay.execution WHERE event_id=$1", [unknown])).rows[0].state, "retry_wait", "an unknown name waits instead of failing");
		const later = await application();
		await http(pool, groupId, "later", later, 3);
		await probeDueTargets(pool, key);
		await db.query("UPDATE payloadbay.execution SET due_at=clock_timestamp() WHERE event_id=$1", [unknown]);
		await runAll(pool, config, unknown);
		assert.deepEqual(received(first, later), [0, 1], "once the named target exists, it receives the event");

		await send(pool, endpoint.ingressKey, json({}));
		await runAll(pool, config, (await newest(pool))!);
		assert.deepEqual(received(first), [1], "without setTarget the group rules decide");
	});
	await Promise.all([first.close(), second.close()]);
});

/** Publish a processing script (and keep the ingress draft) on the fixture's target group route. */
async function publishProcessing(pool: Pool, endpointId: string, body: string) {
	const processing = await getDraft(pool, owner, endpointId, "processing");
	const saved = await saveDraft(pool, owner, {
		endpointId,
		stage: "processing",
		body,
		expectedVersion: processing.version,
	});
	const ingress = await getDraft(pool, owner, endpointId, "ingress");
	const version = (await pool.query("SELECT config_version FROM payloadbay.endpoint WHERE id=$1", [endpointId])).rows[0].config_version;

	return publish(pool, owner, {
		endpointId,
		expectedVersion: version,
		draftVersions: { ingress: ingress.version, processing: saved.version },
		compile,
	});
}

/** Run every waiting execution of one event once, with the processing script in the real executor. */
async function processAll(pool: Pool, config: ReturnType<typeof fixtureConfig>, eventId: string) {
	for (const execution of (await pool.query("SELECT id,endpoint_id,dispatch_generation FROM payloadbay.execution WHERE event_id=$1 AND state IN ('queued','retry_wait') ORDER BY role DESC,created_at", [eventId])).rows) await processEventTask(pool, config, execute)({ executionId: execution.id, endpointId: execution.endpoint_id, generation: execution.dispatch_generation });
}

const processingAttempts = async (pool: Pool, eventId: string) => Number((await pool.query("SELECT count(*) FROM payloadbay.processing_attempt a JOIN payloadbay.execution x ON x.id=a.execution_id WHERE x.event_id=$1", [eventId])).rows[0].count);

test("RT17 a processing script on a target group route runs once, then the group delivers what it handed over", async () => {
	const app = await application();
	await fixture(async ({ pool, config, groupId, endpoint, db }) => {
		await http(pool, groupId, "app", app, 1);
		await probeDueTargets(pool, key);
		await publishProcessing(pool, endpoint.id, 'const input = JSON.parse(new TextDecoder().decode(ctx.event.body)); return ctx.complete({ event: { body: "number=" + input.n, contentType: "text/plain" } });');

		app.state.delivery = 503;
		const id = await ingest(pool, endpoint.ingressKey, json({ n: 7 }));

		const lane = async () => (await pool.query("SELECT j.task_identifier FROM payloadbay.dispatch d JOIN payloadbay.execution x ON x.id=d.execution_id AND x.dispatch_generation=d.generation JOIN graphile_worker.jobs j ON j.id=d.graphile_job_id WHERE x.event_id=$1", [id])).rows[0]?.task_identifier;

		assert.equal(await lane(), "process_event", "a processing script takes a processing slot");
		await processAll(pool, config, id);
		assert.deepEqual(received(app), [1]);
		assert.equal((await executions(pool))[0].state, "retry_wait", "a failing target is retried");
		assert.equal(await lane(), "forward_event", "once processed, the retry only delivers and takes the delivery lane");

		app.state.delivery = 200;
		await db.query("UPDATE payloadbay.execution SET due_at=clock_timestamp()");
		await db.query("UPDATE payloadbay.target SET next_check_at=clock_timestamp()");
		await probeDueTargets(pool, key);
		await processAll(pool, config, id);
		assert.equal((await executions(pool))[0].state, "succeeded");
		assert.deepEqual(received(app), [2]);
		assert.equal(app.state.received[1].body.toString(), "number=7", "the target receives the body the script handed over");
		assert.equal(app.state.received[1].headers["content-type"], "text/plain");
		assert.equal((await pool.query("SELECT count(*) FROM payloadbay.execution WHERE event_id=$1 AND processed_at IS NOT NULL", [id])).rows[0].count, "1");
		assert.equal(await processingAttempts(pool, id), 1, "the script ran once although delivery was attempted twice");

		const passthrough = await ingest(pool, endpoint.ingressKey, json({ n: 8 }));
		await publishProcessing(pool, endpoint.id, "return ctx.complete();");
		const unchanged = await ingest(pool, endpoint.ingressKey, json({ n: 9 }));
		await processAll(pool, config, unchanged);
		assert.equal(app.state.received.at(-1)!.body.toString(), JSON.stringify({ n: 9 }), "complete() without an event delivers the stored event");
		assert.ok(passthrough);
	});
	await app.close();
});

test("RT18 processing can choose the target, ask for a retry, and has no destinations on a target group route", async () => {
	const first = await application();
	const second = await application();
	await fixture(async ({ pool, config, groupId, endpoint }) => {
		await http(pool, groupId, "first", first, 1);
		await http(pool, groupId, "second", second, 2);
		await probeDueTargets(pool, key);
		await publishProcessing(pool, endpoint.id, 'const input = JSON.parse(new TextDecoder().decode(ctx.event.body)); if (input.wait) return ctx.retry({ reason: "not yet" }); if (input.send) await ctx.destinations.send({ body: "x" }); if (input.target) ctx.setTarget(input.target); return ctx.complete();');

		const chosen = await ingest(pool, endpoint.ingressKey, json({ target: "second" }));
		await processAll(pool, config, chosen);
		assert.deepEqual(received(first, second), [0, 1], "the processing script's target wins over the group rules");
		assert.equal((await pool.query("SELECT routing_decision FROM payloadbay.execution WHERE event_id=$1", [chosen])).rows[0].routing_decision.source, "script");

		const waiting = await ingest(pool, endpoint.ingressKey, json({ wait: true }));
		await processAll(pool, config, waiting);
		assert.equal((await pool.query("SELECT state,processed_at FROM payloadbay.execution WHERE event_id=$1", [waiting])).rows[0].state, "retry_wait");
		assert.deepEqual(received(first, second), [0, 1], "a retry from processing delivers nothing");

		const sending = await ingest(pool, endpoint.ingressKey, json({ send: true }));
		await processAll(pool, config, sending);
		assert.notEqual((await pool.query("SELECT state FROM payloadbay.execution WHERE event_id=$1", [sending])).rows[0].state, "succeeded", "destinations are not available on a target group route");
		assert.deepEqual(received(first, second), [0, 1]);
	});
	await Promise.all([first.close(), second.close()]);
});
