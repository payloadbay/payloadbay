import test from "node:test";
import assert from "node:assert/strict";
import { nextFixture } from "../helpers/next-fixture.ts";
import { seedScope, seedEvent } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { createDestination } from "../../packages/domain/src/destinations.ts";
import { createToken } from "../../packages/domain/src/tokens.ts";
import { claimExecution } from "../../packages/domain/src/execution-lease.ts";
import { managedSend } from "../../packages/domain/src/delivery.ts";

async function protocolClient(server: string, target: string, token: string) {
	const authorization = "Bearer " + token;
	const claim = await fetch(server + "/api/v1/runner/claim", { method: "POST", headers: { authorization } });
	if (claim.status === 204) return { state: "idle" };
	assert.equal(claim.status, 200);
	const envelope = await claim.json();
	const local = await fetch(target, {
		method: envelope.method,
		headers: { ...envelope.headers, "x-payloadbay-delivery-id": envelope.idempotencyKey },
		body: ["GET", "HEAD"].includes(envelope.method) ? undefined : Buffer.from(envelope.bodyBase64, "base64"),
		redirect: "manual",
	});
	const result = { status: local.status, bodyBase64: Buffer.from(await local.arrayBuffer()).toString("base64"), contentType: local.headers.get("content-type") ?? "" };
	const completion = await fetch(server + "/api/v1/runner/deliveries/" + envelope.id + "/complete", { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify({ leaseToken: envelope.leaseToken, result }) });
	assert.equal(completion.status, 204);

	return { state: "reported" };
}

test("Runner real Next APIs deliver private bytes, reject ambient authority and revoke derived credentials", async () => {
	if (process.env.CI === "true") assert.ok(process.env.PAB_RUNNER_MODULE, "CI must exercise the pinned standalone Runner, not the inline protocol client");
	await nextFixture(async (f) => {
		const scope = await seedScope(f.db);
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		const key = await createToken(
			f.pool,
			{ userId: "fixture-owner" },
			{
				scope: { type: "project", id: scope.project },
				name: "Runner setup",
				permissions: ["destinations.configure", "payload.read"],
				expiresAt: new Date(Date.now() + 60000),
			},
		);
		const destination = await createDestination(f.pool, { userId: "fixture-owner" }, { projectId: scope.project, name: "Private receiver", url: "http://runner.invalid" });
		const setupPath = f.url + "/api/v1/destinations/" + destination.id + "/runner";
		const configured = await fetch(setupPath, { method: "POST", headers: { authorization: "Bearer " + key.secret } });
		assert.equal(configured.status, 200);
		assert.equal(configured.headers.get("cache-control"), "no-store");
		const credential = await configured.json();
		for (const authorization of ["", "Bearer " + key.secret, "Bearer pabr_" + "0".repeat(64)]) {
			assert.equal((await fetch(f.url + "/api/v1/runner/claim", { method: "POST", headers: { authorization } })).status, 401);
		}

		const http = (await f.db.query("SELECT http_config FROM payloadbay.destination WHERE id=$1", [destination.id])).rows[0].http_config;
		const publication = (
			await f.db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,destination_snapshot,dependency_digest,created_by) SELECT endpoint_id,ingress_revision_id,processing_revision_id,$1,'runner-http','fixture-owner' FROM payloadbay.publication WHERE id=$2 RETURNING id", [
				JSON.stringify({
					private: {
						id: destination.id,
						isDefault: true,
						name: "Private receiver",
						httpConfig: http,
					},
				}),
				scope.publication,
			])
		).rows[0].id;
		const eventId = await seedEvent(f.db, { endpoint: scope.endpoint, publication });
		const executionId = (await f.db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id) VALUES($1,$2,$3) RETURNING id", [eventId, scope.endpoint, publication])).rows[0].id;
		await claimExecution(f.pool, executionId, 1, "runner-http-worker");
		const sending = managedSend(
			f.pool,
			{
				executionId,
				endpointId: scope.endpoint,
				generation: 1,
				owner: "runner-http-worker",
			},
			"default",
			{ operationId: "private-api-send", body: Buffer.from([0, 255, 42]) },
			{ encryptionKey: "fixture-encryption-key-32-characters", timeoutMs: 10000 },
		);
		const external = process.env.PAB_RUNNER_MODULE ? await import(process.env.PAB_RUNNER_MODULE) : null;

		async function deliverPending() {
			for (let i = 0; i < 100; i++) {
				const outcome = external ? await external.runOnce(external.configuration({ PAYLOADBAY_URL: f.url, PAYLOADBAY_RUNNER_TARGET: f.httpUrl + "/delivery", PAYLOADBAY_RUNNER_TOKEN: credential.token })) : await protocolClient(f.url, f.httpUrl + "/delivery", credential.token);
				if (outcome.state === "reported") return;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}

			assert.fail("Runner did not report the pending delivery");
		}

		await deliverPending();
		assert.equal((await sending).ok, true);
		assert.equal((await (await fetch(f.httpUrl + "/receipts")).json())[0].body, Buffer.from([0, 255, 42]).toString("base64"));
		for (const method of ["GET", "HEAD"] as const) {
			const sendingMethod = managedSend(
				f.pool,
				{
					executionId,
					endpointId: scope.endpoint,
					generation: 1,
					owner: "runner-http-worker",
				},
				"default",
				{ operationId: "private-api-" + method, method, body: "" },
				{ encryptionKey: "fixture-encryption-key-32-characters", timeoutMs: 10000 },
			);
			await deliverPending();
			assert.equal((await sendingMethod).ok, true);
			const receipt = (await (await fetch(f.httpUrl + "/receipts")).json()).at(-1);
			assert.equal(receipt.method, method);
			assert.equal(receipt.body, "");
		}

		const headers = { authorization: "Bearer " + credential.token, "content-type": "application/json" };
		assert.equal((await fetch(f.url + "/api/v1/runner/deliveries/" + crypto.randomUUID() + "/complete", { method: "POST", headers, body: JSON.stringify({ leaseToken: "a".repeat(64), result: { networkError: "local_delivery_failed" } }) })).status, 409);
		await f.db.query("UPDATE payloadbay.api_token SET revoked_at=clock_timestamp() WHERE id=$1", [key.id]);
		assert.equal((await fetch(f.url + "/api/v1/runner/claim", { method: "POST", headers })).status, 401, "revoking the setup API key also revokes its derived Runner authority");
		const deleted = await fetch(setupPath, { method: "DELETE", headers: { authorization: "Bearer " + key.secret } });
		assert.equal(deleted.status, 401);
		const ownerKey = await createToken(
			f.pool,
			{ userId: "fixture-owner" },
			{
				scope: { type: "project", id: scope.project },
				name: "Revoke Runner",
				permissions: ["destinations.configure", "payload.read"],
				expiresAt: new Date(Date.now() + 60000),
			},
		);
		assert.equal((await fetch(setupPath, { method: "DELETE", headers: { authorization: "Bearer " + ownerKey.secret } })).status, 200);
	});
});

test("Runner target real Next APIs issue a target credential, show connectivity as health and revoke it", async () => {
	await nextFixture(async (f) => {
		const scope = await seedScope(f.db);
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		const key = await createToken(
			f.pool,
			{ userId: "fixture-owner" },
			{
				scope: { type: "project", id: scope.project },
				name: "Runner target setup",
				permissions: ["destinations.configure", "payload.read", "metadata.read"],
				expiresAt: new Date(Date.now() + 60000),
			},
		);
		const authorization = "Bearer " + key.secret;
		const json = { authorization, "content-type": "application/json" };
		const group = await (await fetch(f.url + "/api/v1/projects/" + scope.project + "/target-groups", { method: "POST", headers: json, body: JSON.stringify({ name: "private-apps" }) })).json();
		const created = await fetch(f.url + "/api/v1/target-groups/" + group.id + "/targets", { method: "POST", headers: json, body: JSON.stringify({ kind: "runner", name: "laptop" }) });
		assert.equal(created.status, 200);
		const target = await created.json();
		assert.equal(target.kind, "runner");
		assert.equal(target.runner.state, "never_connected");
		assert.equal((await fetch(f.url + "/api/v1/target-groups/" + group.id + "/targets", { method: "POST", headers: json, body: JSON.stringify({ kind: "runner", name: "bad", healthUrl: "http://127.0.0.1/health" }) })).status, 400);

		const setup = f.url + "/api/v1/targets/" + target.id + "/runner";
		const issued = await fetch(setup, { method: "POST", headers: { authorization } });
		assert.equal(issued.status, 200);
		assert.equal(issued.headers.get("cache-control"), "no-store");
		const credential = await issued.json();
		const runner = { authorization: "Bearer " + credential.token };
		assert.equal((await fetch(f.url + "/api/v1/runner/claim", { method: "POST", headers: runner })).status, 204, "an idle poll is the heartbeat");
		const listed = await (await fetch(f.url + "/api/v1/target-groups/" + group.id, { headers: { authorization } })).json();
		assert.equal(listed.targets[0].health.healthy, true);
		assert.equal(listed.targets[0].runner.state, "connected");

		assert.equal((await fetch(setup, { method: "DELETE", headers: { authorization } })).status, 200);
		assert.equal((await fetch(f.url + "/api/v1/runner/claim", { method: "POST", headers: runner })).status, 401);
	});
});

test("Runner targets real Next APIs: one credential for several targets with local URLs, provisioned with an API token", async () => {
	await nextFixture(async (f) => {
		const scope = await seedScope(f.db);
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		const key = await createToken(
			f.pool,
			{ userId: "fixture-owner" },
			{
				scope: { type: "project", id: scope.project },
				name: "Runner provisioning",
				permissions: ["destinations.configure", "payload.read", "metadata.read"],
				expiresAt: new Date(Date.now() + 60000),
			},
		);
		const authorization = "Bearer " + key.secret;
		const json = { authorization, "content-type": "application/json" };

		const post = (path: string, body: unknown) => fetch(f.url + "/api/v1" + path, { method: "POST", headers: json, body: JSON.stringify(body) });

		const targets: Record<string, { id: string; deliveryUrl: string | null }> = {};
		for (const name of ["creem", "stripe", "eventsub"]) {
			const group = await (await post("/projects/" + scope.project + "/target-groups", { name: "group-" + name })).json();
			const created = await post("/target-groups/" + group.id + "/targets", { kind: "runner", name, deliveryUrl: "http://app:3000/webhooks/" + name });
			assert.equal(created.status, 200);
			targets[name] = await created.json();
			assert.equal(targets[name].deliveryUrl, "http://app:3000/webhooks/" + name);
		}

		const bare = await (await post("/target-groups/" + (await (await post("/projects/" + scope.project + "/target-groups", { name: "bare" })).json()).id + "/targets", { kind: "runner", name: "bare" })).json();
		const refused = await post("/projects/" + scope.project + "/runner-credentials", { targetIds: [targets.creem.id, bare.id] });
		assert.equal(refused.status, 409);
		assert.equal((await refused.json()).error.code, "runner_url_required");

		const issued = await post("/projects/" + scope.project + "/runner-credentials", { targetIds: [targets.creem.id, targets.stripe.id] });
		assert.equal(issued.status, 200);
		assert.equal(issued.headers.get("cache-control"), "no-store");
		const credential = await issued.json();
		assert.match(credential.token, /^pabr_[a-f0-9]{64}$/);
		const runner = { authorization: "Bearer " + credential.token };

		const claim = () => fetch(f.url + "/api/v1/runner/claim", { method: "POST", headers: runner });

		await f.db.query("UPDATE payloadbay.target SET runner_seen_at=NULL");
		assert.equal((await claim()).status, 204);

		const seen = async () => Object.fromEntries((await f.db.query("SELECT name,runner_seen_at IS NOT NULL AS seen FROM payloadbay.target WHERE kind='runner'")).rows.map((row) => [row.name, row.seen]));

		assert.deepEqual(
			await seen(),
			{
				creem: true,
				stripe: true,
				eventsub: false,
				bare: false,
			},
			"a claim refreshes every bound target",
		);

		// The standalone Runner, when it reads local URLs from Core, needs no target variable at all.
		const external = process.env.PAB_RUNNER_MODULE ? await import(process.env.PAB_RUNNER_MODULE) : null;
		let urlConfig: { concurrency?: number } | undefined;
		try {
			urlConfig = external?.configuration({ PAYLOADBAY_URL: f.url, PAYLOADBAY_RUNNER_TOKEN: credential.token });
		} catch {
			urlConfig = undefined;
		}

		if (urlConfig?.concurrency) {
			await f.db.query("UPDATE payloadbay.target SET runner_seen_at=NULL");
			assert.equal((await external.runOnce(urlConfig, new AbortController().signal)).state, "idle");
			assert.deepEqual(await seen(), {
				creem: true,
				stripe: true,
				eventsub: false,
				bare: false,
			});
		}

		// Adding a target keeps the token; changing a local URL needs no Runner change.
		assert.equal((await post("/runner-credentials/" + credential.id + "/targets", { targetIds: [targets.eventsub.id] })).status, 200);
		const moved = await fetch(f.url + "/api/v1/targets/" + targets.eventsub.id, { method: "PATCH", headers: json, body: JSON.stringify({ deliveryUrl: "http://payments:8080/eventsub" }) });
		assert.equal((await moved.json()).deliveryUrl, "http://payments:8080/eventsub");
		const cleared = await fetch(f.url + "/api/v1/targets/" + targets.eventsub.id, { method: "PATCH", headers: json, body: JSON.stringify({ deliveryUrl: null }) });
		assert.equal(cleared.status, 409);
		const listed = await (await fetch(f.url + "/api/v1/projects/" + scope.project + "/runner-credentials", { headers: { authorization } })).json();
		assert.equal(listed.credentials.length, 1);
		assert.equal(listed.credentials[0].targets.length, 3);
		assert.equal(JSON.stringify(listed).includes("pabr_"), false);

		assert.equal((await fetch(f.url + "/api/v1/runner-credentials/" + credential.id + "/targets/" + targets.creem.id, { method: "DELETE", headers: { authorization } })).status, 200);
		assert.equal((await fetch(f.url + "/api/v1/runner-credentials/" + credential.id, { method: "DELETE", headers: { authorization } })).status, 200);
		assert.equal((await claim()).status, 401);

		// The released Runner's claim still works for a single-target credential.
		const single = await (await fetch(f.url + "/api/v1/targets/" + targets.creem.id + "/runner", { method: "POST", headers: { authorization } })).json();
		assert.equal((await fetch(f.url + "/api/v1/runner/claim", { method: "POST", headers: { authorization: "Bearer " + single.token } })).status, 204);
	});
});
