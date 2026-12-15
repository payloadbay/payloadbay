import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { closeServer } from "../helpers/http-server.ts";
import type { Pool, PoolClient } from "pg";
import { authFixture, fixtureConfig } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { craneTargetInput, targetInput, targetUpdateInput } from "../../packages/contracts/src/forwarding.ts";
import { receiveIngress } from "../../packages/domain/src/ingress.ts";
import { processEventTask } from "../../apps/worker/src/tasks/process-event.ts";
import { addTarget, createForwardEndpoint, createTargetGroup, listTargetGroups, probeDueTargets, updateTarget } from "../../packages/domain/src/forwarding.ts";
import { claimCraneDelivery, completeCraneDelivery, createTargetCraneCredential, revokeTargetCraneCredential, cranePresenceSeconds } from "../../packages/domain/src/crane.ts";
import { replayEvent } from "../../packages/domain/src/replay.ts";

const owner = { userId: "fixture-owner" };
const key = "fixture-encryption-key-32-characters";
const signature = "t=1733000000,v1=" + createHmac("sha256", "provider-secret").update("payload").digest("hex");

type Received = { method: string; headers: IncomingMessage["headers"]; body: Buffer };

/** A private local receiver (behind the Crane) or a public HTTP target, with a health route. */
async function application(behaviour: { delivery?: number } = {}) {
	const state = { delivery: behaviour.delivery ?? 200, received: [] as Received[] };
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

	return { state, base, close: () => closeServer(server) };
}

/** The Crane endpoints exactly as the Next routes expose them, over a real HTTP listener. */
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

type Behaviour = "deliver" | "drop-mid-lease" | "receiver-down";

/** One Crane poll, as the standalone agent performs it: claim, deliver locally to its fixed target, acknowledge. */
async function poll(coreUrl: string, token: string, local: string, behaviour: Behaviour = "deliver") {
	const authorization = "Bearer " + token;
	const claim = await fetch(coreUrl + "/api/v1/crane/claim", { method: "POST", headers: { authorization } });
	if (claim.status === 204) return { state: "idle" as const };
	if (claim.status !== 200) return { state: "rejected" as const, status: claim.status };
	const envelope = await claim.json();
	// A dropped Crane holds the lease and never reports back.
	if (behaviour === "drop-mid-lease") return { state: "dropped" as const, envelope };
	let result: unknown;
	if (behaviour === "receiver-down") result = { networkError: "local_delivery_failed" };
	else {
		const response = await fetch(local, {
			method: envelope.method,
			headers: { ...envelope.headers, "x-payloadbay-delivery-id": envelope.idempotencyKey },
			body: Buffer.from(envelope.bodyBase64, "base64"),
			redirect: "manual",
		});
		result = { status: response.status, bodyBase64: Buffer.from(await response.arrayBuffer()).toString("base64"), contentType: response.headers.get("content-type") ?? "" };
	}

	const ack = await fetch(coreUrl + "/api/v1/crane/deliveries/" + envelope.id + "/complete", { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify({ leaseToken: envelope.leaseToken, result }) });

	return { state: "reported" as const, envelope, ack: ack.status };
}

/** A Crane that keeps polling until stopped, like the agent's loop. */
function connectCrane(coreUrl: string, token: string, local: string, behaviour: Behaviour = "deliver") {
	let stopped = false;
	const outcomes: Awaited<ReturnType<typeof poll>>[] = [];
	const loop = (async () => {
		while (!stopped) {
			const outcome = await poll(coreUrl, token, local, behaviour).catch(() => ({ state: "idle" }) as Awaited<ReturnType<typeof poll>>);
			if (outcome.state !== "idle") outcomes.push(outcome);
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	})();

	const crane = {
		outcomes,
		async stop() {
			stopped = true;
			await loop;
		},
	};
	running.push(crane);

	return crane;
}

/** Cranes still polling when a test ends, so a failed assertion cannot leave the process hanging. */
const running: { stop(): Promise<void> }[] = [];

type Fixture = {
	pool: Pool;
	db: PoolClient;
	scope: Awaited<ReturnType<typeof seedScope>>;
	config: ReturnType<typeof fixtureConfig>;
	groupId: string;
	endpoint: { id: string; ingressKey: string };
};

async function fixture(run: (f: Fixture) => Promise<void>) {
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

async function process(pool: Pool, config: ReturnType<typeof fixtureConfig>, executionId?: string) {
	// Without an explicit id, take the execution that is still waiting to be processed.
	const execution = (await pool.query("SELECT id,endpoint_id,dispatch_generation FROM payloadbay.execution WHERE ($1::uuid IS NULL OR id=$1) ORDER BY (state IN ('queued','retry_wait')) DESC,id DESC LIMIT 1", [executionId ?? null])).rows[0];
	await processEventTask(pool, config)({ executionId: execution.id, endpointId: execution.endpoint_id, generation: execution.dispatch_generation });

	return (await pool.query("SELECT * FROM payloadbay.execution WHERE id=$1", [execution.id])).rows[0];
}

const craneTarget = async (pool: Pool, groupId: string, name = "laptop", extra: { deliveryTimeoutMs?: number; healthIntervalSeconds?: number; position?: number } = {}) => {
	const target = await addTarget(pool, owner, key, groupId, { kind: "crane", name, ...extra });
	const credential = await createTargetCraneCredential(pool, owner, target.id);

	return { ...target, token: credential.token };
};

const digestOf = (executionId: string) =>
	createHash("sha256")
		.update("forward:" + executionId)
		.digest("hex");

test("RT01 a Crane target is unhealthy until its Crane polls, then healthy, and unhealthy again once it stops", async () => {
	await fixture(async ({ pool, db, groupId }) => {
		const app = await application();
		const server = await core(pool);
		try {
			const target = await craneTarget(pool, groupId);
			assert.equal(target.kind, "crane");
			assert.equal(target.deliveryUrl, null);
			assert.equal(target.healthUrl, null);
			assert.equal(target.crane?.state, "never_connected");
			assert.equal(target.crane?.hasCredential, false, "the credential is created after the target");
			assert.equal(target.health.healthy, false);
			assert.equal(target.health.lastError, "crane_never_connected");
			assert.equal(await probeDueTargets(pool, key), 0, "the HTTP prober does not touch a Crane target");

			assert.equal((await poll(server.url, target.token, app.base)).state, "idle");
			const connected = (await listTargetGroups(pool, owner, (await db.query("SELECT project_id FROM payloadbay.target_group WHERE id=$1", [groupId])).rows[0].project_id))[0].targets[0];
			assert.equal(connected.health.healthy, true);
			assert.equal(connected.crane?.state, "connected");
			assert.equal(connected.crane?.hasCredential, true);
			assert.equal(connected.health.lastError, null);
			assert.ok(connected.crane?.lastSeenAt);

			await db.query("UPDATE payloadbay.target SET runner_seen_at=clock_timestamp()-make_interval(secs=>$1)", [cranePresenceSeconds + 1]);
			const gone = (await listTargetGroups(pool, owner, (await db.query("SELECT project_id FROM payloadbay.target_group WHERE id=$1", [groupId])).rows[0].project_id))[0].targets[0];
			assert.equal(gone.health.healthy, false);
			assert.equal(gone.crane?.state, "disconnected");
			assert.equal(gone.health.lastError, "crane_disconnected");
		} finally {
			await server.close();
			await app.close();
		}
	});
});

test("RT02 a connected Crane receives the event over HTTP with exact bytes and headers, and the attempt records the Crane target", async () => {
	const local = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		const server = await core(pool);
		const target = await craneTarget(pool, groupId);
		const crane = connectCrane(server.url, target.token, local.base + "/hook");
		try {
			await new Promise((resolve) => setTimeout(resolve, 200));
			const body = Buffer.from([0, 255, 42, 128, 10]);
			await receive(pool, endpoint.ingressKey, body);
			const execution = await process(pool, config);
			assert.equal(execution.state, "succeeded");
			assert.equal(local.state.received.length, 1);
			const received = local.state.received[0];
			assert.deepEqual(received.body, body, "the stored bytes arrive unchanged");
			assert.equal(received.method, "POST");
			assert.equal(received.headers["x-provider-signature"], signature);
			assert.equal(received.headers["content-type"], "application/json");
			assert.equal(received.headers["x-payloadbay-delivery-id"], digestOf(execution.id));
			assert.equal(received.headers["x-payloadbay-attempt"], String(execution.attempt_number));
			assert.ok(received.headers["x-payloadbay-event-id"]);

			const attempts = (await db.query("SELECT target_id,target_name,target_kind,status_code,network_error,ended_at FROM payloadbay.delivery_attempt")).rows;
			assert.equal(attempts.length, 1);
			assert.equal(attempts[0].target_id, target.id);
			assert.equal(attempts[0].target_name, "laptop");
			assert.equal(attempts[0].target_kind, "crane");
			assert.equal(attempts[0].status_code, 200);
			assert.equal(attempts[0].network_error, null);
			assert.ok(attempts[0].ended_at);
			assert.equal(crane.outcomes.filter((o) => o.state === "reported").length, 1);
			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.runner_delivery WHERE payload IS NOT NULL OR result IS NOT NULL")).rows[0].n, 0, "request and response envelopes are cleared");
		} finally {
			await crane.stop();
			await server.close();
		}
	});
	await local.close();
});

test("RT03 priority decides between a Crane target and an HTTP target, and an unhealthy first target fails over", async () => {
	const local = await application();
	const remote = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		const server = await core(pool);
		const crane = await craneTarget(pool, groupId, "laptop", { position: 1 });
		await addTarget(pool, owner, key, groupId, {
			name: "cloud",
			position: 2,
			deliveryUrl: remote.base + "/hook",
			healthUrl: remote.base + "/health",
		});
		await probeDueTargets(pool, key);
		try {
			// The Crane is not connected: the HTTP target below it receives the event.
			await receive(pool, endpoint.ingressKey, Buffer.from("first"));
			assert.equal((await process(pool, config)).state, "succeeded");
			assert.equal(remote.state.received.length, 1);
			assert.equal(local.state.received.length, 0);

			// The Crane connects and, being first by priority, takes the next event.
			const connected = connectCrane(server.url, crane.token, local.base + "/hook");
			await new Promise((resolve) => setTimeout(resolve, 200));
			await receive(pool, endpoint.ingressKey, Buffer.from("second"));
			assert.equal((await process(pool, config)).state, "succeeded");
			assert.equal(local.state.received.length, 1);
			assert.equal(remote.state.received.length, 1, "exactly one target receives each event");
			await connected.stop();

			assert.deepEqual(
				(await db.query("SELECT target_name,target_kind FROM payloadbay.delivery_attempt ORDER BY started_at")).rows.map((a) => [a.target_name, a.target_kind]),
				[
					["cloud", "http"],
					["laptop", "crane"],
				],
			);
		} finally {
			await server.close();
		}
	});
	await local.close();
	await remote.close();
});

test("RT04 with only a disconnected Crane the event queues, and is delivered after the Crane reconnects", async () => {
	const local = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		const server = await core(pool);
		const target = await craneTarget(pool, groupId);
		try {
			await receive(pool, endpoint.ingressKey, Buffer.from("queued"));
			for (let round = 0; round < 2; round++) {
				const waiting = await process(pool, config);
				assert.equal(waiting.state, "retry_wait");
				assert.equal(waiting.attempt_number, 0, "waiting does not spend attempts");
				await db.query("UPDATE payloadbay.execution SET due_at=clock_timestamp()");
			}

			assert.equal(local.state.received.length, 0);
			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt")).rows[0].n, 0);

			const crane = connectCrane(server.url, target.token, local.base + "/hook");
			await new Promise((resolve) => setTimeout(resolve, 200));
			const delivered = await process(pool, config);
			await crane.stop();
			assert.equal(delivered.state, "succeeded");
			assert.deepEqual(local.state.received[0].body, Buffer.from("queued"));
		} finally {
			await server.close();
		}
	});
	await local.close();
});

test("RT05 a Crane that drops mid-lease lets the lease expire; the event fails over, and is redelivered with the same identity after reconnecting", async () => {
	const local = await application();
	const remote = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		const server = await core(pool);
		const crane = await craneTarget(pool, groupId, "laptop", { position: 1, deliveryTimeoutMs: 3000, healthIntervalSeconds: 2 });
		await addTarget(pool, owner, key, groupId, {
			name: "cloud",
			position: 2,
			deliveryUrl: remote.base + "/hook",
			healthUrl: remote.base + "/health",
		});
		await probeDueTargets(pool, key);
		try {
			const dropping = connectCrane(server.url, crane.token, local.base + "/hook", "drop-mid-lease");
			await new Promise((resolve) => setTimeout(resolve, 200));
			await receive(pool, endpoint.ingressKey, Buffer.from("important"));
			const execution = await process(pool, config);
			await dropping.stop();
			assert.equal(execution.state, "succeeded", "the next healthy target delivered it");
			assert.equal(remote.state.received.length, 1);
			assert.equal(local.state.received.length, 0, "the dropped Crane never reached its receiver");
			assert.equal(dropping.outcomes.filter((o) => o.state === "dropped").length, 1, "the lease was taken exactly once");

			const attempts = (await db.query("SELECT target_name,target_kind,status_code,network_error FROM payloadbay.delivery_attempt ORDER BY started_at")).rows;
			assert.deepEqual(
				attempts.map((a) => [a.target_name, a.target_kind, a.status_code, a.network_error]),
				[
					["laptop", "crane", null, "crane_lease_expired"],
					["cloud", "http", 200, null],
				],
			);
			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.runner_delivery WHERE payload IS NOT NULL")).rows[0].n, 0, "the expired lease's payload is cleared");

			// The dropped lease cannot be acknowledged late.
			const stale = (dropping.outcomes.find((o) => o.state === "dropped") as { envelope: { id: string; leaseToken: string } }).envelope;
			await assert.rejects(completeCraneDelivery(pool, crane.token, stale.id, stale.leaseToken, { status: 200, bodyBase64: "", contentType: "" }), { code: "stale_delivery" });

			// The Crane is held out of rotation, even though it polled: the failure counts against the target.
			const held = (await listTargetGroups(pool, owner, (await db.query("SELECT project_id FROM payloadbay.target_group WHERE id=$1", [groupId])).rows[0].project_id))[0].targets[0];
			assert.equal(held.crane?.state, "delivery_failed");
			assert.equal(held.health.healthy, false);
			assert.equal(held.health.lastError, "crane_lease_expired");
			assert.equal(held.health.consecutiveFailures, 1);

			// Reconnected and past the hold, a replay of the same event goes to the Crane again with the same identity key.
			await db.query("UPDATE payloadbay.target SET runner_hold_until=NULL");
			const healthy = connectCrane(server.url, crane.token, local.base + "/hook");
			await new Promise((resolve) => setTimeout(resolve, 200));
			const eventId = (await db.query("SELECT id FROM payloadbay.event")).rows[0].id;
			await replayEvent(pool, owner, { eventId, key: "replay-1", publicationPolicy: "original" });
			const replayedId = (await db.query("SELECT id FROM payloadbay.execution WHERE state='queued'")).rows[0].id;
			const replayed = await process(pool, config, replayedId);
			await healthy.stop();
			assert.equal(replayed.state, "succeeded");
			assert.equal(local.state.received.length, 1);
			assert.notEqual(replayed.id, execution.id, "an explicit replay is a new execution");
			assert.equal(local.state.received[0].headers["x-payloadbay-delivery-id"], digestOf(replayed.id));
			assert.equal((await db.query("SELECT consecutive_failures FROM payloadbay.target WHERE id=$1", [crane.id])).rows[0].consecutive_failures, 0, "a delivered event clears the failure count");
		} finally {
			await server.close();
		}
	});
	await local.close();
	await remote.close();
});

test("RT06 a redelivery of the same execution keeps its identity key across attempts", async () => {
	const local = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		const server = await core(pool);
		const crane = await craneTarget(pool, groupId, "laptop", { deliveryTimeoutMs: 2500, healthIntervalSeconds: 2 });
		try {
			await receive(pool, endpoint.ingressKey, Buffer.from("once-please"));
			const dropping = connectCrane(server.url, crane.token, local.base + "/hook", "drop-mid-lease");
			await new Promise((resolve) => setTimeout(resolve, 200));
			const first = await process(pool, config);
			await dropping.stop();
			assert.equal(first.state, "retry_wait", "with no other target the event waits for a healthy Crane");
			assert.equal((await db.query("SELECT network_error FROM payloadbay.delivery_attempt")).rows[0].network_error, "crane_lease_expired");

			await db.query("UPDATE payloadbay.target SET runner_hold_until=NULL");
			await db.query("UPDATE payloadbay.execution SET due_at=clock_timestamp()");
			const healthy = connectCrane(server.url, crane.token, local.base + "/hook");
			await new Promise((resolve) => setTimeout(resolve, 200));
			const second = await process(pool, config, first.id);
			await healthy.stop();
			assert.equal(second.state, "succeeded");
			assert.equal(second.id, first.id);
			assert.equal(local.state.received[0].headers["x-payloadbay-delivery-id"], digestOf(first.id));
			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt")).rows[0].n, 2);
		} finally {
			await server.close();
		}
	});
	await local.close();
});

test("RT07 a Crane whose receiver is down holds the target out of rotation, and an application refusal fails the event without unhealthying it", async () => {
	const local = await application();
	const remote = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		const server = await core(pool);
		const crane = await craneTarget(pool, groupId, "laptop", { position: 1, healthIntervalSeconds: 60 });
		await addTarget(pool, owner, key, groupId, {
			name: "cloud",
			position: 2,
			deliveryUrl: remote.base + "/hook",
			healthUrl: remote.base + "/health",
		});
		await probeDueTargets(pool, key);
		try {
			const down = connectCrane(server.url, crane.token, local.base + "/hook", "receiver-down");
			await new Promise((resolve) => setTimeout(resolve, 200));
			await receive(pool, endpoint.ingressKey, Buffer.from("a"));
			assert.equal((await process(pool, config)).state, "succeeded");
			await down.stop();
			assert.equal(remote.state.received.length, 1);
			assert.equal((await db.query("SELECT network_error FROM payloadbay.delivery_attempt ORDER BY started_at LIMIT 1")).rows[0].network_error, "crane_local_delivery_failed");

			// The hold outlasts the Crane's polling: the next event skips the Crane until the hold ends.
			const polling = connectCrane(server.url, crane.token, local.base + "/hook");
			await new Promise((resolve) => setTimeout(resolve, 200));
			await receive(pool, endpoint.ingressKey, Buffer.from("b"));
			assert.equal((await process(pool, config)).state, "succeeded");
			assert.equal(remote.state.received.length, 2);
			assert.equal(local.state.received.length, 0);

			await db.query("UPDATE payloadbay.target SET runner_hold_until=NULL");
			local.state.delivery = 422;
			await receive(pool, endpoint.ingressKey, Buffer.from("c"));
			const refused = await process(pool, config);
			await polling.stop();
			assert.equal(refused.state, "failed_terminal");
			assert.equal(refused.final_result.reason, "target_rejected_422");
			assert.equal(remote.state.received.length, 2, "a refusal does not fail over");
			assert.equal((await db.query("SELECT runner_hold_until FROM payloadbay.target WHERE id=$1", [crane.id])).rows[0].runner_hold_until, null, "the Crane target stays healthy");
		} finally {
			await server.close();
		}
	});
	await local.close();
	await remote.close();
});

test("RT08 a target credential reaches only its own target, and revoked, foreign or HTTP-target credentials are refused", async () => {
	const local = await application();
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		const server = await core(pool);
		const first = await craneTarget(pool, groupId, "first", { position: 1, deliveryTimeoutMs: 5000 });
		const second = await craneTarget(pool, groupId, "second", { position: 2 });
		const http = await addTarget(pool, owner, key, groupId, { name: "cloud", deliveryUrl: local.base + "/hook", healthUrl: local.base + "/health" });
		try {
			await assert.rejects(createTargetCraneCredential(pool, owner, http.id), { code: "invalid_target" });
			await assert.rejects(createTargetCraneCredential(pool, { userId: "someone-else" }, first.id), (error: { status?: number }) => error.status === 401 || error.status === 403);
			assert.equal((await poll(server.url, "pabc_" + "0".repeat(64), local.base)).state, "rejected");

			// Queue a delivery for the first target only, then try to take it with the second target's credential.
			await poll(server.url, first.token, local.base);
			await receive(pool, endpoint.ingressKey, Buffer.from("scoped"));
			const processing = process(pool, config);
			for (let i = 0; i < 100 && !(await pool.query("SELECT 1 FROM payloadbay.runner_delivery WHERE payload IS NOT NULL")).rowCount; i++) await new Promise((resolve) => setTimeout(resolve, 50));
			assert.equal((await poll(server.url, second.token, local.base)).state, "idle", "another target's credential gets nothing");
			const taken = await poll(server.url, first.token, local.base);
			assert.equal(taken.state, "reported");
			assert.equal((await processing).state, "succeeded");

			// Rotation revokes the earlier credential; revocation stops the new one.
			const rotated = await createTargetCraneCredential(pool, owner, first.id);
			assert.equal((await poll(server.url, first.token, local.base)).state, "rejected");
			assert.equal((await poll(server.url, rotated.token, local.base)).state, "idle");
			await revokeTargetCraneCredential(pool, owner, first.id);
			assert.equal((await poll(server.url, rotated.token, local.base)).state, "rejected");
			assert.deepEqual((await db.query("SELECT operation FROM payloadbay.audit WHERE operation LIKE 'crane.credential.%' AND resource_id=$1 ORDER BY created_at,operation", [first.id])).rows.map((r) => r.operation).sort(), ["crane.credential.created", "crane.credential.created", "crane.credential.revoked"]);
		} finally {
			await server.close();
		}
	});
	await local.close();
});

test("RT09 Crane target input has a local URL but no health check, cannot change kind, and the contracts accept both kinds", async () => {
	await fixture(async ({ pool, groupId }) => {
		await assert.rejects(addTarget(pool, owner, key, groupId, { kind: "crane", name: "bad", healthUrl: "http://127.0.0.1/health" } as never), { code: "invalid_target" });
		await assert.rejects(addTarget(pool, owner, key, groupId, { kind: "ssh", name: "bad" } as never), { code: "invalid_target" });
		const target = await addTarget(pool, owner, key, groupId, {
			kind: "crane",
			name: "laptop",
			deliveryHeaders: { "x-team": "payments" },
			deliveryTimeoutMs: 4000,
		});
		assert.equal(target.hasDeliveryHeaders, true);
		await assert.rejects(updateTarget(pool, owner, key, target.id, { healthUrl: "http://127.0.0.1/health" }), { code: "invalid_target" });
		assert.equal((await updateTarget(pool, owner, key, target.id, { deliveryUrl: "http://127.0.0.1/hook" })).deliveryUrl, "http://127.0.0.1/hook", "a Crane target may name a private local URL");
		const renamed = await updateTarget(pool, owner, key, target.id, { name: "desk", position: 5, enabled: false });
		assert.deepEqual([renamed.name, renamed.position, renamed.enabled, renamed.kind], ["desk", 5, false, "crane"]);
	});

	assert.ok(craneTargetInput.safeParse({ kind: "crane", name: "laptop" }).success);
	assert.ok(targetInput.safeParse({ kind: "crane", name: "laptop", healthIntervalSeconds: 30 }).success);
	assert.ok(targetInput.safeParse({ name: "app", deliveryUrl: "https://app.example.test/hook", healthUrl: "https://app.example.test/health" }).success, "HTTP targets keep their existing shape");
	assert.ok(
		targetInput.safeParse({
			kind: "http",
			name: "app",
			deliveryUrl: "https://app.example.test/hook",
			healthUrl: "https://app.example.test/health",
		}).success,
	);
	assert.ok(targetInput.safeParse({ kind: "crane", name: "laptop", deliveryUrl: "http://localhost:3000/hook" }).success);
	assert.ok(!targetInput.safeParse({ kind: "crane", name: "laptop", healthUrl: "http://localhost:3000/health" }).success);
	assert.ok(!targetInput.safeParse({ name: "app" }).success);
	assert.ok(!targetUpdateInput.safeParse({ kind: "crane" }).success);
});

test("RT10 a disabled Crane target is skipped even while its Crane is connected", async () => {
	const local = await application();
	const remote = await application();
	await fixture(async ({ pool, config, groupId, endpoint }) => {
		const server = await core(pool);
		const crane = await craneTarget(pool, groupId, "laptop", { position: 1 });
		await addTarget(pool, owner, key, groupId, {
			name: "cloud",
			position: 2,
			deliveryUrl: remote.base + "/hook",
			healthUrl: remote.base + "/health",
		});
		await probeDueTargets(pool, key);
		try {
			await poll(server.url, crane.token, local.base);
			await updateTarget(pool, owner, key, crane.id, { enabled: false });
			await receive(pool, endpoint.ingressKey, Buffer.from("skipped"));
			assert.equal((await process(pool, config)).state, "succeeded");
			assert.equal(remote.state.received.length, 1, "a disabled Crane target is not used even while connected");
		} finally {
			await server.close();
		}
	});
	await local.close();
	await remote.close();
});

test("RT11 a forwarded event is not handed to a Crane after its time to live, in single and broadcast mode", async () => {
	for (const mode of ["single", "broadcast"] as const) {
		await fixture(async ({ pool, db, config, groupId, endpoint }) => {
			const app = await application();
			const server = await core(pool);
			try {
				const target = await craneTarget(pool, groupId, "laptop", { deliveryTimeoutMs: 8000 });
				await db.query("UPDATE payloadbay.target_group SET mode=$1", [mode]);
				// Seen a moment ago, so the target counts as connected, but nothing takes the request.
				assert.equal((await poll(server.url, target.token, app.base)).state, "idle");
				await db.query("UPDATE payloadbay.endpoint SET delivery_ttl_seconds=2");
				await receive(pool, endpoint.ingressKey, Buffer.from("short-lived"));
				const running = process(pool, config);
				let queued = false;
				for (let i = 0; i < 100 && !queued; i++) {
					queued = Boolean((await db.query("SELECT 1 FROM payloadbay.runner_delivery")).rowCount);
					if (!queued) await new Promise((resolve) => setTimeout(resolve, 20));
				}

				assert.equal(queued, true, "the request waits for the Crane");
				await db.query("SELECT pg_sleep(GREATEST(0,extract(epoch FROM (received_at+interval '2050 milliseconds'-clock_timestamp())))) FROM payloadbay.event");
				assert.equal((await poll(server.url, target.token, app.base)).state, "idle", "a Crane that comes back late gets nothing");
				const execution = await running;
				assert.equal(execution.state, "failed_terminal");
				assert.equal(execution.final_result.reason, "expired");
				assert.equal(app.state.received.length, 0);
				assert.equal((await db.query("SELECT runner_hold_until FROM payloadbay.target")).rows[0].runner_hold_until, null, "the target is not blamed for the route's time to live");
			} finally {
				await server.close();
				await app.close();
			}
		});
	}
});

test("RT13 a replay of an old event reaches a Crane within a new time to live, in single and broadcast mode", async () => {
	for (const mode of ["single", "broadcast"] as const) {
		await fixture(async ({ pool, db, config, groupId, endpoint }) => {
			const app = await application();
			const server = await core(pool);
			try {
				const target = await craneTarget(pool, groupId);
				await db.query("UPDATE payloadbay.target_group SET mode=$1", [mode]);
				await db.query("UPDATE payloadbay.endpoint SET delivery_ttl_seconds=30");
				connectCrane(server.url, target.token, app.base);
				await new Promise((resolve) => setTimeout(resolve, 200));
				await receive(pool, endpoint.ingressKey, Buffer.from("old"));
				// Events are immutable by trigger; age this one in the disposable test database only.
				await db.query("ALTER TABLE payloadbay.event DISABLE TRIGGER USER");
				await db.query("UPDATE payloadbay.event SET received_at=clock_timestamp()-interval '1 hour'");
				await db.query("ALTER TABLE payloadbay.event ENABLE TRIGGER USER");
				assert.equal((await process(pool, config)).final_result.reason, "expired");
				const replay = await replayEvent(pool, owner, { eventId: (await db.query("SELECT id FROM payloadbay.event")).rows[0].id, key: "again" });
				assert.equal((await process(pool, config, replay.id)).state, "succeeded");
				assert.equal(app.state.received.length, 1);
			} finally {
				await server.close();
				await app.close();
			}
		});
	}
});

test("RT12 a Crane that took an event before its time to live ended may still answer afterwards", async () => {
	await fixture(async ({ pool, db, config, groupId, endpoint }) => {
		const server = createServer((_request, response) => {
			setTimeout(() => response.writeHead(200).end("ok"), 2500);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const coreServer = await core(pool);
		try {
			const target = await craneTarget(pool, groupId);
			const local = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
			assert.equal((await poll(coreServer.url, target.token, local)).state, "idle");
			await db.query("UPDATE payloadbay.endpoint SET delivery_ttl_seconds=2");
			await receive(pool, endpoint.ingressKey, Buffer.from("in flight"));
			connectCrane(coreServer.url, target.token, local);
			const execution = await process(pool, config);
			assert.equal(execution.state, "succeeded");
			assert.equal((await db.query("SELECT status_code FROM payloadbay.delivery_attempt")).rows[0].status_code, 200);
		} finally {
			await coreServer.close();
			await closeServer(server);
		}
	});
});
