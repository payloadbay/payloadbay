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
import { receiveIngress } from "../../packages/domain/src/ingress.ts";
import { processEventTask } from "../../apps/worker/src/tasks/process-event.ts";
import { startWaitingWaker } from "../../apps/worker/src/targets.ts";
import { addTarget, checkTargetNow, createForwardEndpoint, createTargetGroup, deleteTargetGroup, getTargetGroup, listTargetGroups, probeDueTargets, removeTarget, sendTestEvent, updateTarget, updateTargetGroup, wakeWaitingExecutions } from "../../packages/domain/src/forwarding.ts";
import { replayEvent, replayEvents } from "../../packages/domain/src/replay.ts";
import { deliveryAttemptDetails, eventDetails } from "../../packages/domain/src/events.ts";
import { withTargetEnv } from "../helpers/target-env.ts";

const owner = { userId: "fixture-owner" };
const key = "fixture-encryption-key-32-characters";
const signature = "t=1733000000,v1=" + createHmac("sha256", "provider-secret").update("payload").digest("hex");

type Received = {
	method: string;
	url: string;
	headers: IncomingMessage["headers"];
	body: Buffer;
};

/** A controllable receiving application: a delivery route and a health route. */
async function application(behaviour: { health?: number; delivery?: number } = {}) {
	const state = {
		health: behaviour.health ?? 200,
		delivery: behaviour.delivery ?? 200,
		received: [] as Received[],
		healthChecks: [] as IncomingMessage["headers"][],
	};
	const server: Server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			if (request.url === "/health") {
				state.healthChecks.push(request.headers);
				response.writeHead(state.health).end("health");

				return;
			}

			state.received.push({
				method: request.method ?? "",
				url: request.url ?? "",
				headers: request.headers,
				body: Buffer.concat(chunks),
			});
			response.writeHead(state.delivery).end("delivery");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;

	return { state, base, close: () => closeServer(server) };
}

type ForwardingFixture = {
	pool: Pool;
	db: PoolClient;
	scope: Awaited<ReturnType<typeof seedScope>>;
	config: ReturnType<typeof fixtureConfig>;
	groupId: string;
	endpoint: { id: string; ingressKey: string };
};

async function forwardingFixture(run: (f: ForwardingFixture) => Promise<void>) {
	await authFixture(async (f) => {
		const scope = await seedScope(f.db);
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','instance',$1,'owner',$2)", [scope.installation, permissions]);
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		const group = await createTargetGroup(f.pool, owner, { projectId: scope.project, name: "app-instances" });
		const endpoint = await createForwardEndpoint(f.pool, owner, {
			projectId: scope.project,
			name: "Payments",
			slug: "payments",
			groupId: group.id,
		});
		await run({
			...f,
			scope,
			config: fixtureConfig(f),
			groupId: group.id,
			endpoint,
		});
	});
}

const noSandbox = async () => {
	throw Error("forwarding must never enter the sandbox");
};

async function receive(pool: Pool, ingressKey: string, body: Buffer, headers: Record<string, string> = {}) {
	return receiveIngress(
		pool,
		{
			key: ingressKey,
			body,
			headers: { "content-type": "application/json", "x-provider-signature": signature, ...headers },
			method: "POST",
			url: "https://payloadbay.test/ingress/" + ingressKey,
		},
		{ encryptionKey: key, run: noSandbox },
	);
}

async function process(pool: Pool, config: ReturnType<typeof fixtureConfig>, executionId?: string) {
	const execution = (await pool.query("SELECT id,endpoint_id,dispatch_generation FROM payloadbay.execution WHERE ($1::uuid IS NULL OR id=$1) ORDER BY id DESC LIMIT 1", [executionId ?? null])).rows[0];
	await processEventTask(pool, config)({ executionId: execution.id, endpointId: execution.endpoint_id, generation: execution.dispatch_generation });

	return (await pool.query("SELECT * FROM payloadbay.execution WHERE id=$1", [execution.id])).rows[0];
}

const healthyNow = async (pool: Pool) => {
	await pool.query("UPDATE payloadbay.target SET next_check_at=clock_timestamp()");
	await probeDueTargets(pool, key);
};

test("F01 forwarding ingress stores the request bytes and answers without a sandbox", async () => {
	await forwardingFixture(async ({ pool, db, endpoint }) => {
		const body = Buffer.from([0, 255, 42, 128, 10]);
		const response = await receive(pool, endpoint.ingressKey, body);
		assert.equal(response.status, 200);
		const event = (await db.query("SELECT * FROM payloadbay.event")).rows[0];
		assert.deepEqual(event.original_body, body);
		assert.equal(event.headers["x-provider-signature"], signature);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.execution")).rows[0].n, 1);
	});
});

test("F02 an event is delivered once to the first healthy target with bytes and signature unchanged", async () => {
	const first = await application();
	const second = await application();
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			await addTarget(pool, owner, key, groupId, {
				name: "dev",
				deliveryUrl: first.base + "/webhooks/payments",
				healthUrl: first.base + "/health",
				healthHeaders: { authorization: "Bearer health-secret" },
				deliveryHeaders: { "x-internal": "1" },
			});
			await addTarget(pool, owner, key, groupId, { name: "preview", deliveryUrl: second.base + "/webhooks/payments", healthUrl: second.base + "/health" });
			await healthyNow(pool);
			assert.equal(first.state.healthChecks[0].authorization, "Bearer health-secret", "health checks send the configured header");
			const body = Buffer.from('{"id":"evt_1","type":"checkout.completed"}');
			await receive(pool, endpoint.ingressKey, body);
			const execution = await process(pool, config);
			assert.equal(execution.state, "succeeded");
			assert.equal(first.state.received.length, 1, "priority order picks the first healthy target");
			assert.equal(second.state.received.length, 0, "exactly one target receives the event");
			const received = first.state.received[0];
			assert.equal(received.method, "POST");
			assert.equal(received.url, "/webhooks/payments");
			assert.deepEqual(received.body, body);
			assert.equal(received.headers["x-provider-signature"], signature);
			assert.equal(received.headers["x-internal"], "1");
			assert.equal(received.headers["x-payloadbay-delivery-id"], execution.id);
			const attempt = (await db.query("SELECT * FROM payloadbay.delivery_attempt")).rows[0];
			assert.equal(attempt.target_name, "dev");
			assert.equal(attempt.status_code, 200);
		});
	} finally {
		await first.close();
		await second.close();
	}
});

test("F03 a failing target is marked unhealthy and the next healthy target receives the event", async () => {
	const first = await application({ delivery: 503 });
	const second = await application();
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			await addTarget(pool, owner, key, groupId, { name: "dev", deliveryUrl: first.base + "/hook", healthUrl: first.base + "/health" });
			await addTarget(pool, owner, key, groupId, { name: "preview", deliveryUrl: second.base + "/hook", healthUrl: second.base + "/health" });
			await healthyNow(pool);
			await receive(pool, endpoint.ingressKey, Buffer.from("event"));
			const execution = await process(pool, config);
			assert.equal(execution.state, "succeeded");
			assert.equal(second.state.received.length, 1);
			const targets = (await db.query("SELECT name,healthy,last_status,consecutive_failures FROM payloadbay.target ORDER BY position")).rows;
			assert.deepEqual(
				targets.map((t) => [t.name, t.healthy, t.last_status]),
				[
					["dev", false, 503],
					["preview", true, 200],
				],
			);
			const attempts = (await db.query("SELECT target_name,status_code FROM payloadbay.delivery_attempt ORDER BY started_at")).rows;
			assert.deepEqual(
				attempts.map((a) => [a.target_name, a.status_code]),
				[
					["dev", 503],
					["preview", 200],
				],
			);
		});
	} finally {
		await first.close();
		await second.close();
	}
});

test("F04 with no healthy target the event waits without spending attempts and is delivered after a passing check", async () => {
	const app = await application({ health: 503 });
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			await addTarget(pool, owner, key, groupId, { name: "dev", deliveryUrl: app.base + "/hook", healthUrl: app.base + "/health" });
			await healthyNow(pool);
			await receive(pool, endpoint.ingressKey, Buffer.from("queued"));
			for (let round = 0; round < 3; round++) {
				const waiting = await process(pool, config);
				assert.equal(waiting.state, "retry_wait", "waiting is not a failure");
				assert.equal(waiting.attempt_number, 0, "waiting does not consume attempts");
				await db.query("UPDATE payloadbay.execution SET due_at=clock_timestamp()");
			}

			assert.equal(app.state.received.length, 0);
			app.state.health = 200;
			await healthyNow(pool);
			const delivered = await process(pool, config);
			assert.equal(delivered.state, "succeeded");
			assert.equal(app.state.received.length, 1);
			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.processing_attempt")).rows[0].n, 1, "only the real attempt is recorded");
		});
	} finally {
		await app.close();
	}
});

test("F16 with no healthy target the event is parked, nothing polls it, and it is woken and delivered once a check passes", async () => {
	const app = await application({ health: 503 });
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			await updateTargetGroup(pool, owner, { id: groupId, maxWaitSeconds: 600 });
			await addTarget(pool, owner, key, groupId, { name: "dev", deliveryUrl: app.base + "/hook", healthUrl: app.base + "/health" });
			await healthyNow(pool);
			await receive(pool, endpoint.ingressKey, Buffer.from("parked"));
			const parked = await process(pool, config);
			assert.equal(parked.state, "retry_wait");
			assert.equal(parked.attempt_number, 0, "parking does not spend an attempt");
			assert.ok(parked.waiting_since, "the execution is parked");
			const event = (await db.query("SELECT id,received_at FROM payloadbay.event")).rows[0];
			const limit = event.received_at.getTime() + 600000;
			assert.ok(parked.due_at.getTime() >= limit && parked.due_at.getTime() < limit + 5000, "its own dispatch only ends it at the time limit");
			assert.equal((await eventDetails(pool, owner, event.id)).nextAttemptAt, null, "a parked event has no next try");

			assert.equal(await wakeWaitingExecutions(pool), 0, "nothing is woken while no target is healthy");
			assert.equal((await db.query("SELECT dispatch_generation FROM payloadbay.execution")).rows[0].dispatch_generation, parked.dispatch_generation);

			app.state.health = 200;
			await healthyNow(pool);
			assert.equal(await wakeWaitingExecutions(pool), 1);
			const woken = (await db.query("SELECT * FROM payloadbay.execution")).rows[0];
			assert.equal(woken.waiting_since, null);
			assert.equal(woken.dispatch_generation, parked.dispatch_generation + 1, "waking dispatches the same execution again");
			assert.ok(woken.due_at.getTime() <= Date.now() + 1000);
			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.dispatch WHERE execution_id=$1 AND generation=$2", [woken.id, woken.dispatch_generation])).rows[0].n, 1);
			assert.equal(await wakeWaitingExecutions(pool), 0, "a woken execution is woken once");

			const delivered = await process(pool, config);
			assert.equal(delivered.state, "succeeded");
			assert.equal(app.state.received.length, 1);
			assert.equal(delivered.attempt_number, 1);
			// The dispatch scheduled for the time limit finds a newer generation and does nothing.
			await processEventTask(pool, config)({ executionId: parked.id, endpointId: parked.endpoint_id, generation: parked.dispatch_generation });
			assert.equal((await db.query("SELECT state FROM payloadbay.execution")).rows[0].state, "succeeded");
			assert.equal(app.state.received.length, 1);
		});
	} finally {
		await app.close();
	}
});

test("F17 parked events are woken oldest first in batches, and a paused route's events stay parked", async () => {
	const app = await application({ health: 503 });
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			await addTarget(pool, owner, key, groupId, { name: "dev", deliveryUrl: app.base + "/hook", healthUrl: app.base + "/health" });
			await healthyNow(pool);
			for (const body of ["first", "second", "third"]) {
				await receive(pool, endpoint.ingressKey, Buffer.from(body));
				await process(pool, config, (await db.query("SELECT id FROM payloadbay.execution WHERE state='queued'")).rows[0].id);
			}

			const parked = (await db.query("SELECT id FROM payloadbay.execution WHERE waiting_since IS NOT NULL ORDER BY created_at,id")).rows.map((row) => row.id);
			assert.equal(parked.length, 3);

			app.state.health = 200;
			await healthyNow(pool);
			await db.query("UPDATE payloadbay.endpoint SET paused=true WHERE id=$1", [endpoint.id]);
			assert.equal(await wakeWaitingExecutions(pool), 0, "a paused route holds its parked events");
			await db.query("UPDATE payloadbay.endpoint SET paused=false WHERE id=$1", [endpoint.id]);

			assert.equal(await wakeWaitingExecutions(pool, { limit: 2 }), 2);
			const still = (await db.query("SELECT id FROM payloadbay.execution WHERE waiting_since IS NOT NULL")).rows.map((row) => row.id);
			assert.deepEqual(still, [parked[2]], "the oldest are woken first");
			assert.equal(await wakeWaitingExecutions(pool, { limit: 2 }), 1);

			for (const id of parked) assert.equal((await process(pool, config, id)).state, "succeeded");
			assert.deepEqual(
				app.state.received.map((request) => request.body.toString()),
				["first", "second", "third"],
			);
		});
	} finally {
		await app.close();
	}
});

test("F18 the worker's waker drains parked events in full batches once a target is healthy", async () => {
	const app = await application({ health: 503 });
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			assert.throws(() => startWaitingWaker(pool, { intervalMs: 5 }), /Invalid waiting waker interval/);
			await addTarget(pool, owner, key, groupId, { name: "dev", deliveryUrl: app.base + "/hook", healthUrl: app.base + "/health" });
			await healthyNow(pool);
			for (const body of ["one", "two", "three"]) {
				await receive(pool, endpoint.ingressKey, Buffer.from(body));
				await process(pool, config, (await db.query("SELECT id FROM payloadbay.execution WHERE state='queued'")).rows[0].id);
			}

			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.execution WHERE waiting_since IS NOT NULL")).rows[0].n, 3);

			app.state.health = 200;
			await healthyNow(pool);
			const waker = startWaitingWaker(pool, { intervalMs: 20, limit: 1 });
			try {
				const deadline = Date.now() + 5000;
				while ((await db.query("SELECT count(*)::int AS n FROM payloadbay.execution WHERE waiting_since IS NOT NULL")).rows[0].n > 0) {
					assert.ok(Date.now() < deadline, "the waker woke every parked event");
					await new Promise((resolve) => setTimeout(resolve, 20));
				}
			} finally {
				await waker.stop();
			}
		});
	} finally {
		await app.close();
	}
});

test("F05 an undelivered event fails visibly after the time limit", async () => {
	await forwardingFixture(async ({ pool, db, config, groupId, endpoint, scope }) => {
		await updateTargetGroup(pool, owner, { id: groupId, maxWaitSeconds: 60 });
		await receive(pool, endpoint.ingressKey, Buffer.from("old"));
		// Events are immutable by trigger; age this one in the disposable test database only.
		await db.query("ALTER TABLE payloadbay.event DISABLE TRIGGER USER");
		await db.query("UPDATE payloadbay.event SET received_at=clock_timestamp()-interval '2 minutes'");
		await db.query("ALTER TABLE payloadbay.event ENABLE TRIGGER USER");
		const execution = await process(pool, config);
		assert.equal(execution.state, "failed_terminal");
		assert.equal(execution.final_result.reason, "delivery_time_limit");
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.event")).rows[0].n, 1, "the event is kept, not dropped");
		// The list and the detail report it as given up in delivery, with the reason, not as a failed script.
		const { listEvents } = await import("../../packages/domain/src/events.ts");
		const listed = (await listEvents(pool, owner, { projectId: scope.project, withCounts: true })) as { items: { id: string; status: string; deliveryFailure: string | null }[]; counts?: { attention: number } };
		assert.equal(listed.items[0]!.status, "delivery_failed");
		assert.equal(listed.items[0]!.deliveryFailure, "delivery_time_limit");
		assert.equal(listed.counts?.attention, 1);
		const detail = await eventDetails(pool, owner, listed.items[0]!.id);
		assert.equal((detail.executions[0] as { delivery_failure: string | null }).delivery_failure, "delivery_time_limit");
	});
});

test("F05b an event past its route's time to live is not forwarded and fails as expired", async () => {
	const { updateEndpointDelivery } = await import("../../packages/domain/src/endpoints.ts");
	await forwardingFixture(async ({ pool, db, config, endpoint }) => {
		const version = (await db.query("SELECT config_version FROM payloadbay.endpoint WHERE id=$1", [endpoint.id])).rows[0].config_version;
		assert.deepEqual((await updateEndpointDelivery(pool, owner, { id: endpoint.id, deliveryTtlSeconds: 30, expectedVersion: version })).deliveryTtlSeconds, 30);
		await receive(pool, endpoint.ingressKey, Buffer.from("stale"));
		await db.query("ALTER TABLE payloadbay.event DISABLE TRIGGER USER");
		await db.query("UPDATE payloadbay.event SET received_at=clock_timestamp()-interval '31 seconds'");
		await db.query("ALTER TABLE payloadbay.event ENABLE TRIGGER USER");
		const execution = await process(pool, config);
		assert.equal(execution.state, "failed_terminal");
		assert.equal(execution.final_result.reason, "expired", "the route's time to live is shorter than the group's wait limit");
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt")).rows[0].n, 0, "nothing was sent");
	});
});

/** Events are immutable by trigger; age them in the disposable test database only. */
async function ageEvents(db: PoolClient, interval: string) {
	await db.query("ALTER TABLE payloadbay.event DISABLE TRIGGER USER");
	await db.query("UPDATE payloadbay.event SET received_at=clock_timestamp()-$1::interval", [interval]);
	await db.query("ALTER TABLE payloadbay.event ENABLE TRIGGER USER");
}

test("F05d a replay gets the full delivery window again, through its retries, and the event keeps its date", async () => {
	for (const limit of ["ttl", "group"] as const) {
		const app = await application({ delivery: 503 });
		try {
			await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
				await addTarget(pool, owner, key, groupId, { name: "app", deliveryUrl: app.base + "/hook", healthUrl: app.base + "/health" });
				await healthyNow(pool);
				if (limit === "ttl") await db.query("UPDATE payloadbay.endpoint SET delivery_ttl_seconds=60");
				else await updateTargetGroup(pool, owner, { id: groupId, maxWaitSeconds: 60 });
				await receive(pool, endpoint.ingressKey, Buffer.from("old"));
				await ageEvents(db, "2 hours");
				const reason = limit === "ttl" ? "expired" : "delivery_time_limit";
				assert.equal((await process(pool, config)).final_result.reason, reason, "the first delivery still counts from when the event was received");
				const event = (await db.query("SELECT id,received_at FROM payloadbay.event")).rows[0];
				assert.equal((await eventDetails(pool, owner, event.id)).givesUpAt, new Date(event.received_at.getTime() + 60000).toISOString());

				// The target fails, so the replay waits for its next try inside its own window.
				const replay = await replayEvent(pool, owner, { eventId: event.id, key: "again" });
				const created = (await db.query("SELECT created_at FROM payloadbay.execution WHERE id=$1", [replay.id])).rows[0].created_at as Date;
				assert.equal((await process(pool, config, replay.id)).state, "retry_wait");
				assert.equal(app.state.received.length, 1);
				const detail = await eventDetails(pool, owner, event.id);
				assert.equal(detail.givesUpAt, new Date(created.getTime() + 60000).toISOString(), "the shown deadline counts from the replay");
				assert.equal(detail.receivedAt, event.received_at.toISOString());

				app.state.delivery = 200;
				await healthyNow(pool);
				await db.query("UPDATE payloadbay.execution SET due_at=clock_timestamp() WHERE id=$1", [replay.id]);
				assert.equal((await process(pool, config, replay.id)).state, "succeeded", "a retry of the replay keeps the replay's window");

				// The window of a replay ends too, and a replay of that replay starts another one.
				const late = await replayEvent(pool, owner, { eventId: event.id, key: "late", sourceExecutionId: replay.id });
				await db.query("UPDATE payloadbay.execution SET created_at=created_at-interval '61 seconds' WHERE id=$1", [late.id]);
				assert.equal((await process(pool, config, late.id)).final_result.reason, reason);
				const next = await replayEvent(pool, owner, { eventId: event.id, key: "next", sourceExecutionId: late.id });
				assert.equal((await process(pool, config, next.id)).state, "succeeded");
				assert.equal(app.state.received.length, 3);
			});
		} finally {
			await app.close();
		}
	}
});

test("F05e a bulk replay of old events, its copies included, gets the full delivery window again", async () => {
	const app = await application();
	const mirror = await application();
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			const primary = await addTarget(pool, owner, key, groupId, { name: "app", deliveryUrl: app.base + "/hook", healthUrl: app.base + "/health" });
			const copy = await addTarget(pool, owner, key, groupId, { name: "mirror", deliveryUrl: mirror.base + "/hook", healthUrl: mirror.base + "/health" });
			await healthyNow(pool);
			await updateTargetGroup(pool, owner, { id: groupId, defaultAction: { type: "primary_copy", primary: primary.id, copies: [copy.id] } });
			await db.query("UPDATE payloadbay.endpoint SET delivery_ttl_seconds=60");
			await receive(pool, endpoint.ingressKey, Buffer.from("one"));
			await receive(pool, endpoint.ingressKey, Buffer.from("two"));
			await ageEvents(db, "2 hours");
			const originals = (await db.query("SELECT id,role FROM payloadbay.execution")).rows;
			assert.equal(originals.length, 4);
			for (const { id } of originals) assert.equal((await process(pool, config, id)).final_result.reason, "expired", "copies of the first delivery expire with it");

			const events = (await db.query("SELECT id FROM payloadbay.event")).rows.map((row) => row.id as string);
			await replayEvents(pool, owner, { eventIds: events, key: "bulk", publicationPolicy: "original" });
			const replays = (await db.query("SELECT id FROM payloadbay.execution WHERE NOT (id=ANY($1::uuid[]))", [originals.map((row) => row.id)])).rows;
			assert.equal(replays.length, 4);
			for (const { id } of replays) assert.equal((await process(pool, config, id)).state, "succeeded");
			assert.equal(app.state.received.length, 2);
			assert.equal(mirror.state.received.length, 2);
		});
	} finally {
		await app.close();
		await mirror.close();
	}
});

test("F05c an event whose time to live ends while one target fails is not sent to the next target", async () => {
	const slow = createServer((request, response) => {
		if (request.url === "/health") return void response.writeHead(200).end("health");
		setTimeout(() => response.writeHead(500).end(), 2500);
	});
	await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
	const slowBase = "http://127.0.0.1:" + (slow.address() as AddressInfo).port;
	const next = await application();
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			await addTarget(pool, owner, key, groupId, { name: "slow", deliveryUrl: slowBase + "/hook", healthUrl: slowBase + "/health" });
			await addTarget(pool, owner, key, groupId, { name: "next", deliveryUrl: next.base + "/hook", healthUrl: next.base + "/health" });
			await healthyNow(pool);
			await db.query("UPDATE payloadbay.endpoint SET delivery_ttl_seconds=2");
			await receive(pool, endpoint.ingressKey, Buffer.from("short-lived"));
			const execution = await process(pool, config);
			assert.equal(execution.state, "failed_terminal");
			assert.equal(execution.final_result.reason, "expired");
			assert.deepEqual(
				(await db.query("SELECT target_name FROM payloadbay.delivery_attempt")).rows.map((row) => row.target_name),
				["slow"],
			);
			assert.equal(next.state.received.length, 0, "the next target never receives an expired event");
		});
	} finally {
		await closeServer(slow);
		await next.close();
	}
});

test("F06 a refusal from the application fails the event and keeps the target healthy", async () => {
	const app = await application({ delivery: 400 });
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			await addTarget(pool, owner, key, groupId, { name: "dev", deliveryUrl: app.base + "/hook", healthUrl: app.base + "/health" });
			await healthyNow(pool);
			await receive(pool, endpoint.ingressKey, Buffer.from("bad signature"));
			const execution = await process(pool, config);
			assert.equal(execution.state, "failed_terminal");
			assert.equal(execution.final_result.reason, "target_rejected_400");
			assert.equal((await db.query("SELECT healthy FROM payloadbay.target")).rows[0].healthy, true);
			assert.equal(app.state.received.length, 1, "a refusal is not retried on other targets");
		});
	} finally {
		await app.close();
	}
});

test("F07 a network failure marks the target unhealthy and queues the event", async () => {
	const app = await application();
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			await addTarget(pool, owner, key, groupId, { name: "dev", deliveryUrl: app.base + "/hook", healthUrl: app.base + "/health" });
			await healthyNow(pool);
			await app.close();
			await receive(pool, endpoint.ingressKey, Buffer.from("laptop asleep"));
			const execution = await process(pool, config);
			assert.equal(execution.state, "retry_wait");
			const target = (await db.query("SELECT healthy,last_error FROM payloadbay.target")).rows[0];
			assert.equal(target.healthy, false);
			assert.equal(target.last_error, "delivery_connection_refused");
			assert.equal((await db.query("SELECT network_error FROM payloadbay.delivery_attempt")).rows[0].network_error, "delivery_connection_refused", "the stored error names the cause");
		});
	} finally {
		await app.close().catch(() => {});
	}
});

test("F08 the health prober records failures, recovery and unreachable targets", async () => {
	const app = await application({ health: 500 });
	try {
		await forwardingFixture(async ({ pool, db, groupId }) => {
			await addTarget(pool, owner, key, groupId, { name: "dev", deliveryUrl: app.base + "/hook", healthUrl: app.base + "/health" });
			await addTarget(pool, owner, key, groupId, {
				name: "gone",
				deliveryUrl: "http://127.0.0.1:9/hook",
				healthUrl: "http://127.0.0.1:9/health",
				healthTimeoutMs: 500,
			});
			await db.query("UPDATE payloadbay.target SET next_check_at=clock_timestamp()");
			assert.equal(await probeDueTargets(pool, key), 2);
			assert.equal(await probeDueTargets(pool, key), 0, "a checked target is not due again before its interval");
			const rows = (await db.query("SELECT name,healthy,last_error,consecutive_failures FROM payloadbay.target ORDER BY position")).rows;
			assert.deepEqual(
				rows.map((r) => [r.name, r.healthy, r.last_error, r.consecutive_failures]),
				[
					["dev", false, "http_500", 1],
					["gone", false, "unreachable", 1],
				],
			);
			app.state.health = 204;
			await db.query("UPDATE payloadbay.target SET next_check_at=clock_timestamp() WHERE name='dev'");
			await probeDueTargets(pool, key);
			const recovered = (await db.query("SELECT healthy,last_error,consecutive_failures FROM payloadbay.target WHERE name='dev'")).rows[0];
			assert.deepEqual([recovered.healthy, recovered.last_error, recovered.consecutive_failures], [true, null, 0]);
		});
	} finally {
		await app.close();
	}
});

test("F09 an event can be replayed and is delivered again with its attempts listed", async () => {
	const app = await application();
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			await addTarget(pool, owner, key, groupId, { name: "dev", deliveryUrl: app.base + "/hook", healthUrl: app.base + "/health" });
			await healthyNow(pool);
			await receive(pool, endpoint.ingressKey, Buffer.from("replay me"));
			await process(pool, config);
			const eventId = (await db.query("SELECT id FROM payloadbay.event")).rows[0].id;
			await replayEvent(pool, owner, { eventId, key: "replay-1", publicationPolicy: "original" });
			const replayed = (await db.query("SELECT id FROM payloadbay.execution WHERE state='queued'")).rows[0].id;
			const execution = await process(pool, config, replayed);
			assert.equal(execution.state, "succeeded");
			assert.equal(app.state.received.length, 2);
			assert.notEqual(app.state.received[0].headers["x-payloadbay-delivery-id"], app.state.received[1].headers["x-payloadbay-delivery-id"]);
			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt WHERE target_name='dev'")).rows[0].n, 2);
		});
	} finally {
		await app.close();
	}
});

test("F12 an allowlisted loopback receiver gets the event while other private targets stay blocked", async () => {
	const app = await application();
	try {
		await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
			const port = Number(new URL(app.base).port);
			const target = { name: "local", deliveryUrl: app.base + "/webhooks/payments", healthUrl: app.base + "/health" };
			await withTargetEnv({ PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "false", PAYLOADBAY_ALLOWED_TARGET_HOSTS: "127.0.0.1:" + (port + 1) }, async () => {
				await assert.rejects(addTarget(pool, owner, key, groupId, target), { code: "invalid_target" }, "a listed address with another port is still refused");
			});
			await withTargetEnv({ PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "false", PAYLOADBAY_ALLOWED_TARGET_HOSTS: "localhost, 127.0.0.1:" + port + ", 10.0.0.0/8" }, async () => {
				await addTarget(pool, owner, key, groupId, target);
				await healthyNow(pool);
				await receive(pool, endpoint.ingressKey, Buffer.from("payload"));
				const execution = await process(pool, config);
				assert.equal(execution.state, "succeeded");
				assert.equal(app.state.received.length, 1);
				assert.equal((await db.query("SELECT status_code FROM payloadbay.delivery_attempt")).rows[0].status_code, 200);
				await assert.rejects(addTarget(pool, owner, key, groupId, { name: "other", deliveryUrl: "http://192.168.1.10/delivery", healthUrl: "http://192.168.1.10/health" }), { code: "invalid_target" }, "an unlisted private address stays blocked");
			});
		});
	} finally {
		await app.close();
	}
});

test("F14 the built-in test receiver takes deliveries while every other private address stays blocked", async () => {
	await forwardingFixture(async ({ pool, db, config, groupId, endpoint }) => {
		await withTargetEnv(
			{
				PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "",
				PAYLOADBAY_ALLOWED_TARGET_HOSTS: "",
				PUBLIC_URL: "http://localhost:9",
				COOLIFY_URL: "",
			},
			async () => {
				for (const deliveryUrl of ["http://localhost:9/api/test-receiver?x=1", "http://localhost:9/api/test-receiver/", "http://localhost:9/api/v1/health", "http://localhost:10/api/test-receiver", "http://127.0.0.1:9/api/test-receiver"]) await assert.rejects(addTarget(pool, owner, key, groupId, { name: "other", deliveryUrl }), { code: "invalid_target" }, deliveryUrl);

				const target = await addTarget(pool, owner, key, groupId, { name: "Test receiver", deliveryUrl: "http://localhost:9/api/test-receiver" });
				assert.equal((await checkTargetNow(pool, owner, key, target.id)).health.healthy, true);
				assert.equal((await sendTestEvent(pool, owner, key, target.id)).status, 200);
				await receive(pool, endpoint.ingressKey, Buffer.from("secret payload"));
				assert.equal((await process(pool, config)).state, "succeeded");
				const attempt = (await db.query("SELECT id,status_code,response_body FROM payloadbay.delivery_attempt")).rows[0];
				assert.equal(attempt.status_code, 200);
				assert.equal(attempt.response_body.toString(), "Received by the Payload Bay test receiver. Nothing was kept.");
				const detail = await deliveryAttemptDetails(pool, owner, attempt.id);
				assert.equal(Buffer.from(detail.request!.body, "base64").toString(), "secret payload", "the sent request shows in the delivery details");
			},
		);
	});
});

test("F15 a test can send a body of its own with its content type", async () => {
	await forwardingFixture(async ({ pool, groupId }) => {
		const app = await application();
		try {
			const target = await addTarget(pool, owner, key, groupId, { name: "A", deliveryUrl: app.base + "/hook" });
			await sendTestEvent(pool, owner, key, target.id);
			await sendTestEvent(pool, owner, key, target.id, { body: "total=49", contentType: "application/x-www-form-urlencoded" });
			assert.equal(app.state.received[0].headers["content-type"], "application/json");
			assert.equal(app.state.received[1].headers["content-type"], "application/x-www-form-urlencoded");
			assert.equal(app.state.received[1].body.toString(), "total=49");
			assert.equal(app.state.received[1].headers["x-payloadbay-test"], "true");
		} finally {
			await app.close();
		}
	});
});

test("F10 group and target management validates input, hides header values and protects groups in use", async () => {
	await forwardingFixture(async ({ pool, db, groupId, scope }) => {
		await assert.rejects(addTarget(pool, owner, key, groupId, { name: "x", deliveryUrl: "ftp://example.test/hook", healthUrl: "https://example.test/health" }), { code: "invalid_target" });
		await assert.rejects(addTarget(pool, owner, key, groupId, { name: "x", deliveryUrl: "https://user:pass@example.test/hook", healthUrl: "https://example.test/health" }), { code: "invalid_target" });
		await assert.rejects(
			addTarget(pool, owner, key, groupId, {
				name: "x",
				deliveryUrl: "https://example.test/hook",
				healthUrl: "https://example.test/health",
				healthIntervalSeconds: 1,
			}),
			{ code: "invalid_input" },
		);
		await assert.rejects(
			addTarget(pool, owner, key, groupId, {
				name: "x",
				deliveryUrl: "https://example.test/hook",
				healthUrl: "https://example.test/health",
				healthHeaders: { "bad header": "v" },
			}),
			{ code: "invalid_headers" },
		);
		const target = await addTarget(pool, owner, key, groupId, {
			name: "secure",
			deliveryUrl: "https://example.test/hook",
			healthUrl: "https://example.test/health",
			healthHeaders: { authorization: "Bearer very-secret" },
		});
		assert.equal(target.hasHealthHeaders, true);
		assert.equal(JSON.stringify(await listTargetGroups(pool, owner, scope.project)).includes("very-secret"), false, "header values are never returned");
		const raw = (await db.query("SELECT health_headers FROM payloadbay.target WHERE id=$1", [target.id])).rows[0].health_headers as Buffer;
		assert.equal(raw.toString("utf8").includes("very-secret"), false, "header values are encrypted at rest");
		await assert.rejects(addTarget(pool, owner, key, groupId, { name: "secure", deliveryUrl: "https://example.test/hook", healthUrl: "https://example.test/health" }), { code: "name_conflict" });

		await db.query("UPDATE payloadbay.target SET healthy=true WHERE id=$1", [target.id]);
		const changed = await updateTarget(pool, owner, key, target.id, { healthUrl: "https://example.test/other", position: 5 });
		assert.equal(changed.health.healthy, false, "a changed health check must pass again");
		assert.equal(changed.position, 5);
		const cleared = await updateTarget(pool, owner, key, target.id, { healthHeaders: {}, enabled: false });
		assert.equal(cleared.hasHealthHeaders, false);
		assert.equal(cleared.enabled, false);
		assert.equal((await getTargetGroup(pool, owner, groupId)).targets.length, 1);

		await assert.rejects(deleteTargetGroup(pool, owner, groupId), { code: "group_in_use" });
		await assert.rejects(
			createForwardEndpoint(pool, owner, {
				projectId: scope.project,
				name: "Other",
				slug: "payments",
				groupId,
			}),
			{ code: "slug_conflict" },
		);
		await removeTarget(pool, owner, target.id);
		await assert.rejects(removeTarget(pool, owner, target.id), { code: "not_found" });
		await assert.rejects(updateTarget(pool, owner, key, target.id, { name: "gone" }), { code: "not_found" });
		await assert.rejects(getTargetGroup(pool, owner, "00000000-0000-4000-8000-000000000000"), { code: "not_found" });
		await assert.rejects(createTargetGroup(pool, owner, { projectId: scope.project, name: "app-instances" }), { code: "name_conflict" });
		await assert.rejects(updateTargetGroup(pool, owner, { id: groupId, name: " " }), { code: "invalid_input" });
	});
});

test("F13 a group created with its first target stores both or neither", async () => {
	await forwardingFixture(async ({ pool, db, scope }) => {
		const groupCount = async (name: string) => (await db.query("SELECT count(*)::int AS n FROM payloadbay.target_group WHERE project_id=$1 AND name=$2", [scope.project, name])).rows[0].n as number;

		const created = await createTargetGroup(
			pool,
			owner,
			{
				projectId: scope.project,
				name: "Billing",
				target: {
					kind: "http",
					name: "Billing",
					deliveryUrl: "https://example.test/hook",
					deliveryHeaders: { authorization: "Bearer very-secret" },
				},
			},
			key,
		);
		assert.equal(created.targets.length, 1);
		assert.equal(created.targets[0]!.name, "Billing");
		assert.equal(created.targets[0]!.position, 1);
		assert.equal(created.targets[0]!.hasDeliveryHeaders, true);
		assert.deepEqual(
			(await getTargetGroup(pool, owner, created.id)).targets.map((target) => target.id),
			[created.targets[0]!.id],
		);

		const crane = await createTargetGroup(pool, owner, { projectId: scope.project, name: "Local app", target: { kind: "crane", name: "Local app", deliveryUrl: "http://127.0.0.1:3000/webhooks" } }, key);
		assert.equal(crane.targets[0]!.kind, "crane");

		// A target refused by validation creates no group.
		await assert.rejects(createTargetGroup(pool, owner, { projectId: scope.project, name: "Refused URL", target: { name: "x", deliveryUrl: "ftp://example.test/hook" } }, key), { code: "invalid_target" });
		assert.equal(await groupCount("Refused URL"), 0);

		// A target the database refuses after the group was inserted rolls the group back too.
		await db.query("ALTER TABLE payloadbay.target ADD CONSTRAINT fixture_refuse CHECK (name<>'refused')");
		await assert.rejects(createTargetGroup(pool, owner, { projectId: scope.project, name: "Rolled back", target: { name: "refused", deliveryUrl: "https://example.test/hook" } }, key));
		assert.equal(await groupCount("Rolled back"), 0);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.audit WHERE operation='target_group.created' AND resource_id NOT IN (SELECT id::text FROM payloadbay.target_group)")).rows[0].n, 0, "no audit entry for a group that doesn't exist");
	});
});

test("F11 callers without the destinations permission cannot manage targets", async () => {
	await forwardingFixture(async ({ pool, groupId, scope }) => {
		const stranger = { userId: "stranger" };
		await assert.rejects(createTargetGroup(pool, stranger, { projectId: scope.project, name: "nope" }));
		await assert.rejects(addTarget(pool, stranger, key, groupId, { name: "x", deliveryUrl: "https://example.test/h", healthUrl: "https://example.test/h" }));
		await assert.rejects(listTargetGroups(pool, stranger, scope.project));
		await assert.rejects(
			createForwardEndpoint(pool, stranger, {
				projectId: scope.project,
				name: "x",
				slug: "x",
				groupId,
			}),
		);
	});
});
