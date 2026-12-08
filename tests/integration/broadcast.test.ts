import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { closeServer } from "../helpers/http-server.ts";
import type { Pool, PoolClient } from "pg";
import { authFixture, fixtureConfig } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { targetGroupInput, targetGroupUpdateInput } from "../../packages/contracts/src/forwarding.ts";
import { receiveIngress } from "../../packages/domain/src/ingress.ts";
import { processEventTask } from "../../apps/worker/src/tasks/process-event.ts";
import { addTarget, createForwardEndpoint, createTargetGroup, getTargetGroup, listTargetGroups, probeDueTargets, removeTarget, updateTargetGroup } from "../../packages/domain/src/forwarding.ts";
import { broadcastStatus, eventDetails, listEvents } from "../../packages/domain/src/events.ts";
import { claimCraneDelivery, completeCraneDelivery, createTargetCraneCredential } from "../../packages/domain/src/crane.ts";
import { replayEvent } from "../../packages/domain/src/replay.ts";

const owner = { userId: "fixture-owner" };
const key = "fixture-encryption-key-32-characters";
const signature = "t=1733000000,v1=" + createHmac("sha256", "provider-secret").update("payload").digest("hex");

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
			// The core server may already be closed while the loop winds down.
			try {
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
			} catch {}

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

async function receive(pool: Pool, ingressKey: string, body: Buffer) {
	return receiveIngress(
		pool,
		{
			key: ingressKey,
			body,
			headers: { "content-type": "application/json", "x-provider-signature": signature },
			method: "POST",
			url: "https://payloadbay.test/ingress/" + ingressKey,
		},
		{ encryptionKey: key, run: noSandbox },
	);
}

/** Run the worker task for the execution that is waiting (or a given one) and return its row. */
async function process(pool: Pool, config: ReturnType<typeof fixtureConfig>, executionId?: string) {
	const execution = (await pool.query("SELECT id,endpoint_id,dispatch_generation FROM payloadbay.execution WHERE ($1::uuid IS NULL OR id=$1) ORDER BY (state IN ('queued','retry_wait')) DESC,created_at DESC,id DESC LIMIT 1", [executionId ?? null])).rows[0];
	await processEventTask(pool, config)({ executionId: execution.id, endpointId: execution.endpoint_id, generation: execution.dispatch_generation });

	return (await pool.query("SELECT * FROM payloadbay.execution WHERE id=$1", [execution.id])).rows[0];
}

/** Make every waiting execution and target retry due now and let the HTTP prober see healthy applications again. */
async function dueNow(pool: Pool) {
	await pool.query("UPDATE payloadbay.execution SET due_at=clock_timestamp() WHERE state IN ('queued','retry_wait')");
	await pool.query("UPDATE payloadbay.execution_target SET due_at=clock_timestamp() WHERE state IN ('pending','retry_wait')");
	await pool.query("UPDATE payloadbay.target SET next_check_at=clock_timestamp()");
	await probeDueTargets(pool, key);
}

/** The delivery state the event list shows for the newest event. */
const listedState = async (pool: Pool, projectId: string) => ((await listEvents(pool, owner, { projectId })).items[0] as { deliveryState: string | null }).deliveryState;

const http = (pool: Pool, groupId: string, name: string, app: { base: string }, position?: number) =>
	addTarget(pool, owner, key, groupId, {
		name,
		position,
		deliveryUrl: app.base + "/hook",
		healthUrl: app.base + "/health",
	});

const states = async (db: PoolClient) => Object.fromEntries((await db.query("SELECT target_name,state,attempts,last_status,final_reason FROM payloadbay.execution_target ORDER BY target_name")).rows.map((row) => [row.target_name, [row.state, row.attempts, row.final_reason]]));

test("BC01 the default mode is single: exactly one healthy target receives the event and no per-target state is kept", async () => {
	const first = await application();
	const second = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint, scope }) => {
		await http(pool, groupId, "first", first, 1);
		await http(pool, groupId, "second", second, 2);
		await probeDueTargets(pool, key);
		assert.equal((await getTargetGroup(pool, owner, groupId)).mode, "single");
		await receive(pool, endpoint.ingressKey, Buffer.from("one"));
		assert.equal((await process(pool, config)).state, "succeeded");
		assert.equal(first.state.received.length, 1);
		assert.equal(second.state.received.length, 0, "failover mode does not fan out");
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.execution_target")).rows[0].n, 0);
		const event = (await db.query("SELECT id FROM payloadbay.event")).rows[0];
		const detail = await eventDetails(pool, owner, event.id);
		assert.equal(detail.delivery, null);
		assert.deepEqual(detail.deliveryTargets, []);
		assert.equal(await listedState(pool, scope.project), "delivered");
	});
	await first.close();
	await second.close();
});

test("BC02 broadcast sends the same bytes to every target and aggregates the event as delivered", async () => {
	const apps = [await application(), await application(), await application()];
	await fixture(async ({ pool, db, config, groupId, endpoint, scope }) => {
		for (const [index, app] of apps.entries()) await http(pool, groupId, "target-" + index, app, index + 1);
		await probeDueTargets(pool, key);
		const body = Buffer.from([0, 255, 42, 128, 10]);
		await receive(pool, endpoint.ingressKey, body);
		const execution = await process(pool, config);
		assert.equal(execution.state, "succeeded");
		for (const app of apps) {
			assert.equal(app.state.received.length, 1);
			assert.deepEqual(app.state.received[0].body, body);
			assert.equal(app.state.received[0].headers["x-provider-signature"], signature);
			assert.equal(app.state.received[0].headers["x-payloadbay-delivery-id"], execution.id);
			assert.equal(app.state.received[0].headers["x-payloadbay-attempt"], "1");
		}

		assert.deepEqual(await states(db), { "target-0": ["delivered", 1, null], "target-1": ["delivered", 1, null], "target-2": ["delivered", 1, null] });
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt")).rows[0].n, 3, "one attempt per target");
		const event = (await db.query("SELECT id FROM payloadbay.event")).rows[0];
		const detail = await eventDetails(pool, owner, event.id);
		assert.deepEqual(
			{ ...detail.delivery, executionId: undefined },
			{
				mode: "broadcast",
				executionId: undefined,
				status: "delivered",
				targets: 3,
				delivered: 3,
				failed: 0,
			},
		);
		assert.equal(detail.deliveryTargets.length, 3);
		assert.equal(await listedState(pool, scope.project), "delivered");
	}, "broadcast");
	for (const app of apps) await app.close();
});

test("BC03 a failing target retries on its own while targets that succeeded are never sent the event again", async () => {
	const good = await application();
	const flaky = await application(503);
	await fixture(async ({ pool, db, config, groupId, endpoint, scope }) => {
		await http(pool, groupId, "good", good, 1);
		await http(pool, groupId, "flaky", flaky, 2);
		await probeDueTargets(pool, key);
		await receive(pool, endpoint.ingressKey, Buffer.from("retry-me"));
		const event = (await db.query("SELECT id FROM payloadbay.event")).rows[0];

		const waiting = await process(pool, config);
		assert.equal(waiting.state, "retry_wait", "the execution waits for the open target");
		assert.equal(waiting.attempt_number, 0, "waiting does not spend the execution's attempts");
		assert.deepEqual(await states(db), { flaky: ["retry_wait", 1, null], good: ["delivered", 1, null] });
		assert.equal((await eventDetails(pool, owner, event.id)).delivery?.status, "pending");
		assert.equal(await listedState(pool, scope.project), "pending");

		// A retry is not due yet: nothing is sent to anyone.
		await db.query("UPDATE payloadbay.execution SET due_at=clock_timestamp()");
		assert.equal((await process(pool, config)).state, "retry_wait");
		assert.equal(flaky.state.received.length, 1, "the retry waits for its own backoff");

		await dueNow(pool);
		await process(pool, config);
		assert.equal(flaky.state.received.length, 2, "the failing target is retried");
		assert.deepEqual(await states(db), { flaky: ["retry_wait", 2, null], good: ["delivered", 1, null] });

		flaky.state.delivery = 200;
		await dueNow(pool);
		const done = await process(pool, config);
		assert.equal(done.state, "succeeded");
		assert.deepEqual(await states(db), { flaky: ["delivered", 3, null], good: ["delivered", 1, null] });
		assert.equal(good.state.received.length, 1, "the target that already succeeded was not re-sent");
		assert.equal(flaky.state.received.length, 3);
		assert.equal(flaky.state.received[2].headers["x-payloadbay-attempt"], "3", "the attempt number is per target");
		assert.equal((await eventDetails(pool, owner, event.id)).delivery?.status, "delivered");
	}, "broadcast");
	await good.close();
	await flaky.close();
});

test("BC04b a target the address policy refuses fails at once under a plain reason and is never retried", async () => {
	const blocked = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		await http(pool, groupId, "blocked", blocked, 1);
		await probeDueTargets(pool, key);
		await receive(pool, endpoint.ingressKey, Buffer.from("blocked"));
		const previous = globalThis.process.env.PAYLOADBAY_ALLOW_PRIVATE_TARGETS;
		globalThis.process.env.PAYLOADBAY_ALLOW_PRIVATE_TARGETS = "false";
		try {
			const execution = await process(pool, config);
			assert.equal(execution.state, "failed_terminal");
			assert.equal(execution.final_result.reason, "delivery_failed");
			assert.deepEqual(await states(db), { blocked: ["failed", 1, "target_unavailable"] });
			assert.equal((await db.query("SELECT last_error FROM payloadbay.execution_target")).rows[0].last_error, "delivery_network_error", "the stored error does not say why");
			assert.equal((await db.query("SELECT network_error FROM payloadbay.delivery_attempt")).rows[0].network_error, "delivery_network_error");
			assert.equal(blocked.state.received.length, 0);
		} finally {
			if (previous === undefined) delete globalThis.process.env.PAYLOADBAY_ALLOW_PRIVATE_TARGETS;
			else globalThis.process.env.PAYLOADBAY_ALLOW_PRIVATE_TARGETS = previous;
		}
	}, "broadcast");
	await blocked.close();
});

test("BC04 a target that exhausts its attempts fails alone and the event is partial; a refusing target fails at once", async () => {
	const good = await application();
	const down = await application(500);
	const refusing = await application(400);
	await fixture(async ({ pool, db, config, groupId, endpoint, scope }) => {
		await http(pool, groupId, "good", good, 1);
		await http(pool, groupId, "down", down, 2);
		await http(pool, groupId, "refusing", refusing, 3);
		await probeDueTargets(pool, key);
		await receive(pool, endpoint.ingressKey, Buffer.from("partial"));
		await db.query("UPDATE payloadbay.execution SET max_attempts=2");
		let execution = await process(pool, config);
		assert.deepEqual(await states(db), { down: ["retry_wait", 1, null], good: ["delivered", 1, null], refusing: ["failed", 1, "target_rejected_400"] });
		await dueNow(pool);
		execution = await process(pool, config);
		assert.equal(execution.state, "failed_terminal");
		assert.equal(execution.final_result.reason, "partial_delivery");
		assert.deepEqual(await states(db), { down: ["failed", 2, "attempts_exhausted"], good: ["delivered", 1, null], refusing: ["failed", 1, "target_rejected_400"] });
		assert.equal(refusing.state.received.length, 1, "a refusal is not retried");
		assert.equal(down.state.received.length, 2);
		const event = (await db.query("SELECT id FROM payloadbay.event")).rows[0];
		const detail = await eventDetails(pool, owner, event.id);
		assert.equal(detail.delivery?.status, "partial");
		assert.equal(detail.delivery?.delivered, 1);
		assert.equal(detail.delivery?.failed, 2);
		assert.equal(await listedState(pool, scope.project), "partial");
	}, "broadcast");
	await good.close();
	await down.close();
	await refusing.close();
});

test("BC05 when no target accepts the event it is failed, not partial", async () => {
	const one = await application(400);
	const two = await application(404);
	await fixture(async ({ pool, db, config, groupId, endpoint, scope }) => {
		await http(pool, groupId, "one", one, 1);
		await http(pool, groupId, "two", two, 2);
		await probeDueTargets(pool, key);
		await receive(pool, endpoint.ingressKey, Buffer.from("refused"));
		const execution = await process(pool, config);
		assert.equal(execution.state, "failed_terminal");
		assert.equal(execution.final_result.reason, "delivery_failed");
		assert.equal(await listedState(pool, scope.project), "failed");
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.execution_target WHERE state='failed'")).rows[0].n, 2);
	}, "broadcast");
	await one.close();
	await two.close();
});

test("BC06 Crane and HTTP targets are delivered together; a disconnected Crane waits without blocking the HTTP target", async () => {
	const cloud = await application();
	const laptop = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		const server = await core(pool);
		try {
			await http(pool, groupId, "cloud", cloud, 1);
			const crane = await addTarget(pool, owner, key, groupId, { kind: "crane", name: "laptop", position: 2 });
			const credential = await createTargetCraneCredential(pool, owner, crane.id);
			await probeDueTargets(pool, key);
			await receive(pool, endpoint.ingressKey, Buffer.from("mixed"));

			const waiting = await process(pool, config);
			assert.equal(waiting.state, "retry_wait");
			assert.equal(cloud.state.received.length, 1, "the HTTP target is delivered while the Crane is away");
			assert.deepEqual(await states(db), { cloud: ["delivered", 1, null], laptop: ["pending", 0, null] });

			connectCrane(server.url, credential.token, laptop.base + "/hook");
			await new Promise((resolve) => setTimeout(resolve, 300));
			await dueNow(pool);
			const done = await process(pool, config);
			assert.equal(done.state, "succeeded");
			assert.equal(laptop.state.received.length, 1);
			assert.equal(cloud.state.received.length, 1, "the HTTP target is not repeated");
			assert.deepEqual(laptop.state.received[0].body, Buffer.from("mixed"));
			assert.deepEqual(
				(await db.query("SELECT target_name,target_kind,status_code FROM payloadbay.delivery_attempt ORDER BY started_at")).rows.map((a) => [a.target_name, a.target_kind, a.status_code]),
				[
					["cloud", "http", 200],
					["laptop", "crane", 200],
				],
			);
		} finally {
			await server.close();
		}
	}, "broadcast");
	await cloud.close();
	await laptop.close();
});

test("BC07 replay delivers to every target again with fresh per-target state and keeps the original history", async () => {
	const good = await application();
	const flaky = await application(500);
	await fixture(async ({ pool, db, config, groupId, endpoint, scope }) => {
		await http(pool, groupId, "good", good, 1);
		await http(pool, groupId, "flaky", flaky, 2);
		await probeDueTargets(pool, key);
		await receive(pool, endpoint.ingressKey, Buffer.from("replayable"));
		await db.query("UPDATE payloadbay.execution SET max_attempts=1");
		const original = await process(pool, config);
		assert.equal(original.final_result.reason, "partial_delivery");
		const event = (await db.query("SELECT id FROM payloadbay.event")).rows[0];

		flaky.state.delivery = 200;
		await dueNow(pool);
		const replay = await replayEvent(pool, owner, { eventId: event.id, key: "again" });
		assert.equal(replay.reused, false);
		const replayed = await process(pool, config, replay.id);
		assert.equal(replayed.state, "succeeded");
		assert.equal(good.state.received.length, 2, "replay sends to every target, including those that already had it");
		assert.equal(flaky.state.received.length, 2);
		const rows = (await db.query("SELECT execution_id,target_name,state FROM payloadbay.execution_target ORDER BY target_name,execution_id")).rows;
		assert.equal(rows.filter((row) => row.execution_id === original.id && row.state === "failed").length, 1, "the original execution keeps its partial result");
		assert.equal(rows.filter((row) => row.execution_id === replay.id && row.state === "delivered").length, 2);
		const detail = await eventDetails(pool, owner, event.id);
		assert.equal(detail.delivery?.executionId, replay.id);
		assert.equal(detail.delivery?.status, "delivered");
		assert.equal(detail.deliveryTargets.length, 4);
		assert.equal(await listedState(pool, scope.project), "delivered");
	}, "broadcast");
	await good.close();
	await flaky.close();
});

test("BC08 the group's time limit ends open targets while keeping what was delivered", async () => {
	const good = await application();
	const down = await application(500);
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		await http(pool, groupId, "good", good, 1);
		await http(pool, groupId, "down", down, 2);
		await probeDueTargets(pool, key);
		await receive(pool, endpoint.ingressKey, Buffer.from("late"));
		assert.equal((await process(pool, config)).state, "retry_wait");
		await updateTargetGroup(pool, owner, { id: groupId, maxWaitSeconds: 60 });
		// Events are immutable by trigger; age this one in the disposable test database only.
		await db.query("ALTER TABLE payloadbay.event DISABLE TRIGGER USER");
		await db.query("UPDATE payloadbay.event SET received_at=clock_timestamp()-interval '2 minutes'");
		await db.query("ALTER TABLE payloadbay.event ENABLE TRIGGER USER");
		await dueNow(pool);
		const execution = await process(pool, config);
		assert.equal(execution.state, "failed_terminal");
		assert.equal(execution.final_result.reason, "partial_delivery");
		assert.deepEqual(await states(db), { down: ["failed", 1, "delivery_time_limit"], good: ["delivered", 1, null] });
		assert.equal(down.state.received.length, 1, "nothing is sent after the time limit");
	}, "broadcast");
	await good.close();
	await down.close();
});

test("BC09 a target removed while it is waiting fails as removed and the others are unaffected", async () => {
	const good = await application();
	const down = await application(500);
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		await http(pool, groupId, "good", good, 1);
		const doomed = await http(pool, groupId, "down", down, 2);
		await probeDueTargets(pool, key);
		await receive(pool, endpoint.ingressKey, Buffer.from("removed"));
		assert.equal((await process(pool, config)).state, "retry_wait");
		await removeTarget(pool, owner, doomed.id);
		await dueNow(pool);
		const execution = await process(pool, config);
		assert.equal(execution.final_result.reason, "partial_delivery");
		assert.deepEqual(await states(db), { down: ["failed", 1, "target_removed"], good: ["delivered", 1, null] });
		assert.equal(good.state.received.length, 1);
	}, "broadcast");
	await good.close();
	await down.close();
});

test("BC10 switching a group to broadcast changes new work; an execution keeps the mode it started with", async () => {
	const first = await application();
	const second = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint, scope }) => {
		await http(pool, groupId, "first", first, 1);
		await http(pool, groupId, "second", second, 2);
		await probeDueTargets(pool, key);
		const before = await getTargetGroup(pool, owner, groupId);
		assert.equal(before.mode, "single");
		const updated = await updateTargetGroup(pool, owner, { id: groupId, mode: "broadcast" });
		assert.equal(updated.mode, "broadcast");
		assert.equal(updated.version, before.version + 1);
		assert.equal((await listTargetGroups(pool, owner, scope.project))[0].mode, "broadcast");
		assert.equal((await updateTargetGroup(pool, owner, { id: groupId, name: "renamed" })).mode, "broadcast", "other updates keep the mode");
		await receive(pool, endpoint.ingressKey, Buffer.from("fan"));
		assert.equal((await process(pool, config)).state, "succeeded");
		assert.equal(first.state.received.length, 1);
		assert.equal(second.state.received.length, 1);

		await updateTargetGroup(pool, owner, { id: groupId, mode: "single" });
		await receive(pool, endpoint.ingressKey, Buffer.from("one"));
		assert.equal((await process(pool, config)).state, "succeeded");
		assert.equal(first.state.received.length, 2);
		assert.equal(second.state.received.length, 1, "back to failover");
		assert.equal((await db.query("SELECT count(DISTINCT execution_id)::int AS n FROM payloadbay.execution_target")).rows[0].n, 1);
	});
	await first.close();
	await second.close();
});

test("BC11 the API contract validates the delivery mode", async () => {
	assert.equal(targetGroupInput.parse({ name: "g" }).mode, undefined, "omitted stays single in the domain");
	assert.equal(targetGroupInput.parse({ name: "g", mode: "broadcast" }).mode, "broadcast");
	assert.equal(targetGroupUpdateInput.parse({ mode: "single" }).mode, "single");
	assert.equal(targetGroupInput.safeParse({ name: "g", mode: "fanout" }).success, false);
	await authFixture(async (f) => {
		const scope = await seedScope(f.db);
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		await assert.rejects(createTargetGroup(f.pool, owner, { projectId: scope.project, name: "bad", mode: "fanout" as "single" }), { code: "invalid_input" });
		const created = await createTargetGroup(f.pool, owner, { projectId: scope.project, name: "ok", mode: "broadcast" });
		assert.equal(created.mode, "broadcast");
		await assert.rejects(updateTargetGroup(f.pool, owner, { id: created.id, mode: "other" as "single" }), { code: "invalid_input" });
		assert.equal((await createTargetGroup(f.pool, owner, { projectId: scope.project, name: "default" })).mode, "single");
		await assert.rejects(f.db.query("UPDATE payloadbay.target_group SET mode='fanout'"), /target_group_mode/);
	});
});

test("BC12 broadcastStatus aggregates target counts", () => {
	assert.equal(broadcastStatus("succeeded", { total: 2, delivered: 2, failed: 0 }), "delivered");
	assert.equal(broadcastStatus("failed_terminal", { total: 2, delivered: 1, failed: 1 }), "partial");
	assert.equal(broadcastStatus("failed_terminal", { total: 2, delivered: 0, failed: 2 }), "failed");
	assert.equal(broadcastStatus("retry_wait", { total: 2, delivered: 1, failed: 0 }), "pending");
	assert.equal(broadcastStatus("failed_terminal", { total: 2, delivered: 1, failed: 0 }), "partial", "an execution that ended counts open targets as failed");
});
