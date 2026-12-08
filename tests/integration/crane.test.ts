import test from "node:test";
import assert from "node:assert/strict";
import { withFixtures } from "../../scripts/tests/fixtures.ts";
import { prepareDevelopmentDatabase } from "../../packages/domain/src/development.ts";
import { database } from "../../packages/domain/src/db.ts";
import { seedScope, seedEvent } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { createDestination } from "../../packages/domain/src/destinations.ts";
import { claimExecution, recoverExpired } from "../../packages/domain/src/execution-lease.ts";
import { createCraneCredential, revokeCraneCredential, claimCraneDelivery, completeCraneDelivery } from "../../packages/domain/src/crane.ts";
import type { Authority } from "../../packages/domain/src/execution-lease.ts";
import { managedSend, recoverDeliveries, runDelivery } from "../../packages/domain/src/delivery.ts";
import { craneCompletion } from "../../packages/contracts/src/crane.ts";
import { openCraneStream } from "../../packages/domain/src/crane-stream.ts";
import { subscribe } from "../../packages/domain/src/notifications-hub.ts";

const encryptionKey = "synthetic-crane-fixture-encryption-key";

async function fixture(
	run: (f: {
		pool: ReturnType<typeof database>;
		scope: Awaited<ReturnType<typeof seedScope>>;
		destinationId: string;
		token: string;
		authority: {
			executionId: string;
			endpointId: string;
			generation: number;
			owner: string;
		};
		httpUrl: string;
	}) => Promise<void>,
) {
	await withFixtures(async (f) => {
		await prepareDevelopmentDatabase(f.databaseUrl);
		const pool = database(f.databaseUrl);
		const db = await pool.connect();
		try {
			const scope = await seedScope(db);
			await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
			await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
			const destination = await createDestination(pool, { userId: "fixture-owner" }, { projectId: scope.project, name: "Private receiver", url: "http://crane.invalid" });
			const credential = await createCraneCredential(pool, { userId: "fixture-owner" }, destination.id);
			const http = (await db.query("SELECT http_config FROM payloadbay.destination WHERE id=$1", [destination.id])).rows[0].http_config;
			scope.publication = (
				await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,destination_snapshot,dependency_digest,created_by) SELECT endpoint_id,ingress_revision_id,processing_revision_id,$1,'crane-fixture','fixture-owner' FROM payloadbay.publication WHERE id=$2 RETURNING id", [
					JSON.stringify({
						private: {
							id: destination.id,
							name: "Private receiver",
							isDefault: true,
							httpConfig: http,
						},
					}),
					scope.publication,
				])
			).rows[0].id;
			const event = await seedEvent(db, scope);
			const executionId = (await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id) VALUES($1,$2,$3) RETURNING id", [event, scope.endpoint, scope.publication])).rows[0].id;
			await claimExecution(pool, executionId, 1, "crane-fixture-worker");
			await run({
				pool,
				scope,
				destinationId: destination.id,
				token: credential.token,
				authority: {
					executionId,
					endpointId: scope.endpoint,
					generation: 1,
					owner: "crane-fixture-worker",
				},
				httpUrl: f.httpUrl,
			});
		} finally {
			db.release();
			await pool.end();
		}
	});
}

/** Accept a send and start its delivery, as the broker and the delivery job would. */
async function start(pool: ReturnType<typeof database>, authority: Authority, input: Parameters<typeof managedSend>[3], timeoutMs: number) {
	const accepted = await managedSend(pool, authority, "default", input, { encryptionKey });

	return runDelivery(pool, accepted.deliveryId, { encryptionKey, timeoutMs });
}

async function pending(pool: ReturnType<typeof database>, token: string) {
	for (let i = 0; i < 100; i++) {
		const value = await claimCraneDelivery(pool, token, encryptionKey);
		if (value) return value;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}

	throw Error("Crane fixture did not receive a delivery");
}

test("Crane sends exact bytes to a private receiver through an encrypted durable claim and records its response", async () => {
	await fixture(async ({ pool, authority, token, httpUrl }) => {
		assert.equal(await claimCraneDelivery(pool, token, encryptionKey), null);
		const source = Buffer.from([0, 255, 42, 10]);
		const sending = start(pool, authority, { operationId: "private-send", body: source, headers: { "x-synthetic-secret": "must-not-be-plaintext" } }, 5000);
		const envelope = await pending(pool, token);
		const stored = (await pool.query("SELECT payload FROM payloadbay.runner_delivery WHERE id=$1", [envelope.id])).rows[0].payload as Buffer;
		assert.equal(stored.includes(Buffer.from("must-not-be-plaintext")), false);
		assert.equal(await claimCraneDelivery(pool, token, encryptionKey), null, "one attempt cannot be claimed twice");
		const response = await fetch(httpUrl + "/delivery", { method: String(envelope.method), headers: envelope.headers as Record<string, string>, body: Buffer.from(String(envelope.bodyBase64), "base64") });
		await completeCraneDelivery(pool, token, String(envelope.id), envelope.leaseToken, { status: response.status, bodyBase64: Buffer.from(await response.arrayBuffer()).toString("base64"), contentType: response.headers.get("content-type") ?? "" });
		const result = await sending;
		assert.equal(result?.state, "succeeded");
		assert.equal(result?.status, 200);
		assert.deepEqual((await (await fetch(httpUrl + "/receipts")).json())[0].body, source.toString("base64"));
		assert.equal((await pool.query("SELECT payload FROM payloadbay.runner_delivery WHERE id=$1", [envelope.id])).rows[0].payload, null);
		assert.equal((await pool.query("SELECT status_code FROM payloadbay.delivery_attempt WHERE id=$1", [envelope.id])).rows[0].status_code, 200);
		assert.equal((await managedSend(pool, authority, "default", { operationId: "private-send", body: source, headers: { "x-synthetic-secret": "must-not-be-plaintext" } }, { encryptionKey })).reused, true);
	});
});

for (const method of ["GET", "HEAD"] as const) {
	test(`Crane ${method} preserves bodyless requests and rejects non-empty bodies`, async () => {
		await fixture(async ({ pool, authority, token, httpUrl }) => {
			await assert.rejects(managedSend(pool, authority, "default", { operationId: "invalid-body-" + method, method, body: "must-not-be-sent" }, { encryptionKey }), { code: "invalid_body" });
			const sending = start(pool, authority, { operationId: "bodyless-" + method, method, body: "" }, 5000);
			const envelope = await pending(pool, token);
			assert.equal(envelope.method, method);
			assert.equal(envelope.bodyBase64, "");
			const response = await fetch(httpUrl + "/delivery", { method, headers: envelope.headers });
			await completeCraneDelivery(pool, token, envelope.id, envelope.leaseToken, { status: response.status, bodyBase64: Buffer.from(await response.arrayBuffer()).toString("base64"), contentType: response.headers.get("content-type") ?? "" });
			assert.equal((await sending)?.state, "succeeded");
			const receipts = await (await fetch(httpUrl + "/receipts")).json();
			assert.equal(receipts[0].method, method);
			assert.equal(receipts[0].body, "");
		});
	});
}

test("Crane revocation, creator removal and tenant boundaries deny further payload access", async () => {
	await fixture(async ({ pool, scope, destinationId, token }) => {
		await assert.rejects(claimCraneDelivery(pool, "pabc_" + "0".repeat(64), encryptionKey), { code: "unauthenticated" });
		await assert.rejects(createCraneCredential(pool, { userId: "unrelated-customer" }, destinationId));
		await pool.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'platform-staff')", [scope.installation]);
		await pool.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('platform-staff','instance',$1,'owner',$2)", [scope.installation, permissions]);
		await assert.rejects(createCraneCredential(pool, { userId: "platform-staff" }, destinationId), { code: "forbidden" });
		await pool.query("UPDATE payloadbay.grant_record SET permissions='{}' WHERE scope_id=$1", [scope.organization]);
		await assert.rejects(claimCraneDelivery(pool, token, encryptionKey), { code: "forbidden" });
		await pool.query("UPDATE payloadbay.grant_record SET permissions=$2 WHERE scope_id=$1", [scope.organization, permissions]);
		const rotated = await createCraneCredential(pool, { userId: "fixture-owner" }, destinationId);
		await assert.rejects(claimCraneDelivery(pool, token, encryptionKey), { code: "unauthenticated" });
		await revokeCraneCredential(pool, { userId: "fixture-owner" }, destinationId);
		await assert.rejects(claimCraneDelivery(pool, rotated.token, encryptionKey), { code: "unauthenticated" });
		assert.equal(JSON.stringify((await pool.query("SELECT redacted_diff FROM payloadbay.audit")).rows).includes(rotated.token), false);
	});
});

test("Crane timeout retains a failed attempt and stale acknowledgements cannot complete a replaced delivery", async () => {
	await fixture(async ({ pool, authority, token }) => {
		const accepted = await managedSend(pool, authority, "default", { operationId: "offline", body: "request" }, { encryptionKey });
		const sending = runDelivery(pool, accepted.deliveryId, { encryptionKey, timeoutMs: 1500 });
		const envelope = await pending(pool, token);
		const firstKey = envelope.idempotencyKey;
		await assert.rejects(completeCraneDelivery(pool, token, String(envelope.id), "0".repeat(64), { networkError: "local_delivery_failed" }), { code: "stale_delivery" });
		const first = await sending;
		assert.equal(first?.state, "retry_wait", "an unanswered Crane delivery is retried");
		assert.equal((await pool.query("SELECT network_error FROM payloadbay.delivery_attempt WHERE id=$1", [envelope.id])).rows[0].network_error, "delivery_network_error");
		await pool.query("UPDATE payloadbay.runner_delivery SET payload=$2,result=$3,expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [envelope.id, Buffer.from("synthetic-orphaned-ciphertext"), JSON.stringify({ networkError: "local_delivery_failed" })]);
		assert.deepEqual(await recoverExpired(pool), []);
		assert.deepEqual((await pool.query("SELECT payload,result FROM payloadbay.runner_delivery WHERE id=$1", [envelope.id])).rows[0], { payload: null, result: null });
		await assert.rejects(completeCraneDelivery(pool, token, String(envelope.id), envelope.leaseToken, { networkError: "local_delivery_failed" }), { code: "stale_delivery" });
		await pool.query("UPDATE payloadbay.managed_operation SET due_at=clock_timestamp() WHERE delivery_id=$1", [accepted.deliveryId]);
		const retry = runDelivery(pool, accepted.deliveryId, { encryptionKey, timeoutMs: 1500 });
		const next = await pending(pool, token);
		assert.equal(next.idempotencyKey, firstKey, "every attempt of one send carries the same idempotency key");
		await pool.query("UPDATE payloadbay.managed_operation SET lease_expiry=clock_timestamp()-interval '1 second' WHERE delivery_id=$1", [accepted.deliveryId]);
		assert.equal(await recoverDeliveries(pool), 1);
		await assert.rejects(completeCraneDelivery(pool, token, String(next.id), next.leaseToken, { status: 204, bodyBase64: "", contentType: "" }), { code: "stale_delivery" });
		assert.equal(await retry, null, "the replaced delivery's result is not recorded by the stale sender");
	});
});

test("Crane completion contracts reject oversized or malformed response bytes", () => {
	for (const result of [{ status: 999, bodyBase64: "", contentType: "" }, { status: 200, bodyBase64: "not base64", contentType: "" }, { status: 200, bodyBase64: Buffer.alloc(65537).toString("base64"), contentType: "" }, { networkError: "arbitrary private diagnostic" }]) {
		assert.equal(craneCompletion.safeParse({ leaseToken: "a".repeat(64), result }).success, false);
	}
});

/** Read NDJSON lines from a Crane stream as they arrive. */
function lines(stream: ReadableStream<Uint8Array>) {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	let buffered = "";

	return async function next(): Promise<Record<string, unknown> | null> {
		for (;;) {
			const end = buffered.indexOf("\n");
			if (end >= 0) {
				const value = buffered.slice(0, end);
				buffered = buffered.slice(end + 1);

				return JSON.parse(value);
			}

			const chunk = await reader.read();
			if (chunk.done) return null;
			buffered += decoder.decode(chunk.value, { stream: true });
		}
	};
}

test("Crane stream pushes queued requests oldest first without polling and ends when the credential is revoked", async () => {
	await fixture(async ({ pool, authority, destinationId, token }) => {
		await assert.rejects(openCraneStream(pool, "pabc_" + "0".repeat(64), encryptionKey), { code: "unauthenticated" });
		// A backlog queued while no Crane is connected arrives in order as soon as one connects.
		const first = start(pool, authority, { operationId: "backlog-one", body: "one" }, 10000);
		await new Promise((resolve) => setTimeout(resolve, 50));
		const second = start(pool, authority, { operationId: "backlog-two", body: "two" }, 10000);
		await new Promise((resolve) => setTimeout(resolve, 200));
		const controller = new AbortController();
		const next = lines(await openCraneStream(pool, token, encryptionKey, controller.signal));
		assert.deepEqual(await next(), { type: "hello", heartbeatMs: 5000 });
		const one = (await next()) as {
			type: string;
			id: string;
			leaseToken: string;
			bodyBase64: string;
		};
		const two = (await next()) as {
			type: string;
			id: string;
			leaseToken: string;
			bodyBase64: string;
		};
		assert.equal(one.type, "http");
		assert.deepEqual(
			[one.bodyBase64, two.bodyBase64].map((value) => Buffer.from(value, "base64").toString()),
			["one", "two"],
		);
		const acknowledged = performance.now();
		await completeCraneDelivery(pool, token, one.id, one.leaseToken, { status: 204, bodyBase64: "", contentType: "" });
		assert.equal((await first)?.state, "succeeded");
		assert.ok(performance.now() - acknowledged < 1000, "the acknowledgement wakes the sender at once");
		await completeCraneDelivery(pool, token, two.id, two.leaseToken, { status: 204, bodyBase64: "", contentType: "" });
		assert.equal((await second)?.state, "succeeded");

		// A request queued while connected is pushed the moment it commits.
		const queued = performance.now();
		const third = start(pool, authority, { operationId: "live", body: "three" }, 10000);
		const pushed = (await next()) as { id: string; leaseToken: string };
		assert.ok(performance.now() - queued < 1000);
		await completeCraneDelivery(pool, token, pushed.id, pushed.leaseToken, { status: 204, bodyBase64: "", contentType: "" });
		assert.equal((await third)?.state, "succeeded");

		// The next heartbeat sees the revoked credential and closes the tunnel.
		await revokeCraneCredential(pool, { userId: "fixture-owner" }, destinationId);
		let ended = false;
		for (let i = 0; i < 3 && !ended; i++) ended = (await next()) === null;
		assert.equal(ended, true);
		controller.abort();
	});
});

test("the notification hub wakes listeners by key and wakes all of them again after its connection is lost", async () => {
	await withFixtures(async (f) => {
		const pool = database(f.databaseUrl);
		try {
			const calls = { a: 0, b: 0 };

			const waitFor = async (predicate: () => boolean, label: string) => {
				const deadline = Date.now() + 10000;
				while (!predicate()) {
					if (Date.now() > deadline) throw Error("Timed out waiting for " + label + ": " + JSON.stringify(calls));
					await new Promise((resolve) => setTimeout(resolve, 25));
				}
			};

			const stopA = await subscribe(pool, "payloadbay_crane", "key-a", () => calls.a++);
			const stopB = await subscribe(pool, "payloadbay_crane", "key-b", () => calls.b++);
			await pool.query("SELECT pg_notify('payloadbay_crane','key-a')");
			await waitFor(() => calls.a === 1, "the keyed notification");
			assert.equal(calls.b, 0);

			// Drop the shared LISTEN connection: after reconnecting the hub calls every listener once, so nothing sent meanwhile is lost.
			const errors: unknown[] = [];
			const originalError = console.error;
			console.error = (...args: unknown[]) => void errors.push(args);
			try {
				await pool.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE 'LISTEN payloadbay_crane%'");
				await waitFor(() => calls.a === 2 && calls.b === 1, "the wake-up after reconnecting");
			} finally {
				console.error = originalError;
			}

			assert.ok(errors.length >= 1);
			await pool.query("SELECT pg_notify('payloadbay_crane','key-b')");
			await waitFor(() => calls.b === 2, "a notification on the new connection");
			stopA();
			stopB();
			await pool.query("SELECT pg_notify('payloadbay_crane','key-a')");
			await new Promise((resolve) => setTimeout(resolve, 200));
			assert.equal(calls.a, 2);
		} finally {
			await pool.end();
		}
	});
});
