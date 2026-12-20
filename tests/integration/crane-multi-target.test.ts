import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import { authFixture, fixtureConfig } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { withTargetEnv } from "../helpers/target-env.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { craneCredentialTargetsInput } from "../../packages/contracts/src/crane.ts";
import { craneTargetInput, targetUpdateInput } from "../../packages/contracts/src/forwarding.ts";
import { openApiDocument } from "../../packages/contracts/src/openapi.ts";
import { receiveIngress } from "../../packages/domain/src/ingress.ts";
import { processEventTask } from "../../apps/worker/src/tasks/process-event.ts";
import { addTarget, createForwardEndpoint, createTargetGroup, listTargetGroups, probeDueTargets, updateTarget } from "../../packages/domain/src/forwarding.ts";
import { addCraneCredentialTargets, claimCraneDelivery, completeCraneDelivery, craneHeartbeatMs, cranePresenceRefreshSeconds, cranePresenceSeconds, createProjectCraneCredential, createTargetCraneCredential, getProjectCraneCredential, listProjectCraneCredentials, renameProjectCraneCredential, removeCraneCredentialTarget, revokeProjectCraneCredential, revokeTargetCraneCredential } from "../../packages/domain/src/crane.ts";
import { openCraneStream } from "../../packages/domain/src/crane-stream.ts";

const owner = { userId: "fixture-owner" };
const key = "fixture-encryption-key-32-characters";
const signature = "t=1733000000,v1=" + createHmac("sha256", "provider-secret").update("payload").digest("hex");

type Envelope = NonNullable<Awaited<ReturnType<typeof claimCraneDelivery>>>;

type Route = {
	status: number;
	delayMs?: number;
	down?: boolean;
	body?: string;
};

/**
 * A Crane as the agent works: one tunnel per token, every pushed request handled in its own task, each sent to the
 * local URL its envelope names. Local receivers are simulated in process, keyed by URL; what matters here is what Core
 * pushes down the stream.
 */
async function connectCrane(pool: Pool, token: string, routes: Record<string, Route>) {
	const controller = new AbortController();
	const reader = (await openCraneStream(pool, token, key, controller.signal)).getReader();
	const decoder = new TextDecoder();
	const delivered: { url: string; envelope: Envelope }[] = [];
	const handling: Promise<void>[] = [];

	const handle = async (envelope: Envelope) => {
		const url = envelope.url ?? "";
		const route = routes[url];
		const result = !route || route.down ? { networkError: "local_delivery_failed" as const } : { status: route.status, bodyBase64: Buffer.from(route.body ?? "").toString("base64"), contentType: "text/plain" };
		if (route?.delayMs) await new Promise((resolve) => setTimeout(resolve, route.delayMs));
		await completeCraneDelivery(pool, token, envelope.id, envelope.leaseToken, result).catch(() => {});
		delivered.push({ url, envelope });
	};

	const loop = (async () => {
		let buffered = "";
		for (;;) {
			const chunk = await reader.read().catch(() => ({ done: true as const, value: undefined }));
			if (chunk.done) return;
			buffered += decoder.decode(chunk.value, { stream: true });
			for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
				const line = JSON.parse(buffered.slice(0, end)) as { type: string } & Envelope;
				buffered = buffered.slice(end + 1);
				if (line.type === "http") handling.push(handle(line));
			}
		}
	})();
	const crane = {
		delivered,
		async stop() {
			controller.abort();
			await loop;
			await Promise.all(handling);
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
			await Promise.all(running.splice(0).map((crane) => crane.stop()));
		}
	});
}

/** A forwarding endpoint with its own group and one Crane target sending to `localUrl`, so each target is a separate route. */
async function localRoute(pool: Pool, projectId: string, name: string, extra: { healthIntervalSeconds?: number; deliveryTimeoutMs?: number; localUrl?: string | null } = {}) {
	const group = await createTargetGroup(pool, owner, { projectId, name: "group-" + name });
	const endpoint = await createForwardEndpoint(pool, owner, {
		projectId,
		name: "Route " + name,
		slug: "route-" + name,
		groupId: group.id,
	});
	const target = await addTarget(pool, owner, key, group.id, {
		kind: "crane",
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

/** Wait until the open stream's heartbeat has marked the target present, which happens within one heartbeat. */
async function untilPresent(pool: Pool, targetId: string) {
	for (let attempt = 0; attempt < 40; attempt += 1) {
		const { rows } = await pool.query<{ seen: boolean }>("SELECT runner_seen_at IS NOT NULL AS seen FROM payloadbay.target WHERE id=$1", [targetId]);

		if (rows[0]?.seen) return;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}

	assert.fail("the target was not marked present within two heartbeats");
}

const byName = async (pool: Pool, projectId: string) => Object.fromEntries((await targetsOf(pool, projectId)).map((target) => [target.name, target]));

test("MT01 one token delivers to three Crane targets in different groups, each to the local URL set on its target", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const creem = await localRoute(pool, scope.project, "creem");
		const stripe = await localRoute(pool, scope.project, "stripe");
		const eventsub = await localRoute(pool, scope.project, "eventsub");
		const credential = await createProjectCraneCredential(pool, owner, scope.project, [creem.target.id, stripe.target.id, eventsub.target.id]);
		assert.match(credential.token, /^pabc_[a-f0-9]{64}$/);
		assert.deepEqual(credential.targets.map((target) => target.deliveryUrl).sort(), [local("creem"), local("eventsub"), local("stripe")]);
		assert.equal((await db.query("SELECT target_id,project_id FROM payloadbay.runner_credential WHERE id=$1", [credential.id])).rows[0].project_id, scope.project);

		const crane = await connectCrane(pool, credential.token, { [local("creem")]: { status: 200 }, [local("stripe")]: { status: 200 }, [local("eventsub")]: { status: 200 } });
		for (const route of [creem, stripe, eventsub]) {
			await receive(pool, route.endpoint.ingressKey);
			assert.equal((await process(pool, config, route.endpoint.id)).state, "succeeded");
		}

		assert.deepEqual(
			crane.delivered.map((delivery) => delivery.url),
			[local("creem"), local("stripe"), local("eventsub")],
		);

		const listed = await listProjectCraneCredentials(pool, owner, scope.project);
		assert.equal(listed.credentials.length, 1);
		assert.equal(listed.credentials[0].targets.length, 3);
		assert.equal("token" in listed.credentials[0], false, "a token is only returned on creation");
		for (const target of await targetsOf(pool, scope.project)) {
			assert.equal(target.crane?.hasCredential, true);
			assert.equal(target.crane?.credentialId, credential.id);
			assert.equal(target.crane?.state, "connected");
		}
	});
});

test("MT02 a local URL changed in the dashboard applies to the next claim without touching the Crane", async () => {
	await fixture(async ({ pool, scope, config }) => {
		const stripe = await localRoute(pool, scope.project, "stripe");
		const credential = await createTargetCraneCredential(pool, owner, stripe.target.id);
		const moved = "http://payments:8080/stripe";
		const crane = await connectCrane(pool, credential.token, { [local("stripe")]: { status: 200 }, [moved]: { status: 200 } });

		await receive(pool, stripe.endpoint.ingressKey);
		assert.equal((await process(pool, config, stripe.endpoint.id)).state, "succeeded");
		assert.equal((await updateTarget(pool, owner, key, stripe.target.id, { deliveryUrl: moved })).deliveryUrl, moved);
		await receive(pool, stripe.endpoint.ingressKey);
		assert.equal((await process(pool, config, stripe.endpoint.id)).state, "succeeded");

		assert.deepEqual(
			crane.delivered.map((delivery) => delivery.url),
			[local("stripe"), moved],
		);
	});
});

test("MT03 a failing local route holds only its own target while the other targets keep delivering", async () => {
	await fixture(async ({ pool, scope, config }) => {
		const stripe = await localRoute(pool, scope.project, "stripe", { healthIntervalSeconds: 60 });
		const creem = await localRoute(pool, scope.project, "creem");
		const credential = await createProjectCraneCredential(pool, owner, scope.project, [stripe.target.id, creem.target.id]);
		const crane = await connectCrane(pool, credential.token, { [local("stripe")]: { status: 200, down: true }, [local("creem")]: { status: 200 } });

		await receive(pool, stripe.endpoint.ingressKey);
		assert.notEqual((await process(pool, config, stripe.endpoint.id)).state, "succeeded");
		await receive(pool, creem.endpoint.ingressKey);
		assert.equal((await process(pool, config, creem.endpoint.id)).state, "succeeded");

		const state = await byName(pool, scope.project);
		assert.equal(state.stripe.crane?.state, "delivery_failed");
		assert.equal(state.stripe.health.healthy, false);
		assert.equal(state.creem.crane?.state, "connected");
		assert.equal(state.creem.health.healthy, true);
		assert.ok(crane.delivered.some((delivery) => delivery.url === local("creem")));
	});
});

test("MT04 a slow route does not delay the others: while one lease is open, another claim gets the next delivery", async () => {
	await fixture(async ({ pool, scope, config }) => {
		const slow = await localRoute(pool, scope.project, "slow", { deliveryTimeoutMs: 5000 });
		const fast = await localRoute(pool, scope.project, "fast");
		const credential = await createProjectCraneCredential(pool, owner, scope.project, [slow.target.id, fast.target.id]);
		const crane = await connectCrane(pool, credential.token, { [local("slow")]: { status: 200, delayMs: 2500 }, [local("fast")]: { status: 200 } });

		await receive(pool, slow.endpoint.ingressKey);
		await receive(pool, fast.endpoint.ingressKey);
		const slowRun = process(pool, config, slow.endpoint.id);
		await new Promise((resolve) => setTimeout(resolve, 300));
		const started = performance.now();
		assert.equal((await process(pool, config, fast.endpoint.id)).state, "succeeded");
		assert.ok(performance.now() - started < 2000, "the fast target is delivered while the slow one still holds its lease");
		assert.equal((await slowRun).state, "succeeded");
		assert.deepEqual(
			crane.delivered.map((delivery) => delivery.url),
			[local("fast"), local("slow")],
		);
	});
});

test("MT05 a token cannot claim or acknowledge for targets it is not bound to, nor bind targets of another project", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const mine = await localRoute(pool, scope.project, "mine");
		const other = await localRoute(pool, scope.project, "other");
		const credential = await createProjectCraneCredential(pool, owner, scope.project, [mine.target.id]);
		const otherCredential = await createProjectCraneCredential(pool, owner, scope.project, [other.target.id]);

		// A delivery for `other`, claimed by its own Crane, is never handed to or acknowledged by the first token.
		const crane = await connectCrane(pool, otherCredential.token, { [local("other")]: { status: 200, delayMs: 800 } });
		await receive(pool, other.endpoint.ingressKey);
		const delivery = process(pool, config, other.endpoint.id);
		let envelope: { id: string } | undefined;
		for (let wait = 0; wait < 40 && !envelope; wait++) {
			await new Promise((resolve) => setTimeout(resolve, 50));
			envelope = (await db.query("SELECT id FROM payloadbay.runner_delivery WHERE lease_digest IS NOT NULL AND payload IS NOT NULL")).rows[0];
		}

		assert.ok(envelope, "the other Crane holds a lease");
		assert.equal(await claimCraneDelivery(pool, credential.token, key), null);
		await rejects(completeCraneDelivery(pool, credential.token, envelope.id, "a".repeat(64), { status: 200, bodyBase64: "", contentType: "" }), "stale_delivery", 409);
		assert.equal((await delivery).state, "succeeded");
		await crane.stop();

		// Another project's target cannot be bound: it is reported exactly like a missing target.
		const foreignProject = (await db.query("INSERT INTO payloadbay.project(workspace_id,name,slug,owner_user_id) VALUES($1,'Foreign','foreign','fixture-owner') RETURNING id", [scope.workspace])).rows[0].id;
		const foreign = await localRoute(pool, foreignProject, "foreign");
		await rejects(createProjectCraneCredential(pool, owner, scope.project, [mine.target.id, foreign.target.id]), "not_found", 404);
		await rejects(addCraneCredentialTargets(pool, owner, credential.id, [foreign.target.id]), "not_found", 404);

		// A target has at most one active credential.
		await rejects(addCraneCredentialTargets(pool, owner, credential.id, [other.target.id]), "crane_target_bound", 409);

		// A user without access cannot manage the project's credentials.
		await rejects(listProjectCraneCredentials(pool, { userId: "stranger" }, scope.project), "unauthenticated", 401);
	});
});

test("MT06 adding a target needs no new token, removing keeps the rest, and revoking stops every target", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const stripe = await localRoute(pool, scope.project, "stripe");
		const creem = await localRoute(pool, scope.project, "creem");
		const credential = await createProjectCraneCredential(pool, owner, scope.project, [stripe.target.id]);
		const digest = (await db.query("SELECT token_digest FROM payloadbay.runner_credential WHERE id=$1", [credential.id])).rows[0].token_digest;

		const added = await addCraneCredentialTargets(pool, owner, credential.id, [creem.target.id]);
		assert.deepEqual(added.targets.map((target) => target.name).sort(), ["creem", "stripe"]);
		assert.equal((await db.query("SELECT token_digest FROM payloadbay.runner_credential WHERE id=$1", [credential.id])).rows[0].token_digest, digest, "the token is unchanged");
		const crane = await connectCrane(pool, credential.token, { [local("creem")]: { status: 200 } });
		await receive(pool, creem.endpoint.ingressKey);
		assert.equal((await process(pool, config, creem.endpoint.id)).state, "succeeded", "the added target is served by the same Crane");
		await crane.stop();

		const removed = await removeCraneCredentialTarget(pool, owner, credential.id, stripe.target.id);
		assert.deepEqual(
			removed.targets.map((target) => target.name),
			["creem"],
		);
		assert.equal((await byName(pool, scope.project)).stripe.crane?.hasCredential, false);
		await rejects(removeCraneCredentialTarget(pool, owner, credential.id, creem.target.id), "crane_credential_last_target", 409);

		assert.deepEqual(await revokeProjectCraneCredential(pool, owner, credential.id), { revoked: true });
		await rejects(claimCraneDelivery(pool, credential.token, key), "unauthenticated", 401);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.runner_credential_target WHERE credential_id=$1", [credential.id])).rows[0].n, 0, "revoking frees the targets");
		await rejects(revokeProjectCraneCredential(pool, owner, credential.id), "not_found", 404);
		await createProjectCraneCredential(pool, owner, scope.project, [creem.target.id, stripe.target.id]);
	});
});

test("MT07 single-target Cranes keep working: a target without a local URL, the target endpoint, and the legacy credential backfill", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const group = await createTargetGroup(pool, owner, { projectId: scope.project, name: "legacy" });
		const endpoint = await createForwardEndpoint(pool, owner, {
			projectId: scope.project,
			name: "Legacy",
			slug: "legacy",
			groupId: group.id,
		});
		const target = await addTarget(pool, owner, key, group.id, { kind: "crane", name: "laptop" });
		assert.equal(target.deliveryUrl, null);
		const single = await createTargetCraneCredential(pool, owner, target.id);

		// Without a local URL the envelope has none, and the Crane uses its own PAYLOADBAY_CRANE_TARGET.
		let stopped = false;
		const loop = (async () => {
			while (!stopped) {
				const envelope = await claimCraneDelivery(pool, single.token, key);
				if (envelope) {
					assert.equal("url" in envelope, false);
					await completeCraneDelivery(pool, single.token, envelope.id, envelope.leaseToken, { status: 200, bodyBase64: "", contentType: "" });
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
		const shared = await createProjectCraneCredential(pool, owner, scope.project, [stripe.target.id, creem.target.id]);
		await revokeTargetCraneCredential(pool, owner, stripe.target.id);
		assert.equal(await claimCraneDelivery(pool, shared.token, key), null);
		const replaced = await createTargetCraneCredential(pool, owner, creem.target.id);
		await rejects(claimCraneDelivery(pool, shared.token, key), "unauthenticated", 401);
		assert.equal(await claimCraneDelivery(pool, replaced.token, key), null);

		// A credential written before bindings existed (target_id only) is moved into its project by the runtime backfill.
		await revokeTargetCraneCredential(pool, owner, target.id);
		const legacyToken = "pabc_" + "b".repeat(64);
		await db.query("INSERT INTO payloadbay.runner_credential(target_id,token_digest,created_by) VALUES($1,$2,'fixture-owner')", [target.id, createHash("sha256").update(legacyToken).digest("hex")]);
		const runtime = await readFile(new URL("../../packages/domain/sql/runtime.sql", import.meta.url), "utf8");
		const backfill = runtime.slice(runtime.indexOf("-- A Crane credential reaches its project's Crane targets"));
		await db.query(backfill);
		await db.query(backfill);
		const moved = (await db.query("SELECT id,target_id,project_id FROM payloadbay.runner_credential WHERE token_digest=$1", [createHash("sha256").update(legacyToken).digest("hex")])).rows[0];
		assert.equal(moved.target_id, null);
		assert.equal(moved.project_id, scope.project);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.runner_credential_target WHERE credential_id=$1 AND target_id=$2", [moved.id, target.id])).rows[0].n, 1);
		assert.equal(await claimCraneDelivery(pool, legacyToken, key), null, "the legacy token keeps claiming");
	});
});

test("MT08 local URLs are validated, may name private hosts, and are required once a Crane serves several targets", async () => {
	await fixture(async ({ pool, scope }) => {
		const group = await createTargetGroup(pool, owner, { projectId: scope.project, name: "urls" });
		await rejects(addTarget(pool, owner, key, group.id, { kind: "crane", name: "ftp", deliveryUrl: "ftp://app/hook" }), "invalid_target", 400);
		await rejects(addTarget(pool, owner, key, group.id, { kind: "crane", name: "creds", deliveryUrl: "http://user:secret@app/hook" }), "invalid_target", 400);
		await rejects(addTarget(pool, owner, key, group.id, { kind: "crane", name: "health", healthUrl: "http://app/health" } as never), "invalid_target", 400);
		for (const [name, url] of [
			["loopback", "http://localhost:3000/hook"],
			["lan", "http://10.0.0.5:8080/hook"],
			["compose", "http://app:3000/hook"],
		])
			assert.equal((await addTarget(pool, owner, key, group.id, { kind: "crane", name, deliveryUrl: url })).deliveryUrl, url);

		const withUrl = await addTarget(pool, owner, key, group.id, { kind: "crane", name: "stripe", deliveryUrl: local("stripe") });
		const without = await addTarget(pool, owner, key, group.id, { kind: "crane", name: "bare" });
		await rejects(createProjectCraneCredential(pool, owner, scope.project, [withUrl.id, without.id]), "crane_url_required", 409);
		const credential = await createProjectCraneCredential(pool, owner, scope.project, [withUrl.id]);
		await rejects(addCraneCredentialTargets(pool, owner, credential.id, [without.id]), "crane_url_required", 409);
		assert.equal((await updateTarget(pool, owner, key, without.id, { deliveryUrl: local("creem") })).deliveryUrl, local("creem"));
		await addCraneCredentialTargets(pool, owner, credential.id, [without.id]);
		await rejects(updateTarget(pool, owner, key, without.id, { deliveryUrl: null }), "crane_url_required", 409);
		assert.equal((await updateTarget(pool, owner, key, without.id, { name: "renamed" })).deliveryUrl, local("creem"), "an update without a URL keeps it");

		// A single-target Crane may drop its URL and fall back to its own PAYLOADBAY_CRANE_TARGET.
		const alone = await addTarget(pool, owner, key, group.id, { kind: "crane", name: "alone", deliveryUrl: local("alone") });
		await createTargetCraneCredential(pool, owner, alone.id);
		assert.equal((await updateTarget(pool, owner, key, alone.id, { deliveryUrl: null })).deliveryUrl, null);

		const web = await addTarget(pool, owner, key, group.id, { name: "web", deliveryUrl: "https://example.test/hook", healthUrl: "https://example.test/health" });
		await rejects(createProjectCraneCredential(pool, owner, scope.project, [web.id]), "invalid_target", 409);
		await rejects(updateTarget(pool, owner, key, web.id, { deliveryUrl: null }), "invalid_target", 400);
	});
});

test("MT09 a Crane target keeps only the status of a response, never its body", async () => {
	await fixture(async ({ pool, db, scope, config }) => {
		const admin = await localRoute(pool, scope.project, "admin");
		const credential = await createProjectCraneCredential(pool, owner, scope.project, [admin.target.id]);
		await connectCrane(pool, credential.token, { [local("admin")]: { status: 200, body: "internal secret" } });

		await receive(pool, admin.endpoint.ingressKey);
		assert.equal((await process(pool, config, admin.endpoint.id)).state, "succeeded");
		const attempt = (await db.query("SELECT a.status_code,a.response_body FROM payloadbay.delivery_attempt a JOIN payloadbay.execution x ON x.id=a.execution_id WHERE x.endpoint_id=$1", [admin.endpoint.id])).rows[0];
		assert.equal(attempt.status_code, 200);
		assert.equal(Buffer.from(attempt.response_body ?? []).length, 0, "the reported body is dropped");
	});
});

test("MT11 a binding added or removed while the tunnel is open applies from the next heartbeat", async () => {
	await fixture(async ({ pool, scope, config }) => {
		const stripe = await localRoute(pool, scope.project, "stripe");
		const creem = await localRoute(pool, scope.project, "creem");
		const credential = await createProjectCraneCredential(pool, owner, scope.project, [stripe.target.id]);
		const crane = await connectCrane(pool, credential.token, { [local("stripe")]: { status: 200 }, [local("creem")]: { status: 200 } });

		await addCraneCredentialTargets(pool, owner, credential.id, [creem.target.id]);
		// The open stream picks the new target up at its next heartbeat and marks it present.
		await untilPresent(pool, creem.target.id);
		await receive(pool, creem.endpoint.ingressKey);
		assert.equal((await process(pool, config, creem.endpoint.id)).state, "succeeded");
		assert.deepEqual(
			crane.delivered.map((delivery) => delivery.url),
			[local("creem")],
		);

		await removeCraneCredentialTarget(pool, owner, credential.id, stripe.target.id);
		await new Promise((resolve) => setTimeout(resolve, 5500));
		await receive(pool, creem.endpoint.ingressKey);
		assert.equal((await process(pool, config, creem.endpoint.id)).state, "succeeded");
		assert.equal(crane.delivered.length, 2, "the remaining target keeps delivering after the other was removed");
	});
});

test("MT12 a Crane target takes a private local URL while private targets are not allowed, and an HTTP target does not", async () => {
	await fixture(async ({ pool, scope }) => {
		const group = await createTargetGroup(pool, owner, { projectId: scope.project, name: "default-policy" });
		await withTargetEnv({ PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "", PAYLOADBAY_ALLOWED_TARGET_HOSTS: "" }, async () => {
			const crane = await addTarget(pool, owner, key, group.id, { kind: "crane", name: "laptop", deliveryUrl: "http://localhost:3000/webhooks" });
			assert.equal(crane.deliveryUrl, "http://localhost:3000/webhooks");
			for (const url of ["http://receiver:9000/a", "http://192.168.1.20:8080/hook", "http://127.0.0.1:3000/hook", "http://[::1]:3000/hook", "https://billing.internal/hook"]) {
				assert.equal((await updateTarget(pool, owner, key, crane.id, { deliveryUrl: url })).deliveryUrl, url);
			}

			// The Crane never connects to these, so they are refused when saved instead of failing on every delivery.
			for (const url of ["http://169.254.169.254/latest/meta-data", "http://[fe80::1]/hook", "http://metadata.google.internal/"]) {
				await rejects(addTarget(pool, owner, key, group.id, { kind: "crane", name: "metadata", deliveryUrl: url }), "invalid_target", 400);
				await rejects(updateTarget(pool, owner, key, crane.id, { deliveryUrl: url }), "invalid_target", 400);
			}

			assert.equal(await probeDueTargets(pool, key), 0, "the server never probes a Crane target");

			const web = await addTarget(pool, owner, key, group.id, { name: "web", deliveryUrl: "https://example.test/hook", healthUrl: "https://example.test/health" });
			for (const url of ["http://localhost:3000/webhooks", "http://receiver:9000/a"]) {
				await rejects(addTarget(pool, owner, key, group.id, { name: "private", deliveryUrl: url, healthUrl: "https://example.test/health" }), "invalid_target", 400);
				await rejects(updateTarget(pool, owner, key, web.id, { deliveryUrl: url }), "invalid_target", 400);
				await rejects(updateTarget(pool, owner, key, web.id, { healthUrl: url }), "invalid_target", 400);
			}
		});
	});
});

test("MT13 a tunnel closed while it is still opening starts no heartbeat", async () => {
	await fixture(async ({ pool, scope }) => {
		const quick = await localRoute(pool, scope.project, "quick");
		const credential = await createProjectCraneCredential(pool, owner, scope.project, [quick.target.id]);
		const started: ReturnType<typeof setInterval>[] = [];
		const cleared: unknown[] = [];
		const setIntervalOriginal = globalThis.setInterval;
		const clearIntervalOriginal = globalThis.clearInterval;
		globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
			const handle = setIntervalOriginal(...args);
			started.push(handle);

			return handle;
		}) as typeof setInterval;
		globalThis.clearInterval = ((handle?: Parameters<typeof clearInterval>[0]) => {
			cleared.push(handle);
			clearIntervalOriginal(handle);
		}) as typeof clearInterval;
		try {
			const controller = new AbortController();
			const reader = (await openCraneStream(pool, credential.token, key, controller.signal)).getReader();
			controller.abort();
			while (!(await reader.read()).done);
			await new Promise((resolve) => setTimeout(resolve, 300));
		} finally {
			globalThis.setInterval = setIntervalOriginal;
			globalThis.clearInterval = clearIntervalOriginal;
		}

		for (const handle of started) clearIntervalOriginal(handle);
		assert.deepEqual(
			started.filter((handle) => !cleared.includes(handle)),
			[],
			"every heartbeat that started was cleared",
		);
	});
});

test("MT10 the target and binding contracts and the OpenAPI reference describe the URL model", () => {
	assert.equal(craneCredentialTargetsInput.safeParse({ targetIds: [] }).success, false);
	assert.equal(craneTargetInput.safeParse({ kind: "crane", name: "a", deliveryUrl: "http://app:3000/hook" }).success, true);
	assert.equal(craneTargetInput.safeParse({ kind: "crane", name: "a" }).success, true);
	assert.equal(craneTargetInput.safeParse({ kind: "crane", name: "a", craneKey: "stripe" }).success, false);
	assert.equal(craneTargetInput.safeParse({ kind: "crane", name: "a", deliveryUrl: "not a url" }).success, false);
	assert.equal(targetUpdateInput.safeParse({ deliveryUrl: null }).success, true);

	const document = openApiDocument({ includeInternal: true }) as { paths: Record<string, Record<string, { requestBody?: { required: boolean } }>> };
	assert.ok(document.paths["/api/v1/projects/{projectId}/crane-credentials"].post);
	assert.ok(document.paths["/api/v1/projects/{projectId}/crane-credentials"].get);
	assert.ok(document.paths["/api/v1/crane-credentials/{credentialId}"].delete);
	assert.ok(document.paths["/api/v1/crane-credentials/{credentialId}/targets"].post);
	assert.ok(document.paths["/api/v1/crane-credentials/{credentialId}/targets/{targetId}"].delete);
	assert.equal(document.paths["/api/v1/crane/connect"].get.requestBody, undefined, "opening the tunnel has no body");
});

test("MT12 a Crane has a name, can be renamed and read, takes targets from another Crane with move, and reports when it was last seen", async () => {
	await fixture(async ({ pool, scope }) => {
		const laptop = await localRoute(pool, scope.project, "laptop-app");
		const server = await localRoute(pool, scope.project, "server-app");

		const first = await createProjectCraneCredential(pool, owner, scope.project, [laptop.target.id], { name: "  Laptop  " });
		assert.equal(first.name, "Laptop");
		assert.equal(first.state, "never_connected");
		assert.equal(first.lastSeenAt, null);
		assert.equal((await renameProjectCraneCredential(pool, owner, first.id, "Office")).name, "Office");
		await rejects(renameProjectCraneCredential(pool, owner, first.id, "   "), "invalid_input", 400);
		assert.equal((await getProjectCraneCredential(pool, owner, first.id)).name, "Office");

		const second = await createProjectCraneCredential(pool, owner, scope.project, [server.target.id], { name: "Server" });
		await rejects(addCraneCredentialTargets(pool, owner, second.id, [laptop.target.id]), "crane_target_bound", 409);
		const moved = await addCraneCredentialTargets(pool, owner, second.id, [laptop.target.id], { move: true });
		assert.deepEqual(moved.targets.map((target) => target.name).sort(), ["laptop-app", "server-app"]);
		await rejects(getProjectCraneCredential(pool, owner, first.id), "not_found", 404);

		await connectCrane(pool, second.token, { [local("laptop-app")]: { status: 200 }, [local("server-app")]: { status: 200 } });
		await untilPresent(pool, server.target.id);
		const seen = await getProjectCraneCredential(pool, owner, second.id);
		assert.equal(seen.state, "connected");
		assert.notEqual(seen.lastSeenAt, null);
		await rejects(getProjectCraneCredential(pool, { userId: "stranger" }, second.id), "unauthenticated", 401);
	});
});

test("MT14 presence is written at most once per refresh window, outside the request transaction, and concurrent calls of one Crane never deadlock", async () => {
	await fixture(async ({ pool, scope }) => {
		const route = await localRoute(pool, scope.project, "busy-app");
		const credential = await createProjectCraneCredential(pool, owner, scope.project, [route.target.id], { name: "Busy" });

		const seenAt = async () => (await pool.query<{ credential: Date | null; target: Date | null }>("SELECT c.last_seen_at AS credential,t.runner_seen_at AS target FROM payloadbay.runner_credential c,payloadbay.target t WHERE c.id=$1 AND t.id=$2", [credential.id, route.target.id])).rows[0];

		assert.equal(await claimCraneDelivery(pool, credential.token, key), null);
		const first = await seenAt();
		assert.ok(first.credential && first.target, "the first call records presence");

		assert.equal(await claimCraneDelivery(pool, credential.token, key), null);
		assert.deepEqual(await seenAt(), first, "a call inside the refresh window leaves both rows untouched");

		const stale = async () => {
			await pool.query("UPDATE payloadbay.runner_credential SET last_seen_at=clock_timestamp()-make_interval(secs=>$2) WHERE id=$1", [credential.id, cranePresenceRefreshSeconds + 1]);
			await pool.query("UPDATE payloadbay.target SET runner_seen_at=clock_timestamp()-make_interval(secs=>$2) WHERE id=$1", [route.target.id, cranePresenceRefreshSeconds + 1]);
		};

		await stale();
		const before = await seenAt();
		await claimCraneDelivery(pool, credential.token, key);
		const refreshed = await seenAt();
		assert.ok(refreshed.credential! > before.credential! && refreshed.target! > before.target!, "a call after the window refreshes both rows");
		assert.ok(cranePresenceRefreshSeconds * 1000 + craneHeartbeatMs < cranePresenceSeconds * 1000, "a beating Crane always reads connected");

		// The production deadlock: every call took the credential's share lock and then updated the same row in one transaction.
		await stale();
		const calls = await Promise.allSettled(Array.from({ length: 24 }, (_, index) => (index % 2 ? claimCraneDelivery(pool, credential.token, key) : completeCraneDelivery(pool, credential.token, "00000000-0000-0000-0000-000000000000", "a".repeat(64), { status: 200, bodyBase64: "", contentType: "text/plain" }))));
		for (const [index, call] of calls.entries()) {
			if (index % 2) assert.equal(call.status, "fulfilled", String(call.status === "rejected" && call.reason));
			else assert.ok(call.status === "rejected" && (call.reason as { code?: string }).code === "stale_delivery", "an unknown acknowledgement is stale, not a lock failure");
		}

		assert.equal((await getProjectCraneCredential(pool, owner, credential.id)).state, "connected");
	});
});
