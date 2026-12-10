import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, type Pool, type PoolClient } from "pg";
import { authFixture, fixtureConfig } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { executorFixture } from "../helpers/executor-fixture.ts";
import { fixtureEnvironment } from "../helpers/fixture-environment.ts";
import { closeServer } from "../helpers/http-server.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { addTarget, createForwardEndpoint, createTargetGroup, probeDueTargets } from "../../packages/domain/src/forwarding.ts";
import { receiveIngress } from "../../packages/domain/src/ingress.ts";

/**
 * Crash drills against the real worker entrypoint. Each worker is its own operating system process, the only process of the worker
 * container, so SIGKILL is what the database sees when the whole container disappears: no shutdown code runs and nothing is unlocked.
 */

const owner = { userId: "fixture-owner" };

/** The documented bound: accepted work is claimable this long after a healthy replacement worker is available. */
const recoveryBoundMs = 60_000;

type Delivery = { deliveryId: string | undefined; response: ServerResponse };

/** A receiving application that answers 200, or keeps a delivery open while `hold` is set. */
async function receiver() {
	const state = { hold: false, deliveries: [] as Delivery[] };
	const server = createServer((request: IncomingMessage, response: ServerResponse) => {
		request.resume();
		request.on("end", () => {
			if (request.url === "/health") return void response.writeHead(200).end();
			state.deliveries.push({ deliveryId: request.headers["x-payloadbay-delivery-id"] as string | undefined, response });
			if (!state.hold) response.writeHead(200).end("stored");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

	return { state, base: "http://127.0.0.1:" + (server.address() as AddressInfo).port, close: () => closeServer(server) };
}

/** A TCP proxy in front of PostgreSQL. `cut` drops every connection and refuses new ones until `restore`. */
async function databaseProxy(databaseUrl: string) {
	const upstream = new URL(databaseUrl);
	const sockets = new Set<Socket>();
	let open = true;
	const server = createTcpServer((client) => {
		if (!open) return void client.destroy();
		const target = connect(Number(upstream.port), upstream.hostname);
		for (const [socket, peer] of [
			[client, target],
			[target, client],
		] as const) {
			sockets.add(socket);
			socket.on("error", () => {});
			socket.on("close", () => {
				sockets.delete(socket);
				peer.destroy();
			});
			socket.pipe(peer);
		}
	});

	const cut = () => {
		open = false;
		for (const socket of sockets) socket.destroy();
	};

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const url = new URL(databaseUrl);
	url.hostname = "127.0.0.1";
	url.port = String((server.address() as AddressInfo).port);

	return {
		url: url.toString(),
		cut,
		restore: () => {
			open = true;
		},
		close: async () => {
			cut();
			await new Promise((resolve) => server.close(resolve));
		},
	};
}

type Drill = {
	pool: Pool;
	db: PoolClient;
	databaseUrl: string;
	organization: string;
	receiver: Awaited<ReturnType<typeof receiver>>;
	accept(): Promise<string>;
	start(databaseUrl?: string): Promise<ChildProcess>;
	ready(since: Date): Promise<void>;
	now(): Promise<Date>;
	execution(id: string): Promise<{ state: string; dispatch_generation: number; attempt_number: number }>;
	attempts(id: string): Promise<{ generation: number; state: string }[]>;
	until(predicate: () => Promise<boolean> | boolean, label: string, timeoutMs?: number): Promise<void>;
};

async function drill(run: (f: Drill) => Promise<void>) {
	await authFixture(async (f) => {
		const executor = await executorFixture();
		const application = await receiver();
		const workers: { child: ChildProcess; exited: Promise<unknown> }[] = [];
		try {
			const scope = await seedScope(f.db);
			const config = fixtureConfig(f);
			await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
			for (const [type, id] of [
				["instance", scope.installation],
				["organization", scope.organization],
			])
				await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner',$1,$2,'owner',$3)", [type, id, permissions]);
			const group = await createTargetGroup(f.pool, owner, { projectId: scope.project, name: "application" });
			const endpoint = await createForwardEndpoint(f.pool, owner, {
				projectId: scope.project,
				name: "Payments",
				slug: "payments",
				groupId: group.id,
			});
			await addTarget(f.pool, owner, config.encryptionKey, group.id, { name: "application", deliveryUrl: application.base + "/webhooks", healthUrl: application.base + "/health" });
			await f.pool.query("UPDATE payloadbay.target SET next_check_at=clock_timestamp()");
			await probeDueTargets(f.pool, config.encryptionKey);

			const until: Drill["until"] = async (predicate, label, timeoutMs = 20_000) => {
				const deadline = performance.now() + timeoutMs;
				while (performance.now() < deadline) {
					if (await predicate()) return;
					await sleep(50);
				}

				const executions = (await f.db.query("SELECT state,dispatch_generation,attempt_number FROM payloadbay.execution")).rows;
				throw Error(`Timed out waiting for ${label}: ${JSON.stringify({ executions, deliveries: application.state.deliveries.length })}`);
			};

			await run({
				pool: f.pool,
				db: f.db,
				databaseUrl: f.databaseUrl,
				organization: scope.organization,
				receiver: application,
				until,
				async accept() {
					const response = await receiveIngress(
						f.pool,
						{
							key: endpoint.ingressKey,
							body: Buffer.from('{"payment":1}'),
							headers: { "content-type": "application/json" },
							method: "POST",
							url: "https://payloadbay.test/ingress/" + endpoint.ingressKey,
						},
						{
							encryptionKey: config.encryptionKey,
							run: async () => {
								throw Error("forwarding must never enter the sandbox");
							},
						},
					);
					assert.equal(response.status, 200);

					return (await f.db.query("SELECT id FROM payloadbay.execution ORDER BY id DESC LIMIT 1")).rows[0].id;
				},
				async start(databaseUrl = f.databaseUrl) {
					const child = spawn(process.execPath, ["--import", "tsx", "apps/worker/src/main.ts"], {
						env: {
							...fixtureEnvironment(f, config.publicUrl),
							DATABASE_URL: databaseUrl,
							EXECUTOR_URL: executor.url,
							PORT: "0",
						},
						stdio: "ignore",
					});
					workers.push({ child, exited: once(child, "exit") });

					return child;
				},
				now: async () => (await f.db.query("SELECT clock_timestamp() AS now")).rows[0].now,
				ready: (since) => until(async () => (await f.db.query("SELECT worker_seen_at>$1 AS ready FROM payloadbay.installation", [since])).rows[0].ready === true, "a healthy worker"),
				execution: async (id) => (await f.db.query("SELECT state,dispatch_generation,attempt_number FROM payloadbay.execution WHERE id=$1", [id])).rows[0],
				attempts: async (id) => (await f.db.query("SELECT generation,state FROM payloadbay.processing_attempt WHERE execution_id=$1 ORDER BY attempt_number", [id])).rows,
			});
		} finally {
			for (const { child, exited } of workers) {
				// SIGKILL also ends a process that is still suspended.
				if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
				await exited;
			}

			for (const { response } of application.state.deliveries) response.destroy();
			await application.close();
			await executor.stop();
		}
	});
}

async function kill(child: ChildProcess) {
	const exited = once(child, "exit");
	child.kill("SIGKILL");
	assert.deepEqual(await exited, [null, "SIGKILL"]);
}

const expireLease = (db: PoolClient, id: string) => db.query("UPDATE payloadbay.execution SET lease_expiry=clock_timestamp() WHERE id=$1 AND state='running'", [id]);

test("U134 U138 work of a worker lost mid-delivery is delivered by a replacement within 60 seconds", { timeout: 180_000 }, async () => {
	await drill(async (f) => {
		f.receiver.state.hold = true;
		const id = await f.accept();
		const lost = await f.start();
		await f.until(() => f.receiver.state.deliveries.length === 1, "the first delivery");
		await kill(lost);
		f.receiver.state.hold = false;
		assert.equal((await f.execution(id)).state, "running", "the lost worker leaves its lease behind");

		// Real lease, sweep and poll intervals: nothing in the database is moved forward by the test.
		const since = await f.now();
		await f.start();
		await f.ready(since);
		const healthy = performance.now();
		await f.until(async () => (await f.execution(id)).state === "succeeded", "recovery by the replacement", recoveryBoundMs);
		assert.ok(performance.now() - healthy <= recoveryBoundMs);

		assert.deepEqual(await f.attempts(id), [
			{ generation: 1, state: "interrupted" },
			{ generation: 2, state: "succeeded" },
		]);
		assert.equal(f.receiver.state.deliveries.length, 2, "the receiver may see the event twice: delivery is at least once");
	});
});

test("U135 a worker lost after taking the queue job but before claiming the execution does not strand it", { timeout: 180_000 }, async () => {
	await drill(async (f) => {
		const id = await f.accept();

		const job = async () => (await f.db.query("SELECT j.locked_by FROM graphile_worker.jobs j JOIN payloadbay.dispatch d ON d.graphile_job_id=j.id WHERE d.execution_id=$1 AND d.generation=1", [id])).rows[0];

		const blocker = await f.pool.connect();
		let lost: ChildProcess;
		try {
			// The claim starts by locking the organization, so this holds the worker exactly between the two claims.
			await blocker.query("BEGIN");
			await blocker.query("SELECT id FROM payloadbay.organization WHERE id=$1 FOR UPDATE", [f.organization]);
			lost = await f.start();
			await f.until(async () => Boolean((await job())?.locked_by), "the queue job to be taken");
			await kill(lost);
		} finally {
			await blocker.query("ROLLBACK");
			blocker.release();
		}

		const lockedBy = (await job()).locked_by;
		assert.deepEqual(await f.execution(id), { state: "queued", dispatch_generation: 1, attempt_number: 0 });
		const since = await f.now();
		await f.start();
		await f.ready(since);
		await f.until(async () => (await f.execution(id)).state === "succeeded", "recovery of the unclaimed offer", recoveryBoundMs);

		assert.deepEqual(await f.attempts(id), [{ generation: 2, state: "succeeded" }]);
		assert.equal(f.receiver.state.deliveries.length, 1);
		assert.equal((await job()).locked_by, lockedBy, "recovery never unlocks a queue job whose worker was not seen to exit");
	});
});

test("U136 U139 a suspended worker keeps its lease until it expires and cannot send once it was replaced", { timeout: 120_000 }, async () => {
	await drill(async (f) => {
		const id = await f.accept();
		const blocker = await f.pool.connect();
		let suspended: ChildProcess;
		try {
			// Hold the worker between its claim and its send, then suspend it there.
			await blocker.query("BEGIN");
			await blocker.query("LOCK TABLE payloadbay.target IN ACCESS EXCLUSIVE MODE");
			suspended = await f.start();
			await f.until(async () => (await f.execution(id)).state === "running", "the claim");
			suspended.kill("SIGSTOP");
		} finally {
			await blocker.query("ROLLBACK");
			blocker.release();
		}

		const since = await f.now();
		await f.start();
		await f.ready(since);
		// Longer than a sweep and a missed heartbeat: silence alone is no proof that the worker is dead.
		await sleep(7000);
		assert.deepEqual(await f.execution(id), { state: "running", dispatch_generation: 1, attempt_number: 1 });
		assert.equal(f.receiver.state.deliveries.length, 0);

		await expireLease(f.db, id);
		await f.until(async () => (await f.execution(id)).state === "succeeded", "the replacement to deliver");
		assert.equal(f.receiver.state.deliveries.length, 1);

		suspended.kill("SIGCONT");
		await sleep(5000);
		assert.equal(f.receiver.state.deliveries.length, 1, "the resumed worker lost its authority before it could send");
		assert.deepEqual(await f.attempts(id), [
			{ generation: 1, state: "interrupted" },
			{ generation: 2, state: "succeeded" },
		]);
	});
});

test("U137 a worker cut off from the database cannot record its result after it reconnects", { timeout: 120_000 }, async () => {
	await drill(async (f) => {
		const proxy = await databaseProxy(f.databaseUrl);
		try {
			f.receiver.state.hold = true;
			const id = await f.accept();
			await f.start(proxy.url);
			await f.until(() => f.receiver.state.deliveries.length === 1, "the first delivery");
			proxy.cut();
			// The receiver accepts the event, but the worker has no way to record it.
			f.receiver.state.hold = false;
			f.receiver.state.deliveries[0].response.writeHead(200).end("stored");
			await sleep(1000);
			assert.equal((await f.execution(id)).state, "running");

			const since = await f.now();
			await f.start();
			await f.ready(since);
			await expireLease(f.db, id);
			await f.until(async () => (await f.execution(id)).state === "succeeded", "the replacement to deliver");
			const settled = await f.execution(id);

			proxy.restore();
			await sleep(5000);
			assert.deepEqual(await f.execution(id), settled);
			assert.deepEqual(await f.attempts(id), [
				{ generation: 1, state: "interrupted" },
				{ generation: 2, state: "succeeded" },
			]);
			assert.equal(f.receiver.state.deliveries.length, 2, "an accepted delivery whose result was lost is sent again");
		} finally {
			await proxy.close();
		}
	});
});

test("a lost queue notification only delays work until the next poll", { timeout: 120_000 }, async () => {
	await drill(async (f) => {
		const id = await f.accept();

		const reschedule = (interval: string) => f.db.query("UPDATE graphile_worker._private_jobs SET run_at=clock_timestamp()+$2::interval WHERE id=(SELECT graphile_job_id FROM payloadbay.dispatch WHERE execution_id=$1)", [id, interval]);

		await reschedule("1 hour");
		const since = await f.now();
		await f.start();
		await f.ready(since);
		const listener = new Client({ connectionString: f.databaseUrl });
		const notifications: string[] = [];
		listener.on("notification", (message) => notifications.push(message.channel));
		await listener.connect();
		try {
			await listener.query('LISTEN "jobs:insert"');
			assert.equal(f.receiver.state.deliveries.length, 0);
			// The job becomes due without the NOTIFY that normally wakes the worker.
			const due = performance.now();
			await reschedule("0 seconds");
			await f.until(() => f.receiver.state.deliveries.length === 1, "the poll to find the job", 5000);
			assert.ok(performance.now() - due < 5000);
			assert.deepEqual(notifications, []);
			await f.until(async () => (await f.execution(id)).state === "succeeded", "completion");
			assert.deepEqual(await f.attempts(id), [{ generation: 1, state: "succeeded" }], "the poll found the original job, not a recovery sweep");
		} finally {
			await listener.end();
		}
	});
});
