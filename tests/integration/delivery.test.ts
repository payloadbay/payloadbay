import test from "node:test";
import assert from "node:assert/strict";
import { withFixtures } from "../../scripts/tests/fixtures.ts";
import { prepareDevelopmentDatabase as migrate } from "../../packages/domain/src/development.ts";
import { database } from "../../packages/domain/src/db.ts";
import { seedScope, seedEvent } from "../helpers/domain-fixtures.ts";
import { claimExecution, type Authority } from "../../packages/domain/src/execution-lease.ts";
import { managedSend, recoverDeliveries, runDelivery } from "../../packages/domain/src/delivery.ts";
import type { Pool, PoolClient } from "pg";

type DeliveryFixtureData = {
	pool: Pool;
	db: PoolClient;
	authority: Authority;
	httpUrl: string;
};

const encryptionKey = "fixture-delivery-encryption-key-0123456789";

/** Accept a send the way the broker does. */
const send = (pool: Pool, authority: Authority, target: string, input: Parameters<typeof managedSend>[3]) => managedSend(pool, authority, target, input, { encryptionKey });

/** Run a delivery now, as its job would once due. */
async function deliver(pool: Pool, deliveryId: string) {
	await pool.query("UPDATE payloadbay.managed_operation SET due_at=clock_timestamp() WHERE delivery_id=$1", [deliveryId]);

	return runDelivery(pool, deliveryId, { encryptionKey, timeoutMs: 2000 });
}

/** Accept a send and deliver it at once. */
async function sendNow(pool: Pool, authority: Authority, target: string, input: Parameters<typeof managedSend>[3]) {
	const accepted = await send(pool, authority, target, input);
	const run = await deliver(pool, accepted.deliveryId);
	assert.ok(run, "a due delivery must run");

	return { ...accepted, ...run };
}

async function deliveryFixture(run: (f: DeliveryFixtureData) => Promise<void>, options: { url?: string; concurrency?: number } = {}) {
	await withFixtures(async (f) => {
		await migrate(f.databaseUrl);
		const pool = database(f.databaseUrl);
		const db = await pool.connect();
		try {
			const scope = await seedScope(db);
			await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
			const snapshot = {
				unavailable: { id: "unavailable", name: "unavailable", httpConfig: { url: f.httpUrl + "/status/503" } },
				redirect: { id: "redirect", name: "redirect", httpConfig: { url: f.httpUrl + "/redirect" } },
				"fixture-target": {
					id: "fixture-target",
					name: "primary",
					httpConfig: { url: options.url ?? f.httpUrl + "/delivery", method: "POST" },
					secretRefs: [],
					concurrency: options.concurrency ?? 4,
					version: 1,
				},
			};
			scope.publication = (await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,destination_snapshot,dependency_digest,created_by) SELECT endpoint_id,ingress_revision_id,processing_revision_id,$1,'fixture','fixture-owner' FROM payloadbay.publication WHERE id=$2 RETURNING id", [JSON.stringify(snapshot), scope.publication])).rows[0].id;
			const event = await seedEvent(db, scope);
			const execution = (await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id) VALUES($1,$2,$3) RETURNING id", [event, scope.endpoint, scope.publication])).rows[0].id;
			await claimExecution(pool, execution, 1, "fixture-worker");
			await run({
				pool,
				db,
				httpUrl: f.httpUrl,
				authority: {
					executionId: execution,
					endpointId: scope.endpoint,
					generation: 1,
					owner: "fixture-worker",
				},
			});
		} finally {
			db.release();
			await pool.end();
		}
	});
}

test("U96 managed configured destination returns real HTTP success", async () => {
	await deliveryFixture(async ({ pool, db, authority, httpUrl }) => {
		const bytes = new Uint8Array([0, 255, 42]);
		const result = await sendNow(pool, authority, "primary", { operationId: "primary-send", body: bytes });
		assert.equal(result.state, "succeeded", "the delivery must reflect actual HTTP success");
		assert.equal(result.status, 200);
		const receipts = await (await fetch(httpUrl + "/receipts")).json();
		assert.equal(receipts.length, 1);
		assert.equal(receipts[0].body, Buffer.from(bytes).toString("base64"));
		const operation = (await db.query("SELECT * FROM payloadbay.managed_operation")).rows[0];
		assert.equal(operation.state, "succeeded");
		assert.equal(operation.successful_attempt_id, result.attemptId);
		assert.equal(operation.payload, null, "a settled delivery keeps no request");
		const attempt = (await db.query("SELECT * FROM payloadbay.delivery_attempt")).rows[0];
		assert.equal(attempt.status_code, 200);
		assert.ok(attempt.ended_at);
	});
});

async function withTargetEnv(values: Record<string, string>, run: () => Promise<void>) {
	const env = globalThis.process.env;
	const previous = Object.fromEntries(Object.keys(values).map((key) => [key, env[key]]));
	Object.assign(env, values);
	try {
		await run();
	} finally {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete env[key];
			else env[key] = value;
		}
	}
}

test("U96b an allowlisted loopback receiver is delivered to while other private targets stay blocked", async () => {
	await deliveryFixture(async ({ pool, db, authority, httpUrl }) => {
		const port = new URL(httpUrl).port;
		await withTargetEnv({ PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "false", PAYLOADBAY_ALLOWED_TARGET_HOSTS: `127.0.0.1:${Number(port) + 1}` }, async () => {
			const refused = await sendNow(pool, authority, "primary", { operationId: "unlisted-port", body: "x" });
			assert.equal(refused.state, "failed", "a refused address cannot succeed on retry");
			assert.equal((await db.query("SELECT final_reason FROM payloadbay.managed_operation WHERE delivery_id=$1", [refused.deliveryId])).rows[0].final_reason, "target_unavailable");
			assert.equal((await (await fetch(httpUrl + "/receipts")).json()).length, 0);
		});
		await withTargetEnv({ PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "false", PAYLOADBAY_ALLOWED_TARGET_HOSTS: `localhost, 127.0.0.1:${port}` }, async () => {
			const delivered = await sendNow(pool, authority, "primary", { operationId: "listed", body: "y" });
			assert.equal(delivered.state, "succeeded");
			assert.equal(delivered.status, 200);
			assert.equal((await (await fetch(httpUrl + "/receipts")).json()).length, 1);
			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt WHERE status_code=200")).rows[0].n, 1);
		});
	});
	await deliveryFixture(
		async ({ pool, authority }) => {
			await withTargetEnv({ PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "false", PAYLOADBAY_ALLOWED_TARGET_HOSTS: "127.0.0.1" }, async () => {
				const refused = await sendNow(pool, authority, "primary", { operationId: "other-private", body: "z" });
				assert.equal(refused.state, "failed");
			});
		},
		{ url: "http://10.255.255.1:81/delivery" },
	);
});

test("send accepts at once and queues the delivery without contacting the receiver", async () => {
	await deliveryFixture(async ({ pool, db, authority, httpUrl }) => {
		const accepted = await send(pool, authority, "primary", { operationId: "queued-send", body: "secret-bearing body" });
		assert.equal(accepted.accepted, true);
		assert.equal((await (await fetch(httpUrl + "/receipts")).json()).length, 0, "send must not wait for the receiver");
		const operation = (await db.query("SELECT state,delivery_id,payload FROM payloadbay.managed_operation")).rows[0];
		assert.equal(operation.state, "queued");
		assert.equal(operation.delivery_id, accepted.deliveryId);
		assert.ok(!operation.payload.toString("latin1").includes("secret-bearing"), "the stored request is encrypted");
		assert.equal((await db.query("SELECT count(*)::int AS n FROM graphile_worker.jobs WHERE task_identifier='deliver'")).rows[0].n, 1);
	});
});

test("U99 operation ID cannot change its request content", async () => {
	await deliveryFixture(async ({ pool, authority, httpUrl }) => {
		const first = await send(pool, authority, "primary", { operationId: "stable", body: "first" });
		await assert.rejects(send(pool, authority, "primary", { operationId: "stable", body: "changed" }), { code: "operation_input_changed" });
		await deliver(pool, first.deliveryId);
		assert.equal((await (await fetch(httpUrl + "/receipts")).json()).length, 1);
	});
});

test("U100 fresh recovery generation reuses the accepted delivery", async () => {
	await deliveryFixture(async ({ pool, db, authority, httpUrl }) => {
		const input = { operationId: "stable", body: "fixture" };
		const first = await sendNow(pool, authority, "primary", input);
		await db.query("UPDATE payloadbay.execution SET dispatch_generation=2,lease_owner='recovered-worker',attempt_number=2,lease_expiry=clock_timestamp()+interval '30 seconds' WHERE id=$1", [authority.executionId]);
		const second = await send(pool, { ...authority, generation: 2, owner: "recovered-worker" }, "primary", input);
		assert.equal(second.reused, true, "recovery must reuse the accepted delivery");
		assert.equal(second.deliveryId, first.deliveryId);
		assert.equal(await deliver(pool, second.deliveryId), null, "a delivered send is not sent again");
		assert.equal((await (await fetch(httpUrl + "/receipts")).json()).length, 1);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt")).rows[0].n, 1);
	});
});

test("U251 HTTP broker requires current signed execution authority", async () => {
	const { createBroker } = await import("../../apps/worker/src/broker.ts");
	const { mintBrokerToken } = await import("../../packages/domain/src/broker-auth.ts");
	const { packWire, unpackWire } = await import("../../packages/contracts/src/wire.ts");
	const { createRequire } = await import("node:module");
	const { once } = createRequire(import.meta.url)("node:events") as { once: (target: unknown, event: string) => Promise<unknown> };
	await deliveryFixture(async ({ pool, authority, httpUrl }) => {
		const config = { brokerSecret: "fixture-broker-key", httpTimeoutMs: 1000, encryptionKey };
		const server = createBroker(pool, config as Parameters<typeof createBroker>[1]);
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const url = "http://127.0.0.1:" + (server.address() as { port: number }).port + "/broker";
		try {
			const health = await fetch(new URL("/health", url));
			assert.equal(health.status, 200);
			assert.deepEqual(await health.json(), { ready: true });
			assert.equal((await fetch(new URL("/unknown", url))).status, 404);
			assert.equal((await fetch(url)).status, 404);
			assert.equal((await fetch(url, { method: "POST", body: "{}" })).status, 403);
			const body = new Uint8Array([0, 255, 42]);
			const token = mintBrokerToken(config.brokerSecret, authority, Date.now() + 10000);
			const response = await fetch(url, { method: "POST", headers: { authorization: "Bearer " + token }, body: JSON.stringify(packWire({ target: "primary", input: { operationId: "broker-send", body } })) });
			assert.equal(response.status, 200, "valid live broker capability must send");
			const accepted = unpackWire(await response.json()) as { accepted: boolean; deliveryId: string };
			assert.equal(accepted.accepted, true);
			await deliver(pool, accepted.deliveryId);
			const oversized = await fetch(url, { method: "POST", headers: { authorization: "Bearer " + token }, body: "x".repeat(1572865) });
			assert.equal(oversized.status, 413);
			const malformed = await fetch(url, { method: "POST", headers: { authorization: "Bearer " + token }, body: "not JSON" });
			assert.equal(malformed.status, 403);
			const forged = await fetch(url, { method: "POST", headers: { authorization: "Bearer " + token + "tampered" }, body: "{}" });
			assert.equal(forged.status, 403);
			const stale = mintBrokerToken(config.brokerSecret, { ...authority, generation: 2 }, Date.now() + 10000);
			const rejected = await fetch(url, { method: "POST", headers: { authorization: "Bearer " + stale }, body: JSON.stringify(packWire({ target: "primary", input: { operationId: "forbidden-send", body } })) });
			assert.equal(rejected.status, 403);
			assert.equal((await (await fetch(httpUrl + "/receipts")).json()).length, 1);
		} finally {
			server.closeAllConnections();
			await new Promise<void>((r) => server.close(() => r()));
		}
	});
});

test("U254 first destination is default and explicit switch is atomic", async () => {
	const { createDestination } = await import("../../packages/domain/src/destinations.ts");
	const { permissions } = await import("../../packages/contracts/src/permissions.ts");
	await deliveryFixture(async ({ pool, db, authority, httpUrl }) => {
		const project = (await db.query("SELECT project_id FROM payloadbay.endpoint WHERE id=$1", [authority.endpointId])).rows[0].project_id;
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'owner',$2)", [project, permissions]);
		const actor = { userId: "fixture-owner" };
		const first = await createDestination(pool, actor, { projectId: project, name: "App", url: httpUrl + "/delivery" });
		assert.equal(first.is_default, true, "first destination must become default");
		const second = await createDestination(pool, actor, { projectId: project, name: "Discord", url: "http://192.168.0.1/webhook" });
		assert.equal(second.is_default, false);
		const third = await createDestination(pool, actor, {
			projectId: project,
			name: "New app",
			url: "http://100.64.0.1/events",
			isDefault: true,
		});
		assert.equal(third.is_default, true);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.destination WHERE project_id=$1 AND is_default", [project])).rows[0].n, 1);
		assert.equal((await db.query("SELECT is_default FROM payloadbay.destination WHERE id=$1", [first.id])).rows[0].is_default, false);
	});
});

test("U255 pinned explicit default wins over legacy default name", async () => {
	await deliveryFixture(async ({ pool, db, authority, httpUrl }) => {
		const snapshot = {
			old: {
				id: "old",
				name: "default",
				isDefault: false,
				httpConfig: { url: httpUrl + "/old" },
			},
			selected: {
				id: "selected",
				name: "App",
				isDefault: true,
				httpConfig: { url: httpUrl + "/selected" },
			},
		};
		const publication = (await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,destination_snapshot,dependency_digest,created_by) SELECT endpoint_id,ingress_revision_id,processing_revision_id,$1,'fixture','fixture-owner' FROM payloadbay.publication WHERE id=(SELECT publication_id FROM payloadbay.execution WHERE id=$2) RETURNING id", [JSON.stringify(snapshot), authority.executionId])).rows[0].id;
		await db.query("UPDATE payloadbay.execution SET publication_id=$1 WHERE id=$2", [publication, authority.executionId]);
		const result = await sendNow(pool, authority, "default", { operationId: "default-send", body: "fixture" });
		assert.equal(result.state, "succeeded");
		const receipts = await (await fetch(httpUrl + "/receipts")).json();
		assert.equal(receipts[0].path, "/selected", "published default must determine routing");
	});
});

test("U256 stale destination editor cannot overwrite saved target", async () => {
	const { createDestination, updateDestination, getDestination } = await import("../../packages/domain/src/destinations.ts");
	const { permissions } = await import("../../packages/contracts/src/permissions.ts");
	await deliveryFixture(async ({ pool, db, authority, httpUrl }) => {
		const projectId = (await db.query("SELECT project_id FROM payloadbay.endpoint WHERE id=$1", [authority.endpointId])).rows[0].project_id;
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'owner',$2)", [projectId, permissions]);
		const actor = { userId: "fixture-owner" };
		const created = await createDestination(pool, actor, { projectId, name: "App", url: httpUrl + "/original" });
		const input = {
			projectId,
			id: created.id,
			name: "App",
			url: httpUrl + "/new",
			expectedVersion: created.version,
		};
		const result = await updateDestination(pool, actor, input);
		assert.equal(result.version, 2);
		await assert.rejects(updateDestination(pool, actor, { ...input, url: httpUrl + "/lost-update" }), { code: "version_conflict" });
		assert.equal((await getDestination(pool, actor, created.id)).http.url, httpUrl + "/new");
	});
});

test("U97 non-success HTTP response is a recorded attempt that is retried until the attempt limit", async () => {
	await deliveryFixture(async ({ pool, db, authority }) => {
		const result = await sendNow(pool, authority, "unavailable", { operationId: "outage", body: "fixture" });
		assert.equal(result.state, "retry_wait", "a 503 must be retried");
		assert.equal(result.status, 503);
		const waiting = (await db.query("SELECT state,due_at>clock_timestamp() AS later FROM payloadbay.managed_operation")).rows[0];
		assert.deepEqual(waiting, { state: "retry_wait", later: true });
		await db.query("UPDATE payloadbay.managed_operation SET max_attempts=2");
		assert.equal((await deliver(pool, result.deliveryId))?.state, "failed");
		const operation = (await db.query("SELECT state,final_reason,payload FROM payloadbay.managed_operation")).rows[0];
		assert.deepEqual(operation, { state: "failed", final_reason: "attempts_exhausted", payload: null });
		assert.deepEqual((await db.query("SELECT status_code FROM payloadbay.delivery_attempt ORDER BY started_at")).rows, [{ status_code: 503 }, { status_code: 503 }]);
	});
});

test("U103 managed destination redirect is recorded without following it", async () => {
	await deliveryFixture(async ({ pool, authority, httpUrl }) => {
		const result = await sendNow(pool, authority, "redirect", { operationId: "redirect", body: "fixture" });
		assert.equal(result.status, 302, "managed redirects must not be followed");
		assert.equal(result.state, "retry_wait");
		const receipts = await (await fetch(httpUrl + "/receipts")).json();
		assert.equal(receipts.length, 1);
		assert.equal(receipts[0].path, "/redirect");
	});
});

test("U101 retrying a failed delivery creates another retained attempt", async () => {
	await deliveryFixture(async ({ pool, db, authority }) => {
		const first = await sendNow(pool, authority, "unavailable", { operationId: "retryable", body: "fixture" });
		const before = (await db.query("SELECT row_to_json(a) AS row FROM payloadbay.delivery_attempt a WHERE id=$1", [first.attemptId])).rows[0].row;
		const second = await deliver(pool, first.deliveryId);
		assert.equal(second?.state, "retry_wait");
		assert.notEqual(second?.attemptId, first.attemptId, "a retry needs a new attempt");
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt")).rows[0].n, 2);
		assert.deepEqual((await db.query("SELECT row_to_json(a) AS row FROM payloadbay.delivery_attempt a WHERE id=$1", [first.attemptId])).rows[0].row, before);
	});
});

test("A10 a completed script waits for its deliveries, and a failed one leaves the event partially delivered", async () => {
	const { compile } = await import("../../apps/executor/src/compiler.ts");
	const { execute } = await import("../../apps/executor/src/supervisor.ts");
	const { finishExecution } = await import("../../packages/domain/src/execution-lease.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const script = await compile({ stage: "processing", body: `const app=await ctx.destinations.send("primary",{operationId:"app",body:ctx.event.body});await ctx.destinations.send("unavailable",{operationId:"optional-discord",body:"purchase notification"});return app.accepted?ctx.complete():ctx.fail({reason:"not accepted"});` });
		const result = await execute({
			stage: "processing",
			bundle: script.bundle,
			input: { event: { body: new Uint8Array([42]) } },
			broker: (target, input) => send(pool, authority, target as string, input as Parameters<typeof managedSend>[3]),
		});
		assert.deepEqual(result.decision, { kind: "complete" });
		await finishExecution(pool, authority, result.decision as { kind: "complete" });
		assert.equal((await db.query("SELECT state FROM payloadbay.execution")).rows[0].state, "delivering", "the script ends before the receivers answer");
		await db.query("UPDATE payloadbay.managed_operation SET max_attempts=1 WHERE operation_id='optional-discord'");
		for (const row of (await db.query("SELECT delivery_id FROM payloadbay.managed_operation ORDER BY operation_id")).rows) await deliver(pool, row.delivery_id);
		const operations = (await db.query("SELECT operation_id,state FROM payloadbay.managed_operation ORDER BY operation_id")).rows;
		assert.deepEqual(operations, [
			{ operation_id: "app", state: "succeeded" },
			{ operation_id: "optional-discord", state: "failed" },
		]);
		const execution = (await db.query("SELECT state,final_result FROM payloadbay.execution")).rows[0];
		assert.deepEqual(execution, { state: "failed_terminal", final_result: { kind: "fail", reason: "partial_delivery" } });
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt")).rows[0].n, 2);
	});
});

test("an execution whose deliveries all succeed completes when the last one settles", async () => {
	const { finishExecution } = await import("../../packages/domain/src/execution-lease.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const first = await send(pool, authority, "primary", { operationId: "one", body: "a" });
		const second = await send(pool, authority, "primary", { operationId: "two", body: "b" });
		await deliver(pool, first.deliveryId);
		await finishExecution(pool, authority, { kind: "complete" });
		assert.equal((await db.query("SELECT state FROM payloadbay.execution")).rows[0].state, "delivering");
		await deliver(pool, second.deliveryId);
		assert.equal((await db.query("SELECT state FROM payloadbay.execution")).rows[0].state, "succeeded");
		assert.equal((await db.query("SELECT quantity::text FROM payloadbay.usage_counter WHERE metric='execution.succeeded'")).rows[0].quantity, "1");
	});
});

/** Age the fixture's event; events are immutable by trigger, so only the disposable test database may do this. */
async function ageEvent(db: PoolClient, seconds: number) {
	await db.query("ALTER TABLE payloadbay.event DISABLE TRIGGER USER");
	await db.query("UPDATE payloadbay.event SET received_at=clock_timestamp()-$1::int*interval '1 second'", [seconds]);
	await db.query("ALTER TABLE payloadbay.event ENABLE TRIGGER USER");
}

test("a delivery past its route's time to live is never sent, also not on retry, and the execution fails as expired", async () => {
	const { finishExecution } = await import("../../packages/domain/src/execution-lease.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		await db.query("UPDATE payloadbay.endpoint SET delivery_ttl_seconds=60");
		const fresh = await sendNow(pool, authority, "unavailable", { operationId: "fresh", body: "a" });
		assert.equal(fresh.state, "retry_wait", "a young event is sent and retried as usual");
		const late = await send(pool, authority, "primary", { operationId: "late", body: "b" });
		await finishExecution(pool, authority, { kind: "complete" });
		await ageEvent(db, 61);
		assert.equal(await deliver(pool, fresh.deliveryId), null, "the retry is not sent");
		assert.equal(await deliver(pool, late.deliveryId), null, "the queued delivery is not sent");
		assert.deepEqual((await db.query("SELECT operation_id,state,final_reason,payload FROM payloadbay.managed_operation ORDER BY operation_id")).rows, [
			{
				operation_id: "fresh",
				state: "expired",
				final_reason: "expired",
				payload: null,
			},
			{
				operation_id: "late",
				state: "expired",
				final_reason: "expired",
				payload: null,
			},
		]);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt")).rows[0].n, 1, "only the attempt made before expiry exists");
		assert.deepEqual((await db.query("SELECT state,final_result FROM payloadbay.execution")).rows[0], { state: "failed_terminal", final_result: { kind: "fail", reason: "expired" } });
	});
});

test("deliveries with the same ordering key go out one after another in send order, other keys stay parallel", async () => {
	await deliveryFixture(async ({ pool, db, authority, httpUrl }) => {
		const first = await send(pool, authority, "primary", { operationId: "k1", body: "k1", orderingKey: "customer-1" });
		const second = await send(pool, authority, "primary", { operationId: "k2", body: "k2", orderingKey: "customer-1" });
		const other = await send(pool, authority, "primary", { operationId: "o1", body: "o1", orderingKey: "customer-2" });
		const unkeyed = await send(pool, authority, "primary", { operationId: "u1", body: "u1" });
		assert.equal(await deliver(pool, second.deliveryId), null, "the second waits for the first");
		assert.equal((await deliver(pool, other.deliveryId))?.state, "succeeded", "another key is not held back");
		assert.equal((await deliver(pool, unkeyed.deliveryId))?.state, "succeeded", "a send without a key is not held back");
		assert.equal((await deliver(pool, first.deliveryId))?.state, "succeeded");
		assert.equal((await deliver(pool, second.deliveryId))?.state, "succeeded", "the second goes once the first was answered");
		const bodies = ((await (await fetch(httpUrl + "/receipts")).json()) as { body: string }[]).map((receipt) => Buffer.from(receipt.body, "base64").toString());
		assert.ok(bodies.indexOf("k1") < bodies.indexOf("k2"));

		// One in flight holds back even a delivery sent before it, so same-key sends never overlap.
		const third = await send(pool, authority, "primary", { operationId: "k3", body: "k3", orderingKey: "customer-1" });
		const fourth = await send(pool, authority, "primary", { operationId: "k4", body: "k4", orderingKey: "customer-1" });
		await db.query("UPDATE payloadbay.managed_operation SET state='sending',lease_owner='elsewhere',lease_expiry=clock_timestamp()+interval '1 minute' WHERE delivery_id=$1", [fourth.deliveryId]);
		assert.equal(await deliver(pool, third.deliveryId), null);
		await db.query("UPDATE payloadbay.managed_operation SET state='queued',lease_owner=NULL,lease_expiry=NULL WHERE delivery_id=$1", [fourth.deliveryId]);
		assert.equal((await deliver(pool, third.deliveryId))?.state, "succeeded");
	});
});

test("a same-key delivery that fails for good lets the next one go, and a changed key is a changed operation", async () => {
	await deliveryFixture(async ({ pool, db, authority }) => {
		const failing = await send(pool, authority, "unavailable", { operationId: "f1", body: "f1", orderingKey: "order-7" });
		const next = await send(pool, authority, "primary", { operationId: "f2", body: "f2", orderingKey: "order-7" });
		await db.query("UPDATE payloadbay.managed_operation SET max_attempts=1 WHERE delivery_id=$1", [failing.deliveryId]);
		assert.equal(await deliver(pool, next.deliveryId), null);
		assert.equal((await deliver(pool, failing.deliveryId))?.state, "failed");
		const woken = (await db.query("SELECT claim_deadline_at<=clock_timestamp()+interval '31 seconds' AS soon FROM payloadbay.managed_operation WHERE delivery_id=$1", [next.deliveryId])).rows[0];
		assert.equal(woken.soon, true, "settling the first queues the next one at once");
		assert.equal((await deliver(pool, next.deliveryId))?.state, "succeeded");
		await assert.rejects(send(pool, authority, "primary", { operationId: "f2", body: "f2", orderingKey: "order-8" }), { code: "operation_input_changed" });
		await assert.rejects(send(pool, authority, "primary", { operationId: "f3", body: "f3", orderingKey: "" }), { code: "invalid_ordering_key" });
	});
});

test("U117 inspection distinguishes delivery attempt failure from handler completion", async () => {
	const { eventDetails } = await import("../../packages/domain/src/events.ts");
	const { finishExecution } = await import("../../packages/domain/src/execution-lease.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const scope = (await db.query("SELECT e.event_id,ep.project_id FROM payloadbay.execution e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id WHERE e.id=$1", [authority.executionId])).rows[0];
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'custom',ARRAY['metadata.read'])", [scope.project_id]);
		await sendNow(pool, authority, "unavailable", { operationId: "optional", body: "private event" });
		await finishExecution(pool, authority, { kind: "complete" });
		const detail = await eventDetails(pool, { userId: "fixture-owner" }, scope.event_id);
		assert.equal(detail.executions.length, 1, "inspection must include handler history");
		assert.equal(detail.executions[0].state, "delivering", "a retried delivery keeps the execution open");
		assert.equal(detail.processingAttempts.length, 1);
		assert.equal(detail.processingAttempts[0].state, "succeeded");
		assert.equal(detail.processingAttempts[0].result, null, "processing results require payload permission");
		await db.query("UPDATE payloadbay.grant_record SET permissions=ARRAY['metadata.read','payload.read'] WHERE user_id='fixture-owner' AND scope_type='project' AND scope_id=$1", [scope.project_id]);
		assert.deepEqual((await eventDetails(pool, { userId: "fixture-owner" }, scope.event_id)).processingAttempts[0].result, { kind: "complete" });
		assert.equal(detail.attempts.length, 1);
		assert.equal(detail.attempts[0].status_code, 503);
		assert.equal(detail.attempts[0].response_body, undefined);
		assert.equal(Reflect.get(detail, "original_body"), undefined);
	});
});

test("U143 failed event replay creates separate durable execution history", async () => {
	const { replayEvent } = await import("../../packages/domain/src/replay.ts");
	const { finishExecution } = await import("../../packages/domain/src/execution-lease.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		await finishExecution(pool, authority, { kind: "fail", reason: "application unavailable" });
		const previous = (await db.query("SELECT row_to_json(x) AS row FROM payloadbay.execution x WHERE id=$1", [authority.executionId])).rows[0].row;
		const event = (await db.query("SELECT e.id,e.publication_id,ep.project_id FROM payloadbay.event e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id")).rows[0];
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'custom',ARRAY['events.replay'])", [event.project_id]);
		const result = await replayEvent(pool, { userId: "fixture-owner" }, { eventId: event.id, key: "manual-replay" });
		assert.ok(result.id, "replay must create new execution identity");
		assert.notEqual(result.id, authority.executionId);
		const next = (await db.query("SELECT * FROM payloadbay.execution WHERE id=$1", [result.id])).rows[0];
		assert.equal(next.state, "queued");
		assert.equal(next.event_id, event.id);
		assert.equal(next.publication_id, event.publication_id);
		assert.equal(next.replay_of_id, authority.executionId);
		assert.deepEqual((await db.query("SELECT row_to_json(x) AS row FROM payloadbay.execution x WHERE id=$1", [authority.executionId])).rows[0].row, previous);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.event")).rows[0].n, 1);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM graphile_worker.jobs")).rows[0].n, 1);
	});
});

test("U145 replay idempotency rejects changed policy under the same key", async () => {
	const { replayEvent } = await import("../../packages/domain/src/replay.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const event = (await db.query("SELECT e.event_id,ep.project_id FROM payloadbay.execution e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id WHERE e.id=$1", [authority.executionId])).rows[0];
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'custom',ARRAY['events.replay'])", [event.project_id]);
		const actor = { userId: "fixture-owner" };
		const input = { eventId: event.event_id, key: "retry-request" };
		const first = await replayEvent(pool, actor, input);
		const again = await replayEvent(pool, actor, input);
		assert.equal(again.id, first.id);
		assert.equal(again.reused, true);
		await assert.rejects(replayEvent(pool, actor, { ...input, publicationPolicy: "current" }), { code: "replay_input_changed" });
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.execution")).rows[0].n, 2);
	});
});

test("U146 replay keeps original publication after active version changes", async () => {
	const { replayEvent } = await import("../../packages/domain/src/replay.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const event = (await db.query("SELECT e.event_id,e.publication_id,ep.project_id FROM payloadbay.execution e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id WHERE e.id=$1", [authority.executionId])).rows[0];
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'custom',ARRAY['events.replay'])", [event.project_id]);
		const current = (await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,dependency_digest,created_by) SELECT endpoint_id,ingress_revision_id,processing_revision_id,'new-fixture','fixture-owner' FROM payloadbay.publication WHERE id=$1 RETURNING id", [event.publication_id])).rows[0].id;
		await db.query("UPDATE payloadbay.endpoint SET active_publication_id=$1 WHERE id=$2", [current, authority.endpointId]);
		const replay = await replayEvent(pool, { userId: "fixture-owner" }, { eventId: event.event_id, key: "original-policy" });
		assert.equal((await db.query("SELECT publication_id FROM payloadbay.execution WHERE id=$1", [replay.id])).rows[0].publication_id, event.publication_id, "default replay must retain original publication");
	});
});

test("bulk replay freezes selected events, supports a chosen version and rolls back invalid batches", async () => {
	const { replayEvents } = await import("../../packages/domain/src/replay.ts");
	const { selectReplayEvents } = await import("../../packages/domain/src/events.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const event = (await db.query("SELECT e.event_id,e.publication_id,ep.project_id FROM payloadbay.execution e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id WHERE e.id=$1", [authority.executionId])).rows[0];
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'custom',ARRAY['events.replay','metadata.read'])", [event.project_id]);
		const second = (await db.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,accepted_body,headers,content_type) VALUES($1,$2,''::bytea,''::bytea,'{}','text/plain') RETURNING id", [authority.endpointId, event.publication_id])).rows[0].id;
		const input = {
			eventIds: [event.event_id, second],
			key: "bulk-fixture",
			publicationPolicy: "selected" as const,
			publicationId: event.publication_id,
		};
		const selected = await selectReplayEvents(pool, { userId: "fixture-owner" }, { projectId: event.project_id, publicationId: event.publication_id });
		assert.deepEqual([...selected.ids].sort(), [...input.eventIds].sort());
		assert.equal((await selectReplayEvents(pool, { userId: "fixture-owner" }, { projectId: event.project_id, publicationId: crypto.randomUUID() })).count, 0);
		const first = await replayEvents(pool, { userId: "fixture-owner" }, input);
		assert.equal(first.count, 2);
		const again = await replayEvents(pool, { userId: "fixture-owner" }, input);
		assert.deepEqual(
			again.executions.map((item) => item.id),
			first.executions.map((item) => item.id),
		);
		assert.ok(again.executions.every((item) => item.reused));
		const before = (await db.query("SELECT count(*)::int AS n FROM payloadbay.execution")).rows[0].n;
		const usageBefore = (await db.query("SELECT metric,quantity::text FROM payloadbay.usage_counter ORDER BY metric")).rows;
		await assert.rejects(replayEvents(pool, { userId: "fixture-owner" }, { ...input, key: "bad-batch", eventIds: [second, crypto.randomUUID()] }), { code: "not_found" });
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.execution")).rows[0].n, before);
		await assert.rejects(replayEvents(pool, { userId: "fixture-owner" }, { ...input, key: "bad-version", publicationId: crypto.randomUUID() }), { code: "publication_unavailable" });
		assert.deepEqual((await db.query("SELECT metric,quantity::text FROM payloadbay.usage_counter ORDER BY metric")).rows, usageBefore);
	});
});

test("FT08e a reused managed send does not count another HTTP attempt", async () => {
	await deliveryFixture(async ({ pool, db, authority, httpUrl }) => {
		await sendNow(pool, authority, "primary", { operationId: "metered-send", body: "fixture-body" });
		const cached = await send(pool, authority, "primary", { operationId: "metered-send", body: "fixture-body" });
		assert.equal(cached.reused, true);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt")).rows[0].n, 1);
		assert.equal((await (await fetch(httpUrl + "/receipts")).json()).length, 1);
		const total = (await db.query("SELECT quantity::text FROM payloadbay.usage_counter WHERE metric='delivery.attempt.started'")).rows[0];
		assert.equal(total?.quantity, "1");
	});
});

test("FT10d managed destinations reserve capacity before HTTP and release it on completion", async () => {
	const { createServer } = await import("node:http");
	let release!: () => void;
	let started!: () => void;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const received = new Promise<void>((resolve) => {
		started = resolve;
	});
	let requests = 0;
	const server = createServer(async (_request, response) => {
		requests++;
		if (requests === 1) {
			started();
			await held;
		}

		response.end("synthetic receiver");
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
	try {
		await deliveryFixture(
			async ({ pool, db, authority }) => {
				const execution = (await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id) SELECT event_id,endpoint_id,publication_id FROM payloadbay.execution WHERE id=$1 RETURNING id", [authority.executionId])).rows[0].id;
				await claimExecution(pool, execution, 1, "second-worker");
				const secondAuthority = { ...authority, executionId: execution, owner: "second-worker" };
				const firstSend = await send(pool, authority, "primary", { operationId: "first", body: "synthetic" });
				const secondSend = await send(pool, secondAuthority, "primary", { operationId: "second", body: "synthetic" });
				const first = deliver(pool, firstSend.deliveryId);
				try {
					await received;
					assert.equal(await deliver(pool, secondSend.deliveryId), null, "a full destination leaves the delivery queued");
					assert.equal(requests, 1);
					const waiting = (await db.query("SELECT state,due_at>clock_timestamp() AS later FROM payloadbay.managed_operation WHERE delivery_id=$1", [secondSend.deliveryId])).rows[0];
					assert.deepEqual(waiting, { state: "queued", later: true });
					assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt")).rows[0].n, 1);
				} finally {
					release();
					await first;
				}

				assert.equal((await deliver(pool, secondSend.deliveryId))?.state, "succeeded");
				assert.equal(requests, 2);
				assert.equal((await db.query("SELECT quantity::text FROM payloadbay.usage_counter WHERE metric='delivery.attempt.started'")).rows[0].quantity, "2");
			},
			{ url, concurrency: 1 },
		);
	} finally {
		release();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("FT10e an expired delivery lease releases destination capacity and is retried by recovery", async () => {
	await deliveryFixture(
		async ({ pool, db, authority, httpUrl }) => {
			const accepted = await send(pool, authority, "primary", { operationId: "crash-window", body: "synthetic" });
			const stored = (await db.query("SELECT payload FROM payloadbay.managed_operation WHERE delivery_id=$1", [accepted.deliveryId])).rows[0].payload;
			const crashed = { ...accepted, ...(await deliver(pool, accepted.deliveryId))! };
			// Recreate a process death after HTTP but before its result transaction committed.
			await db.query("UPDATE payloadbay.delivery_attempt SET ended_at=NULL,status_code=NULL,response_digest=NULL,response_body=NULL,duration_ms=NULL WHERE id=$1", [crashed.attemptId]);
			await db.query("UPDATE payloadbay.managed_operation SET state='sending',result=NULL,successful_attempt_id=NULL,lease_owner='dead-worker',lease_expiry=clock_timestamp()+interval '1 minute',payload=$2 WHERE delivery_id=$1", [crashed.deliveryId, stored]);
			const next = await send(pool, authority, "primary", { operationId: "second", body: "synthetic" });
			assert.equal(await deliver(pool, next.deliveryId), null, "a live lease holds the only slot");
			await db.query("UPDATE payloadbay.managed_operation SET lease_expiry=clock_timestamp()-interval '1 second' WHERE delivery_id=$1", [crashed.deliveryId]);
			assert.equal((await deliver(pool, next.deliveryId))?.state, "succeeded", "an expired lease frees its slot");
			assert.equal(await recoverDeliveries(pool), 1);
			const recovered = (await db.query("SELECT state,attempts FROM payloadbay.managed_operation WHERE delivery_id=$1", [crashed.deliveryId])).rows[0];
			assert.deepEqual(recovered, { state: "retry_wait", attempts: 1 });
			assert.equal((await db.query("SELECT network_error FROM payloadbay.delivery_attempt WHERE id=$1", [crashed.attemptId])).rows[0].network_error, "delivery_interrupted");
			assert.equal((await deliver(pool, crashed.deliveryId))?.state, "succeeded");
			assert.equal((await (await fetch(httpUrl + "/receipts")).json()).length, 3, "uncertain HTTP can be repeated under at-least-once delivery");
			assert.equal((await db.query("SELECT quantity::text FROM payloadbay.usage_counter WHERE metric='delivery.attempt.started'")).rows[0].quantity, "3");
		},
		{ concurrency: 1 },
	);
});

test("UX66 unused routes and targets delete without erasing history or crossing permissions", async () => {
	const { createDestination, deleteDestination } = await import("../../packages/domain/src/destinations.ts");
	const { createEndpoint, deleteEndpoint } = await import("../../packages/domain/src/endpoints.ts");
	const { permissions } = await import("../../packages/contracts/src/permissions.ts");
	await deliveryFixture(async ({ pool, db, authority, httpUrl }) => {
		const projectId = (await db.query("SELECT project_id FROM payloadbay.endpoint WHERE id=$1", [authority.endpointId])).rows[0].project_id;
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'owner',$2)", [projectId, permissions]);
		const actor = { userId: "fixture-owner" };
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) SELECT a.installation_id,'uninvited' FROM payloadbay.admission a WHERE a.user_id='fixture-owner' LIMIT 1");
		const target = await createDestination(pool, actor, { projectId, name: "Unused", url: httpUrl });
		await assert.rejects(deleteDestination(pool, { userId: "uninvited" }, target.id, target.version), { code: "forbidden" });
		await assert.rejects(deleteDestination(pool, actor, target.id, target.version + 1), { code: "version_conflict" });
		await deleteDestination(pool, actor, target.id, target.version);
		assert.equal((await db.query("SELECT 1 FROM payloadbay.destination WHERE id=$1", [target.id])).rowCount, 0);
		const route = await createEndpoint(pool, actor, { projectId, name: "Unused", slug: "unused-delete" });
		await assert.rejects(deleteEndpoint(pool, { userId: "uninvited" }, route.id, route.config_version), { code: "forbidden" });
		await assert.rejects(deleteEndpoint(pool, actor, route.id, route.config_version + 1), { code: "version_conflict" });
		await deleteEndpoint(pool, actor, route.id, route.config_version);
		assert.equal((await db.query("SELECT 1 FROM payloadbay.draft WHERE endpoint_id=$1", [route.id])).rowCount, 0);
		const { listAudit } = await import("../../packages/domain/src/audit.ts");
		const history = await listAudit(pool, actor, { type: "project", id: projectId }, {});
		assert.equal(history.items.find((entry) => entry.operation === "endpoint.deleted" && entry.resourceId === route.id)?.resourceName, "Unused");
		assert.equal(history.items.find((entry) => entry.operation === "destination.deleted" && entry.resourceId === target.id)?.resourceName, "Unused");

		const current = (await db.query("SELECT config_version FROM payloadbay.endpoint WHERE id=$1", [authority.endpointId])).rows[0];
		await assert.rejects(deleteEndpoint(pool, actor, authority.endpointId, current.config_version), { code: "resource_in_use" });
		assert.equal((await db.query("SELECT 1 FROM payloadbay.execution WHERE id=$1", [authority.executionId])).rowCount, 1);
		const pinned = await createDestination(pool, actor, { projectId, name: "Pinned", url: httpUrl });
		await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,destination_snapshot,dependency_digest,created_by) SELECT endpoint_id,ingress_revision_id,processing_revision_id,$1,'deletion-history','fixture-owner' FROM payloadbay.publication WHERE endpoint_id=$2 LIMIT 1", [JSON.stringify({ [pinned.id]: { id: pinned.id } }), authority.endpointId]);
		await assert.rejects(deleteDestination(pool, actor, pinned.id, pinned.version), { code: "resource_in_use" });
		assert.equal((await db.query("SELECT 1 FROM payloadbay.destination WHERE id=$1", [pinned.id])).rowCount, 1);
	});
});

test("processing retries keep distinct inspection records and fenced completions", async () => {
	const { finishExecution } = await import("../../packages/domain/src/execution-lease.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const retried = await finishExecution(pool, authority, { kind: "retry", reason: "Receiver unavailable", delayMs: 0 });
		const next = await claimExecution(pool, authority.executionId, retried.dispatch_generation, "retry-worker");
		assert.equal(next.attempt_number, 2);
		await assert.rejects(finishExecution(pool, authority, { kind: "complete" }), { code: "stale_execution" });
		await finishExecution(pool, { ...authority, generation: next.dispatch_generation, owner: "retry-worker" }, { kind: "complete" });
		const history = (await db.query("SELECT attempt_number,state,result,ended_at IS NOT NULL AS ended FROM payloadbay.processing_attempt WHERE execution_id=$1 ORDER BY attempt_number", [authority.executionId])).rows;
		assert.deepEqual(history, [
			{
				attempt_number: 1,
				state: "retry_wait",
				result: { kind: "retry", reason: "Receiver unavailable", delayMs: 0 },
				ended: true,
			},
			{
				attempt_number: 2,
				state: "succeeded",
				result: { kind: "complete" },
				ended: true,
			},
		]);
	});
});

test("configured destinations support tracked bodyless methods and reject arbitrary targets", async () => {
	await deliveryFixture(async ({ pool, db, authority }) => {
		for (const method of ["GET", "HEAD", "OPTIONS"] as const) {
			const result = await sendNow(pool, authority, "primary", { operationId: method, body: "", method });
			assert.equal(result.state, "succeeded");
		}

		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.delivery_attempt")).rows[0].n, 3);
		await assert.rejects(send(pool, authority, "primary", { operationId: "bad-get", body: "not empty", method: "GET" }), { code: "invalid_body" });
		await assert.rejects(send(pool, authority, "https://unconfigured.example", { operationId: "not-configured", body: "" }), { code: "destination_unavailable" });
		await assert.rejects(send(pool, authority, { url: "https://unconfigured.example" } as never, { operationId: "raw-url", body: "" }), { code: "invalid_target" });
	});
});

test("secret-backed destination edits preserve bindings and duplicate defaults roll back", async () => {
	const { createDestination, updateDestination, getDestination } = await import("../../packages/domain/src/destinations.ts");
	const { createSecret } = await import("../../packages/domain/src/secrets.ts");
	const { permissions } = await import("../../packages/contracts/src/permissions.ts");
	await deliveryFixture(async ({ pool, db, authority, httpUrl }) => {
		const projectId = (await db.query("SELECT project_id FROM payloadbay.endpoint WHERE id=$1", [authority.endpointId])).rows[0].project_id;
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'owner',$2)", [projectId, permissions]);
		const actor = { userId: "fixture-owner" };
		const value = "synthetic-secret-must-not-appear-in-destination-config";
		const secret = await createSecret(pool, actor, { scope: { type: "project", id: projectId }, name: "RECEIVER_KEY", value }, "fixture-encryption-key-32-characters");
		const input = {
			projectId,
			name: "Secret-backed receiver",
			url: httpUrl + "/original",
			secretRefs: [{ header: "x-receiver-key", secretVersionId: secret.id }],
		};
		const created = await createDestination(pool, actor, input);
		const updated = await updateDestination(pool, actor, {
			...input,
			id: created.id,
			expectedVersion: created.version,
			url: httpUrl + "/updated",
		});
		await assert.rejects(createDestination(pool, actor, { ...input, isDefault: true }), { code: "name_conflict", status: 409 });
		const saved = await getDestination(pool, actor, created.id);
		assert.equal(saved.version, updated.version, "The failed duplicate must not change the existing destination version");
		assert.equal(saved.isDefault, true, "Default switching must roll back with the failed insert");
		assert.equal(saved.http.url, httpUrl + "/updated");
		assert.deepEqual(saved.secretRefs, input.secretRefs);
		assert.equal(JSON.stringify(saved).includes(value), false, "Configuration exposes immutable references, never stored secret values");
		assert.equal((await db.query("SELECT count(*)::int AS count FROM payloadbay.destination WHERE project_id=$1", [projectId])).rows[0].count, 1);
	});
});
