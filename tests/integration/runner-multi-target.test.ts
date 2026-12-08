import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import { authFixture, fixtureConfig } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { runnerClaim, runnerCredentialTargetsInput } from "../../packages/contracts/src/runner.ts";
import { runnerTargetInput, targetUpdateInput } from "../../packages/contracts/src/forwarding.ts";
import { openApiDocument } from "../../packages/contracts/src/openapi.ts";
import { receiveIngress } from "../../packages/domain/src/ingress.ts";
import { processEventTask } from "../../apps/worker/src/tasks/process-event.ts";
import { addTarget, createForwardEndpoint, createTargetGroup, listTargetGroups, updateTarget } from "../../packages/domain/src/forwarding.ts";
import { addRunnerCredentialTargets, claimRunnerDelivery, completeRunnerDelivery, createProjectRunnerCredential, createTargetRunnerCredential, listProjectRunnerCredentials, removeRunnerCredentialTarget, revokeProjectRunnerCredential, revokeTargetRunnerCredential, runnerPresenceSeconds } from "../../packages/domain/src/runner.ts";

const owner = { userId: "fixture-owner" };
const key = "fixture-encryption-key-32-characters";
const signature = "t=1733000000,v1=" + createHmac("sha256", "provider-secret").update("payload").digest("hex");

type Envelope = NonNullable<Awaited<ReturnType<typeof claimRunnerDelivery>>>;

type Route = { status: number; delayMs?: number; down?: boolean };

/**
 * A Runner serving several keys as the agent does: one claim loop per key, each delivering to that key's local
 * route. Routes are simulated in process; what matters here is what Core hands out to which loop.
 */
function connectRunner(pool: Pool, token: string, routes: Record<string, Route>) {
	let stopped = false;
	const delivered: { key: string; envelope: Envelope }[] = [];
	const loops = Object.entries(routes).map(async ([routeKey, route]) => {
		while (!stopped) {
			const envelope = await claimRunnerDelivery(pool, token, key, { targets: [routeKey] });
			if (envelope) {
				assert.equal(envelope.target, routeKey, "a claim for one key only receives that key's deliveries");
				if (route.delayMs) await new Promise((resolve) => setTimeout(resolve, route.delayMs));
				const result = route.down ? { networkError: "local_delivery_failed" as const } : { status: route.status, bodyBase64: "", contentType: "text/plain" };
				await completeRunnerDelivery(pool, token, envelope.id, envelope.leaseToken, result).catch(() => {});
				delivered.push({ key: routeKey, envelope });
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

/** A forwarding endpoint with its own group and one keyed Runner target, so each key is a separate route. */
async function keyedRoute(pool: Pool, projectId: string, runnerKey: string, extra: { healthIntervalSeconds?: number; deliveryTimeoutMs?: number } = {}) {
	const group = await createTargetGroup(pool, owner, { projectId, name: "group-" + runnerKey });
	const endpoint = await createForwardEndpoint(pool, owner, {
		projectId,
		name: "Route " + runnerKey,
		slug: "route-" + runnerKey,
		groupId: group.id,
	});
	const target = await addTarget(pool, owner, key, group.id, {
		kind: "runner",
		name: runnerKey,
		runnerKey,
		...extra,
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

test("MT01 one token delivers to three Runner targets in different groups, each through its own key", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const creem = await keyedRoute(pool, scope.project, "creem");
		const stripe = await keyedRoute(pool, scope.project, "stripe");
		const eventsub = await keyedRoute(pool, scope.project, "eventsub");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [creem.target.id, stripe.target.id, eventsub.target.id]);
		assert.match(credential.token, /^pabr_[a-f0-9]{64}$/);
		assert.deepEqual(credential.targets.map((target) => target.runnerKey).sort(), ["creem", "eventsub", "stripe"]);
		assert.equal((await db.query("SELECT target_id,project_id FROM payloadbay.runner_credential WHERE id=$1", [credential.id])).rows[0].project_id, scope.project);

		const runner = connectRunner(pool, credential.token, { creem: { status: 200 }, stripe: { status: 200 }, eventsub: { status: 200 } });
		for (const route of [creem, stripe, eventsub]) {
			await receive(pool, route.endpoint.ingressKey);
			assert.equal((await process(pool, config, route.endpoint.id)).state, "succeeded");
		}

		assert.deepEqual(
			runner.delivered.map((delivery) => delivery.key),
			["creem", "stripe", "eventsub"],
		);
		for (const delivery of runner.delivered) {
			assert.equal(JSON.stringify(delivery.envelope).includes("http"), false, "an envelope carries a key, never a URL");
		}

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

test("MT02 a key the Runner does not list is never claimed and its target is not shown as connected", async () => {
	await fixture(async ({ pool, scope }) => {
		const stripe = await keyedRoute(pool, scope.project, "stripe");
		const creem = await keyedRoute(pool, scope.project, "creem");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [stripe.target.id, creem.target.id]);

		assert.equal(await claimRunnerDelivery(pool, credential.token, key, { targets: ["stripe"] }), null);
		const state = Object.fromEntries((await targetsOf(pool, scope.project)).map((target) => [target.runner?.key, target]));
		assert.equal(state.stripe.runner?.state, "connected");
		assert.equal(state.creem.runner?.state, "never_connected");
		assert.equal(state.creem.health.healthy, false);
	});
});

test("MT03 a failing local route holds only its own target while the other keys keep delivering", async () => {
	await fixture(async ({ pool, scope, config }) => {
		const stripe = await keyedRoute(pool, scope.project, "stripe", { healthIntervalSeconds: 60 });
		const creem = await keyedRoute(pool, scope.project, "creem");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [stripe.target.id, creem.target.id]);
		const runner = connectRunner(pool, credential.token, { stripe: { status: 200, down: true }, creem: { status: 200 } });

		await receive(pool, stripe.endpoint.ingressKey);
		assert.notEqual((await process(pool, config, stripe.endpoint.id)).state, "succeeded");
		await receive(pool, creem.endpoint.ingressKey);
		assert.equal((await process(pool, config, creem.endpoint.id)).state, "succeeded");

		const state = Object.fromEntries((await targetsOf(pool, scope.project)).map((target) => [target.runner?.key, target]));
		assert.equal(state.stripe.runner?.state, "delivery_failed");
		assert.equal(state.stripe.health.healthy, false);
		assert.equal(state.creem.runner?.state, "connected");
		assert.equal(state.creem.health.healthy, true);
		assert.ok(runner.delivered.some((delivery) => delivery.key === "creem"));
	});
});

test("MT04 a slow route does not delay the other keys: an open lease on one key leaves the next key claimable", async () => {
	await fixture(async ({ pool, scope, config }) => {
		const slow = await keyedRoute(pool, scope.project, "slow", { deliveryTimeoutMs: 5000 });
		const fast = await keyedRoute(pool, scope.project, "fast");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [slow.target.id, fast.target.id]);
		const runner = connectRunner(pool, credential.token, { slow: { status: 200, delayMs: 2500 }, fast: { status: 200 } });

		await receive(pool, slow.endpoint.ingressKey);
		await receive(pool, fast.endpoint.ingressKey);
		const slowRun = process(pool, config, slow.endpoint.id);
		await new Promise((resolve) => setTimeout(resolve, 300));
		const started = performance.now();
		assert.equal((await process(pool, config, fast.endpoint.id)).state, "succeeded");
		assert.ok(performance.now() - started < 2000, "the fast key is delivered while the slow key still holds its lease");
		assert.equal((await slowRun).state, "succeeded");
		assert.deepEqual(
			runner.delivered.map((delivery) => delivery.key),
			["fast", "slow"],
		);
	});
});

test("MT05 a token cannot claim or acknowledge for targets it is not bound to, nor bind targets of another project", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const mine = await keyedRoute(pool, scope.project, "mine");
		const other = await keyedRoute(pool, scope.project, "other");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [mine.target.id]);
		const otherCredential = await createProjectRunnerCredential(pool, owner, scope.project, [other.target.id]);

		await rejects(claimRunnerDelivery(pool, credential.token, key, { targets: ["other"] }), "runner_target_not_bound", 403);
		await rejects(claimRunnerDelivery(pool, credential.token, key, { targets: ["mine", "missing"] }), "runner_target_not_bound", 403);

		// A delivery for `other`, claimed by its own Runner, cannot be acknowledged with the first token.
		const runner = connectRunner(pool, otherCredential.token, { other: { status: 200, delayMs: 800 } });
		await receive(pool, other.endpoint.ingressKey);
		const delivery = process(pool, config, other.endpoint.id);
		let envelope: { id: string } | undefined;
		for (let wait = 0; wait < 40 && !envelope; wait++) {
			await new Promise((resolve) => setTimeout(resolve, 50));
			envelope = (await db.query("SELECT id FROM payloadbay.runner_delivery WHERE lease_digest IS NOT NULL AND payload IS NOT NULL")).rows[0];
		}

		assert.ok(envelope, "the other Runner holds a lease");
		await rejects(completeRunnerDelivery(pool, credential.token, envelope.id, "a".repeat(64), { status: 200, bodyBase64: "", contentType: "" }), "stale_delivery", 409);
		assert.equal((await delivery).state, "succeeded");
		await runner.stop();

		// Another project's target cannot be bound: it is reported exactly like a missing target.
		const foreignProject = (await db.query("INSERT INTO payloadbay.project(workspace_id,name,slug,owner_user_id) VALUES($1,'Foreign','foreign','fixture-owner') RETURNING id", [scope.workspace])).rows[0].id;
		const foreign = await keyedRoute(pool, foreignProject, "foreign");
		await rejects(createProjectRunnerCredential(pool, owner, scope.project, [mine.target.id, foreign.target.id]), "not_found", 404);
		await rejects(addRunnerCredentialTargets(pool, owner, credential.id, [foreign.target.id]), "not_found", 404);
		await rejects(claimRunnerDelivery(pool, credential.token, key, { targets: ["foreign"] }), "runner_target_not_bound", 403);

		// A target has at most one active credential.
		await rejects(addRunnerCredentialTargets(pool, owner, credential.id, [other.target.id]), "runner_target_bound", 409);

		// A user without access cannot manage the project's credentials.
		await rejects(listProjectRunnerCredentials(pool, { userId: "stranger" }, scope.project), "unauthenticated", 401);
	});
});

test("MT06 adding a target needs no new token, removing keeps the rest, and revoking stops every key", async () => {
	await fixture(async ({ pool, db, scope }) => {
		const stripe = await keyedRoute(pool, scope.project, "stripe");
		const creem = await keyedRoute(pool, scope.project, "creem");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [stripe.target.id]);
		const digest = (await db.query("SELECT token_digest FROM payloadbay.runner_credential WHERE id=$1", [credential.id])).rows[0].token_digest;

		await rejects(claimRunnerDelivery(pool, credential.token, key, { targets: ["creem"] }), "runner_target_not_bound", 403);
		const added = await addRunnerCredentialTargets(pool, owner, credential.id, [creem.target.id]);
		assert.deepEqual(added.targets.map((target) => target.runnerKey).sort(), ["creem", "stripe"]);
		assert.equal((await db.query("SELECT token_digest FROM payloadbay.runner_credential WHERE id=$1", [credential.id])).rows[0].token_digest, digest, "the token is unchanged");
		assert.equal(await claimRunnerDelivery(pool, credential.token, key, { targets: ["stripe", "creem"] }), null);

		const removed = await removeRunnerCredentialTarget(pool, owner, credential.id, stripe.target.id);
		assert.deepEqual(
			removed.targets.map((target) => target.runnerKey),
			["creem"],
		);
		await rejects(claimRunnerDelivery(pool, credential.token, key, { targets: ["stripe"] }), "runner_target_not_bound", 403);
		await rejects(removeRunnerCredentialTarget(pool, owner, credential.id, creem.target.id), "runner_credential_last_target", 409);

		assert.deepEqual(await revokeProjectRunnerCredential(pool, owner, credential.id), { revoked: true });
		await rejects(claimRunnerDelivery(pool, credential.token, key, { targets: ["creem"] }), "unauthenticated", 401);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.runner_credential_target WHERE credential_id=$1", [credential.id])).rows[0].n, 0, "revoking frees the targets");
		await rejects(revokeProjectRunnerCredential(pool, owner, credential.id), "not_found", 404);
		await createProjectRunnerCredential(pool, owner, scope.project, [creem.target.id, stripe.target.id]);
	});
});

test("MT07 single-target Runners keep working: a keyless claim, the target endpoint, and the legacy credential backfill", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const group = await createTargetGroup(pool, owner, { projectId: scope.project, name: "legacy" });
		const endpoint = await createForwardEndpoint(pool, owner, {
			projectId: scope.project,
			name: "Legacy",
			slug: "legacy",
			groupId: group.id,
		});
		const target = await addTarget(pool, owner, key, group.id, { kind: "runner", name: "laptop" });
		assert.equal(target.runner?.key, null);
		const single = await createTargetRunnerCredential(pool, owner, target.id);

		// A keyless claim serves the only bound target, and the envelope has no key for an unkeyed target.
		let stopped = false;
		const loop = (async () => {
			while (!stopped) {
				const envelope = await claimRunnerDelivery(pool, single.token, key);
				if (envelope) {
					assert.equal("target" in envelope, false);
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

		// A shared credential needs keys in the claim.
		const stripe = await keyedRoute(pool, scope.project, "stripe");
		const creem = await keyedRoute(pool, scope.project, "creem");
		const shared = await createProjectRunnerCredential(pool, owner, scope.project, [stripe.target.id, creem.target.id]);
		await rejects(claimRunnerDelivery(pool, shared.token, key), "runner_targets_required", 400);

		// The target endpoint takes a target out of a shared credential without revoking it for the others.
		await revokeTargetRunnerCredential(pool, owner, stripe.target.id);
		assert.equal(await claimRunnerDelivery(pool, shared.token, key, { targets: ["creem"] }), null);
		const replaced = await createTargetRunnerCredential(pool, owner, creem.target.id);
		await rejects(claimRunnerDelivery(pool, shared.token, key, { targets: ["creem"] }), "unauthenticated", 401);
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
		assert.equal(await claimRunnerDelivery(pool, legacyToken, key), null, "the legacy token keeps claiming without a key");
	});
});

test("MT08 Runner keys are validated, unique per project, and required once a credential serves several targets", async () => {
	await fixture(async ({ pool, scope }) => {
		const group = await createTargetGroup(pool, owner, { projectId: scope.project, name: "keys" });
		await rejects(addTarget(pool, owner, key, group.id, { kind: "runner", name: "bad", runnerKey: "Stripe" }), "invalid_input", 400);
		await rejects(
			addTarget(pool, owner, key, group.id, {
				kind: "http",
				name: "web",
				deliveryUrl: "https://example.test/hook",
				healthUrl: "https://example.test/health",
				runnerKey: "web",
			} as never),
			"invalid_target",
			400,
		);
		const stripe = await addTarget(pool, owner, key, group.id, { kind: "runner", name: "stripe", runnerKey: "stripe" });
		await rejects(addTarget(pool, owner, key, group.id, { kind: "runner", name: "copy", runnerKey: "stripe" }), "runner_key_conflict", 409);
		const otherGroup = await createTargetGroup(pool, owner, { projectId: scope.project, name: "keys-2" });
		await rejects(addTarget(pool, owner, key, otherGroup.id, { kind: "runner", name: "copy", runnerKey: "stripe" }), "runner_key_conflict", 409);

		const unkeyed = await addTarget(pool, owner, key, group.id, { kind: "runner", name: "unkeyed" });
		await rejects(createProjectRunnerCredential(pool, owner, scope.project, [stripe.id, unkeyed.id]), "runner_key_required", 409);
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [stripe.id]);
		await rejects(addRunnerCredentialTargets(pool, owner, credential.id, [unkeyed.id]), "runner_key_required", 409);
		const keyed = await updateTarget(pool, owner, key, unkeyed.id, { runnerKey: "creem" });
		assert.equal(keyed.runner?.key, "creem");
		await addRunnerCredentialTargets(pool, owner, credential.id, [unkeyed.id]);
		await rejects(updateTarget(pool, owner, key, unkeyed.id, { runnerKey: null }), "runner_key_required", 409);
		await rejects(updateTarget(pool, owner, key, unkeyed.id, { runnerKey: "stripe" }), "runner_key_conflict", 409);
		assert.equal((await updateTarget(pool, owner, key, unkeyed.id, { runnerKey: "creem_v2" })).runner?.key, "creem_v2");
		assert.equal((await updateTarget(pool, owner, key, unkeyed.id, { name: "renamed" })).runner?.key, "creem_v2", "an update without a key keeps it");

		const web = await addTarget(pool, owner, key, group.id, { name: "web", deliveryUrl: "https://example.test/hook", healthUrl: "https://example.test/health" });
		await rejects(createProjectRunnerCredential(pool, owner, scope.project, [web.id]), "invalid_target", 409);
		await rejects(updateTarget(pool, owner, key, web.id, { runnerKey: "web" }), "invalid_target", 400);
	});
});

test("MT09 presence follows the claimed keys only and lapses for a key the Runner drops", async () => {
	await fixture(async ({ pool, db, scope }) => {
		const stripe = await keyedRoute(pool, scope.project, "stripe");
		const creem = await keyedRoute(pool, scope.project, "creem");
		const credential = await createProjectRunnerCredential(pool, owner, scope.project, [stripe.target.id, creem.target.id]);
		await claimRunnerDelivery(pool, credential.token, key, { targets: ["stripe", "creem"] });
		await db.query("UPDATE payloadbay.target SET runner_seen_at=clock_timestamp()-make_interval(secs=>$1)", [runnerPresenceSeconds + 1]);
		// The Runner's local health check for creem failed, so it leaves creem out of its next claim.
		await claimRunnerDelivery(pool, credential.token, key, { targets: ["stripe"] });
		const state = Object.fromEntries((await targetsOf(pool, scope.project)).map((target) => [target.runner?.key, target]));
		assert.equal(state.stripe.runner?.state, "connected");
		assert.equal(state.creem.runner?.state, "disconnected");
	});
});

test("MT10 the claim and binding contracts and the OpenAPI reference describe the multi-target protocol", () => {
	assert.deepEqual(runnerClaim.parse({}), {});
	assert.deepEqual(runnerClaim.parse({ targets: ["stripe", "creem_v2"] }), { targets: ["stripe", "creem_v2"] });
	assert.equal(runnerClaim.safeParse({ targets: [] }).success, false);
	assert.equal(runnerClaim.safeParse({ targets: ["stripe", "stripe"] }).success, false);
	assert.equal(runnerClaim.safeParse({ targets: ["../etc"] }).success, false);
	assert.equal(runnerClaim.safeParse({ targets: ["stripe"], url: "http://localhost" }).success, false);
	assert.equal(runnerCredentialTargetsInput.safeParse({ targetIds: [] }).success, false);
	assert.equal(runnerTargetInput.safeParse({ kind: "runner", name: "a", runnerKey: "stripe" }).success, true);
	assert.equal(runnerTargetInput.safeParse({ kind: "runner", name: "a", runnerKey: "STRIPE" }).success, false);
	assert.equal(targetUpdateInput.safeParse({ runnerKey: null }).success, true);

	const document = openApiDocument() as { paths: Record<string, Record<string, { requestBody?: { required: boolean } }>> };
	assert.ok(document.paths["/api/v1/projects/{projectId}/runner-credentials"].post);
	assert.ok(document.paths["/api/v1/projects/{projectId}/runner-credentials"].get);
	assert.ok(document.paths["/api/v1/runner-credentials/{credentialId}"].delete);
	assert.ok(document.paths["/api/v1/runner-credentials/{credentialId}/targets"].post);
	assert.ok(document.paths["/api/v1/runner-credentials/{credentialId}/targets/{targetId}"].delete);
	assert.equal(document.paths["/api/v1/runner/claim"].post.requestBody?.required, false, "a single-target Runner may claim without a body");
});
