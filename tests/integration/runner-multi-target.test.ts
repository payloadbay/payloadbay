import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import { authFixture, fixtureConfig } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { runnerCredentialTargetsInput } from "../../packages/contracts/src/runner.ts";
import { runnerTargetInput, targetUpdateInput } from "../../packages/contracts/src/forwarding.ts";
import { openApiDocument } from "../../packages/contracts/src/openapi.ts";
import { receiveIngress } from "../../packages/domain/src/ingress.ts";
import { processEventTask } from "../../apps/worker/src/tasks/process-event.ts";
import { addTarget, createForwardEndpoint, createTargetGroup, listTargetGroups, updateTarget } from "../../packages/domain/src/forwarding.ts";
import { addRunnerCredentialTargets, claimRunnerDelivery, completeRunnerDelivery, createProjectRunnerCredential, createTargetRunnerCredential, listProjectRunnerCredentials, removeRunnerCredentialTarget, revokeProjectRunnerCredential, revokeTargetRunnerCredential } from "../../packages/domain/src/runner.ts";

const owner = { userId: "fixture-owner" };
const key = "fixture-encryption-key-32-characters";
const signature = "t=1733000000,v1=" + createHmac("sha256", "provider-secret").update("payload").digest("hex");

type Envelope = NonNullable<Awaited<ReturnType<typeof claimRunnerDelivery>>>;

type Route = {
	status: number;
	delayMs?: number;
	down?: boolean;
	body?: string;
};

/**
 * A Runner as the agent works: `concurrency` claim loops share one token, and each delivery goes to the local URL its
 * envelope names. Local receivers are simulated in process, keyed by URL; what matters here is what Core hands out.
 */
function connectRunner(pool: Pool, token: string, routes: Record<string, Route>, concurrency = 2) {
	let stopped = false;
	const delivered: { url: string; envelope: Envelope }[] = [];
	const loops = Array.from({ length: concurrency }, async () => {
		while (!stopped) {
			const envelope = await claimRunnerDelivery(pool, token, key);
			if (envelope) {
				const url = envelope.url ?? "";
				const route = routes[url];
				const result = !route || route.down ? { networkError: "local_delivery_failed" as const } : { status: route.status, bodyBase64: Buffer.from(route.body ?? "").toString("base64"), contentType: "text/plain" };
				if (route?.delayMs) await new Promise((resolve) => setTimeout(resolve, route.delayMs));
				await completeRunnerDelivery(pool, token, envelope.id, envelope.leaseToken, result).catch(() => {});
				delivered.push({ url, envelope });
			}

			await new Promise((resolve) => setTimeout(resolve, 30));
		}
	});
	const runner = {
		delivered,
		async stop() {
			stopped = true;
			await Promise.all(loops);
		},
	};
	running.push(runner);

	return runner;
}

const running: { stop(): Promise<void> }[] = [];

type Fixture = {
	pool: Pool;
	db: PoolClient;
	scope: Awaited<ReturnType<typeof seedScope>>;
	config: ReturnType<typeof fixtureConfig>;
};

async function fixture(run: (f: Fixture) => Promise<void>) {
	await authFixture(async (f) => {
		const scope = await seedScope(f.db);
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','instance',$1,'owner',$2)", [scope.installation, permissions]);
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		try {
			await run({ ...f, scope, config: fixtureConfig(f) });
		} finally {
			await Promise.all(running.splice(0).map((runner) => runner.stop()));
		}
	});
}

/** A forwarding endpoint with its own group and one Runner target sending to `localUrl`, so each target is a separate route. */
async function localRoute(pool: Pool, projectId: string, name: string, extra: { healthIntervalSeconds?: number; deliveryTimeoutMs?: number; localUrl?: string | null } = {}) {
	const group = await createTargetGroup(pool, owner, { projectId, name: "group-" + name });
	const endpoint = await createForwardEndpoint(pool, owner, {
		projectId,
		name: "Route " + name,
		slug: "route-" + name,
		groupId: group.id,
	});
	const target = await addTarget(pool, owner, key, group.id, {
		kind: "runner",
		name,
		deliveryUrl: extra.localUrl === undefined ? "http://app:3000/webhooks/" + name : extra.localUrl,
		...(extra.healthIntervalSeconds ? { healthIntervalSeconds: extra.healthIntervalSeconds } : {}),
		...(extra.deliveryTimeoutMs ? { deliveryTimeoutMs: extra.deliveryTimeoutMs } : {}),
	});

	return { group, endpoint, target };
}

async function receive(pool: Pool, ingressKey: string, body = Buffer.from("payload")) {
	return receiveIngress(
		pool,
		{
			key: ingressKey,
			body,
			headers: { "content-type": "application/json", "x-provider-signature": signature },
			method: "POST",
			url: "https://payloadbay.test/ingress/" + ingressKey,
		},
		{
			encryptionKey: key,
			run: async () => {
				throw Error("forwarding must never enter the sandbox");
			},
		},
	);
}

/** Process the newest waiting execution of one endpoint and return its row. */
async function process(pool: Pool, config: ReturnType<typeof fixtureConfig>, endpointId: string) {
	const execution = (await pool.query("SELECT id,endpoint_id,dispatch_generation FROM payloadbay.execution WHERE endpoint_id=$1 ORDER BY (state IN ('queued','retry_wait')) DESC,id DESC LIMIT 1", [endpointId])).rows[0];
	await processEventTask(pool, config)({ executionId: execution.id, endpointId: execution.endpoint_id, generation: execution.dispatch_generation });

	return (await pool.query("SELECT * FROM payloadbay.execution WHERE id=$1", [execution.id])).rows[0];
}

async function rejects(promise: Promise<unknown>, code: string, status: number) {
	await assert.rejects(promise, (error: { code?: string; status?: number }) => error.code === code && error.status === status);
}

const targetsOf = async (pool: Pool, projectId: string) => (await listTargetGroups(pool, owner, projectId)).flatMap((group) => group.targets);

const local = (name: string) => "http://app:3000/webhooks/" + name;

const byName = async (pool: Pool, projectId: string) => Object.fromEntries((await targetsOf(pool, projectId)).map((target) => [target.name, target]));

test("MT01 one token delivers to three Runner targets in different groups, each to the local URL set on its target", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const creem = await localRoute(pool, scope.project, "creem");
		const stripe = await localRoute(pool, scope.project, "stripe");
		const eventsub = await localRoute(pool, scope.project, "eventsub");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [creem.target.id, stripe.target.id, eventsub.target.id]);
		assert.match(credential.token, /^pabr_[a-f0-9]{64}$/);
		assert.deepEqual(credential.targets.map((target) => target.deliveryUrl).sort(), [local("creem"), local("eventsub"), local("stripe")]);
		assert.equal((await db.query("SELECT target_id,project_id FROM payloadbay.runner_credential WHERE id=$1", [credential.id])).rows[0].project_id, scope.project);

		const runner = connectRunner(pool, credential.token, { [local("creem")]: { status: 200 }, [local("stripe")]: { status: 200 }, [local("eventsub")]: { status: 200 } });
		for (const route of [creem, stripe, eventsub]) {
			await receive(pool, route.endpoint.ingressKey);
			assert.equal((await process(pool, config, route.endpoint.id)).state, "succeeded");
		}

		assert.deepEqual(
			runner.delivered.map((delivery) => delivery.url),
			[local("creem"), local("stripe"), local("eventsub")],
		);

		const listed = await listProjectRunnerCredentials(pool, owner, scope.project);
		assert.equal(listed.credentials.length, 1);
		assert.equal(listed.credentials[0].targets.length, 3);
		assert.equal("token" in listed.credentials[0], false, "a token is only returned on creation");
		for (const target of await targetsOf(pool, scope.project)) {
			assert.equal(target.runner?.hasCredential, true);
			assert.equal(target.runner?.credentialId, credential.id);
			assert.equal(target.runner?.state, "connected");
		}
	});
});

test("MT02 a local URL changed in the dashboard applies to the next claim without touching the Runner", async () => {
	await fixture(async ({ pool, scope, config }) => {
		const stripe = await localRoute(pool, scope.project, "stripe");
		const credential = await createTargetRunnerCredential(pool, owner, stripe.target.id);
		const moved = "http://payments:8080/stripe";
		const runner = connectRunner(pool, credential.token, { [local("stripe")]: { status: 200 }, [moved]: { status: 200 } });

		await receive(pool, stripe.endpoint.ingressKey);
		assert.equal((await process(pool, config, stripe.endpoint.id)).state, "succeeded");
		assert.equal((await updateTarget(pool, owner, key, stripe.target.id, { deliveryUrl: moved })).deliveryUrl, moved);
		await receive(pool, stripe.endpoint.ingressKey);
		assert.equal((await process(pool, config, stripe.endpoint.id)).state, "succeeded");

		assert.deepEqual(
			runner.delivered.map((delivery) => delivery.url),
			[local("stripe"), moved],
		);
	});
});

test("MT03 a failing local route holds only its own target while the other targets keep delivering", async () => {
	await fixture(async ({ pool, scope, config }) => {
		const stripe = await localRoute(pool, scope.project, "stripe", { healthIntervalSeconds: 60 });
		const creem = await localRoute(pool, scope.project, "creem");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [stripe.target.id, creem.target.id]);
		const runner = connectRunner(pool, credential.token, { [local("stripe")]: { status: 200, down: true }, [local("creem")]: { status: 200 } });

		await receive(pool, stripe.endpoint.ingressKey);
		assert.notEqual((await process(pool, config, stripe.endpoint.id)).state, "succeeded");
		await receive(pool, creem.endpoint.ingressKey);
		assert.equal((await process(pool, config, creem.endpoint.id)).state, "succeeded");

		const state = await byName(pool, scope.project);
		assert.equal(state.stripe.runner?.state, "delivery_failed");
		assert.equal(state.stripe.health.healthy, false);
		assert.equal(state.creem.runner?.state, "connected");
		assert.equal(state.creem.health.healthy, true);
		assert.ok(runner.delivered.some((delivery) => delivery.url === local("creem")));
	});
});

test("MT04 a slow route does not delay the others: while one lease is open, another claim gets the next delivery", async () => {
	await fixture(async ({ pool, scope, config }) => {
		const slow = await localRoute(pool, scope.project, "slow", { deliveryTimeoutMs: 5000 });
		const fast = await localRoute(pool, scope.project, "fast");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [slow.target.id, fast.target.id]);
		const runner = connectRunner(pool, credential.token, { [local("slow")]: { status: 200, delayMs: 2500 }, [local("fast")]: { status: 200 } });

		await receive(pool, slow.endpoint.ingressKey);
		await receive(pool, fast.endpoint.ingressKey);
		const slowRun = process(pool, config, slow.endpoint.id);
		await new Promise((resolve) => setTimeout(resolve, 300));
		const started = performance.now();
		assert.equal((await process(pool, config, fast.endpoint.id)).state, "succeeded");
		assert.ok(performance.now() - started < 2000, "the fast target is delivered while the slow one still holds its lease");
		assert.equal((await slowRun).state, "succeeded");
		assert.deepEqual(
			runner.delivered.map((delivery) => delivery.url),
			[local("fast"), local("slow")],
		);
	});
});

test("MT05 a token cannot claim or acknowledge for targets it is not bound to, nor bind targets of another project", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const mine = await localRoute(pool, scope.project, "mine");
		const other = await localRoute(pool, scope.project, "other");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [mine.target.id]);
		const otherCredential = await createProjectRunnerCredential(pool, owner, scope.project, [other.target.id]);

		// A delivery for `other`, claimed by its own Runner, is never handed to or acknowledged by the first token.
		const runner = connectRunner(pool, otherCredential.token, { [local("other")]: { status: 200, delayMs: 800 } }, 1);
		await receive(pool, other.endpoint.ingressKey);
		const delivery = process(pool, config, other.endpoint.id);
		let envelope: { id: string } | undefined;
		for (let wait = 0; wait < 40 && !envelope; wait++) {
			await new Promise((resolve) => setTimeout(resolve, 50));
			envelope = (await db.query("SELECT id FROM payloadbay.runner_delivery WHERE lease_digest IS NOT NULL AND payload IS NOT NULL")).rows[0];
		}

		assert.ok(envelope, "the other Runner holds a lease");
		assert.equal(await claimRunnerDelivery(pool, credential.token, key), null);
		await rejects(completeRunnerDelivery(pool, credential.token, envelope.id, "a".repeat(64), { status: 200, bodyBase64: "", contentType: "" }), "stale_delivery", 409);
		assert.equal((await delivery).state, "succeeded");
		await runner.stop();

		// Another project's target cannot be bound: it is reported exactly like a missing target.
		const foreignProject = (await db.query("INSERT INTO payloadbay.project(workspace_id,name,slug,owner_user_id) VALUES($1,'Foreign','foreign','fixture-owner') RETURNING id", [scope.workspace])).rows[0].id;
		const foreign = await localRoute(pool, foreignProject, "foreign");
		await rejects(createProjectRunnerCredential(pool, owner, scope.project, [mine.target.id, foreign.target.id]), "not_found", 404);
		await rejects(addRunnerCredentialTargets(pool, owner, credential.id, [foreign.target.id]), "not_found", 404);

		// A target has at most one active credential.
		await rejects(addRunnerCredentialTargets(pool, owner, credential.id, [other.target.id]), "runner_target_bound", 409);

		// A user without access cannot manage the project's credentials.
		await rejects(listProjectRunnerCredentials(pool, { userId: "stranger" }, scope.project), "unauthenticated", 401);
	});
});

test("MT06 adding a target needs no new token, removing keeps the rest, and revoking stops every target", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const stripe = await localRoute(pool, scope.project, "stripe");
		const creem = await localRoute(pool, scope.project, "creem");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [stripe.target.id]);
		const digest = (await db.query("SELECT token_digest FROM payloadbay.runner_credential WHERE id=$1", [credential.id])).rows[0].token_digest;

		const added = await addRunnerCredentialTargets(pool, owner, credential.id, [creem.target.id]);
		assert.deepEqual(added.targets.map((target) => target.name).sort(), ["creem", "stripe"]);
		assert.equal((await db.query("SELECT token_digest FROM payloadbay.runner_credential WHERE id=$1", [credential.id])).rows[0].token_digest, digest, "the token is unchanged");
		const runner = connectRunner(pool, credential.token, { [local("creem")]: { status: 200 } });
		await receive(pool, creem.endpoint.ingressKey);
		assert.equal((await process(pool, config, creem.endpoint.id)).state, "succeeded", "the added target is served by the same Runner");
		await runner.stop();

		const removed = await removeRunnerCredentialTarget(pool, owner, credential.id, stripe.target.id);
		assert.deepEqual(
			removed.targets.map((target) => target.name),
			["creem"],
		);
		assert.equal((await byName(pool, scope.project)).stripe.runner?.hasCredential, false);
		await rejects(removeRunnerCredentialTarget(pool, owner, credential.id, creem.target.id), "runner_credential_last_target", 409);

		assert.deepEqual(await revokeProjectRunnerCredential(pool, owner, credential.id), { revoked: true });
		await rejects(claimRunnerDelivery(pool, credential.token, key), "unauthenticated", 401);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.runner_credential_target WHERE credential_id=$1", [credential.id])).rows[0].n, 0, "revoking frees the targets");
		await rejects(revokeProjectRunnerCredential(pool, owner, credential.id), "not_found", 404);
		await createProjectRunnerCredential(pool, owner, scope.project, [creem.target.id, stripe.target.id]);
	});
});

test("MT07 single-target Runners keep working: a target without a local URL, the target endpoint, and the legacy credential backfill", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const group = await createTargetGroup(pool, owner, { projectId: scope.project, name: "legacy" });
		const endpoint = await createForwardEndpoint(pool, owner, {
			projectId: scope.project,
			name: "Legacy",
			slug: "legacy",
			groupId: group.id,
		});
		const target = await addTarget(pool, owner, key, group.id, { kind: "runner", name: "laptop" });
		assert.equal(target.deliveryUrl, null);
		const single = await createTargetRunnerCredential(pool, owner, target.id);

		// Without a local URL the envelope has none, and the Runner uses its own PAYLOADBAY_RUNNER_TARGET.
		let stopped = false;
		const loop = (async () => {
			while (!stopped) {
				const envelope = await claimRunnerDelivery(pool, single.token, key);
				if (envelope) {
					assert.equal("url" in envelope, false);
					await completeRunnerDelivery(pool, single.token, envelope.id, envelope.leaseToken, { status: 200, bodyBase64: "", contentType: "" });
				}

				await new Promise((resolve) => setTimeout(resolve, 30));
			}
		})();
		try {
			await receive(pool, endpoint.ingressKey);
			assert.equal((await process(pool, config, endpoint.id)).state, "succeeded");
		} finally {
			stopped = true;
			await loop;
		}

		// The target endpoint takes a target out of a shared credential without revoking it for the others.
		const stripe = await localRoute(pool, scope.project, "stripe");
		const creem = await localRoute(pool, scope.project, "creem");
		const shared = await createProjectRunnerCredential(pool, owner, scope.project, [stripe.target.id, creem.target.id]);
		await revokeTargetRunnerCredential(pool, owner, stripe.target.id);
		assert.equal(await claimRunnerDelivery(pool, shared.token, key), null);
		const replaced = await createTargetRunnerCredential(pool, owner, creem.target.id);
		await rejects(claimRunnerDelivery(pool, shared.token, key), "unauthenticated", 401);
		assert.equal(await claimRunnerDelivery(pool, replaced.token, key), null);

		// A credential written before bindings existed (target_id only) is moved into its project by the runtime backfill.
		await revokeTargetRunnerCredential(pool, owner, target.id);
		const legacyToken = "pabr_" + "b".repeat(64);
		await db.query("INSERT INTO payloadbay.runner_credential(target_id,token_digest,created_by) VALUES($1,$2,'fixture-owner')", [target.id, createHash("sha256").update(legacyToken).digest("hex")]);
		const runtime = await readFile(new URL("../../packages/domain/sql/runtime.sql", import.meta.url), "utf8");
		const backfill = runtime.slice(runtime.indexOf("-- A Runner credential reaches its project's Runner targets"));
		await db.query(backfill);
		await db.query(backfill);
		const moved = (await db.query("SELECT id,target_id,project_id FROM payloadbay.runner_credential WHERE token_digest=$1", [createHash("sha256").update(legacyToken).digest("hex")])).rows[0];
		assert.equal(moved.target_id, null);
		assert.equal(moved.project_id, scope.project);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.runner_credential_target WHERE credential_id=$1 AND target_id=$2", [moved.id, target.id])).rows[0].n, 1);
		assert.equal(await claimRunnerDelivery(pool, legacyToken, key), null, "the legacy token keeps claiming");
	});
});

test("MT08 local URLs are validated, may name private hosts, and are required once a Runner serves several targets", async () => {
	await fixture(async ({ pool, scope }) => {
		const group = await createTargetGroup(pool, owner, { projectId: scope.project, name: "urls" });
		await rejects(addTarget(pool, owner, key, group.id, { kind: "runner", name: "ftp", deliveryUrl: "ftp://app/hook" }), "invalid_target", 400);
		await rejects(addTarget(pool, owner, key, group.id, { kind: "runner", name: "creds", deliveryUrl: "http://user:secret@app/hook" }), "invalid_target", 400);
		await rejects(addTarget(pool, owner, key, group.id, { kind: "runner", name: "health", healthUrl: "http://app/health" } as never), "invalid_target", 400);
		for (const [name, url] of [
			["loopback", "http://localhost:3000/hook"],
			["lan", "http://10.0.0.5:8080/hook"],
			["compose", "http://app:3000/hook"],
		])
			assert.equal((await addTarget(pool, owner, key, group.id, { kind: "runner", name, deliveryUrl: url })).deliveryUrl, url);

		const withUrl = await addTarget(pool, owner, key, group.id, { kind: "runner", name: "stripe", deliveryUrl: local("stripe") });
		const without = await addTarget(pool, owner, key, group.id, { kind: "runner", name: "bare" });
		await rejects(createProjectRunnerCredential(pool, owner, scope.project, [withUrl.id, without.id]), "runner_url_required", 409);
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [withUrl.id]);
		await rejects(addRunnerCredentialTargets(pool, owner, credential.id, [without.id]), "runner_url_required", 409);
		assert.equal((await updateTarget(pool, owner, key, without.id, { deliveryUrl: local("creem") })).deliveryUrl, local("creem"));
		await addRunnerCredentialTargets(pool, owner, credential.id, [without.id]);
		await rejects(updateTarget(pool, owner, key, without.id, { deliveryUrl: null }), "runner_url_required", 409);
		assert.equal((await updateTarget(pool, owner, key, without.id, { name: "renamed" })).deliveryUrl, local("creem"), "an update without a URL keeps it");

		// A single-target Runner may drop its URL and fall back to its own PAYLOADBAY_RUNNER_TARGET.
		const alone = await addTarget(pool, owner, key, group.id, { kind: "runner", name: "alone", deliveryUrl: local("alone") });
		await createTargetRunnerCredential(pool, owner, alone.id);
		assert.equal((await updateTarget(pool, owner, key, alone.id, { deliveryUrl: null })).deliveryUrl, null);

		const web = await addTarget(pool, owner, key, group.id, { name: "web", deliveryUrl: "https://example.test/hook", healthUrl: "https://example.test/health" });
		await rejects(createProjectRunnerCredential(pool, owner, scope.project, [web.id]), "invalid_target", 409);
		await rejects(updateTarget(pool, owner, key, web.id, { deliveryUrl: null }), "invalid_target", 400);
	});
});

test("MT09 a Runner target keeps only the status of a response, never its body", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const admin = await localRoute(pool, scope.project, "admin");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [admin.target.id]);
		connectRunner(pool, credential.token, { [local("admin")]: { status: 200, body: "internal secret" } }, 1);

		await receive(pool, admin.endpoint.ingressKey);
		assert.equal((await process(pool, config, admin.endpoint.id)).state, "succeeded");
		const attempt = (await db.query("SELECT a.status_code,a.response_body FROM payloadbay.delivery_attempt a JOIN payloadbay.execution x ON x.id=a.execution_id WHERE x.endpoint_id=$1", [admin.endpoint.id])).rows[0];
		assert.equal(attempt.status_code, 200);
		assert.equal(Buffer.from(attempt.response_body ?? []).length, 0, "the reported body is dropped");
	});
});

test("MT10 the target and binding contracts and the OpenAPI reference describe the URL model", () => {
	assert.equal(runnerCredentialTargetsInput.safeParse({ targetIds: [] }).success, false);
	assert.equal(runnerTargetInput.safeParse({ kind: "runner", name: "a", deliveryUrl: "http://app:3000/hook" }).success, true);
	assert.equal(runnerTargetInput.safeParse({ kind: "runner", name: "a" }).success, true);
	assert.equal(runnerTargetInput.safeParse({ kind: "runner", name: "a", runnerKey: "stripe" }).success, false);
	assert.equal(runnerTargetInput.safeParse({ kind: "runner", name: "a", deliveryUrl: "not a url" }).success, false);
	assert.equal(targetUpdateInput.safeParse({ deliveryUrl: null }).success, true);

	const document = openApiDocument() as { paths: Record<string, Record<string, { requestBody?: { required: boolean } }>> };
	assert.ok(document.paths["/api/v1/projects/{projectId}/runner-credentials"].post);
	assert.ok(document.paths["/api/v1/projects/{projectId}/runner-credentials"].get);
	assert.ok(document.paths["/api/v1/runner-credentials/{credentialId}"].delete);
	assert.ok(document.paths["/api/v1/runner-credentials/{credentialId}/targets"].post);
	assert.ok(document.paths["/api/v1/runner-credentials/{credentialId}/targets/{targetId}"].delete);
	assert.equal(document.paths["/api/v1/runner/claim"].post.requestBody, undefined, "a claim has no body");
});
