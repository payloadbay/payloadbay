import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { nextFixture } from "../helpers/next-fixture.ts";
import { seedScope, seedEvent } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { createDestination } from "../../packages/domain/src/destinations.ts";
import { createToken } from "../../packages/domain/src/tokens.ts";
import { claimExecution } from "../../packages/domain/src/execution-lease.ts";
import { managedSend, runDelivery } from "../../packages/domain/src/delivery.ts";

/** Open the tunnel and return a reader of its NDJSON lines; the first line is checked to be the hello. */
async function openTunnel(server: string, token: string, signal: AbortSignal) {
	const response = await fetch(server + "/api/v1/crane/connect", { headers: { authorization: "Bearer " + token }, signal });
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("content-type"), "application/x-ndjson");
	const reader = response.body!.getReader();
	const decoder = new TextDecoder();
	let buffered = "";

	const next = async (): Promise<Record<string, unknown> | null> => {
		for (;;) {
			const end = buffered.indexOf("\n");
			if (end >= 0) {
				const line = buffered.slice(0, end);
				buffered = buffered.slice(end + 1);

				return JSON.parse(line);
			}

			const chunk = await reader.read().catch(() => ({ done: true as const, value: undefined }));
			if (chunk.done) return null;
			buffered += decoder.decode(chunk.value, { stream: true });
		}
	};

	assert.equal((await next())?.type, "hello");

	return next;
}

/**
 * Run a Crane against the real Next APIs until stopped: the pinned standalone binary when PAB_CRANE_BINARY is set
 * (CI), otherwise an inline client that speaks the same tunnel protocol.
 */
async function startCrane(server: string, target: string, token: string) {
	if (process.env.PAB_CRANE_BINARY) {
		const child = spawn(process.env.PAB_CRANE_BINARY, [], {
			env: {
				PATH: process.env.PATH,
				PAYLOADBAY_URL: server,
				PAYLOADBAY_CRANE_TARGET: target,
				PAYLOADBAY_CRANE_TOKEN: token,
				PAYLOADBAY_CRANE_GRACE_MS: "2000",
			},
			stdio: ["ignore", "pipe", "pipe"],
		});
		let output = "";
		child.stdout.on("data", (chunk) => (output += chunk));
		child.stderr.on("data", (chunk) => (output += chunk));
		const exited = once(child, "exit");

		return async () => {
			child.kill("SIGTERM");
			const [code] = await exited;
			assert.equal(code, 0, output);
			assert.equal(output.includes(token), false, "the Crane never logs its credential");
		};
	}

	const controller = new AbortController();
	const next = await openTunnel(server, token, controller.signal);
	const authorization = "Bearer " + token;
	const loop = (async () => {
		for (let line = await next(); line; line = await next()) {
			if (line.type !== "http") continue;
			const envelope = line as {
				id: string;
				method: string;
				headers: Record<string, string>;
				bodyBase64: string;
				idempotencyKey: string;
				leaseToken: string;
			};
			const local = await fetch(target, {
				method: envelope.method,
				headers: { ...envelope.headers, "x-payloadbay-delivery-id": envelope.idempotencyKey },
				body: ["GET", "HEAD"].includes(envelope.method) ? undefined : Buffer.from(envelope.bodyBase64, "base64"),
				redirect: "manual",
			});
			const result = { status: local.status, bodyBase64: Buffer.from(await local.arrayBuffer()).toString("base64"), contentType: local.headers.get("content-type") ?? "" };
			const completion = await fetch(server + "/api/v1/crane/deliveries/" + envelope.id + "/complete", { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify({ leaseToken: envelope.leaseToken, result }) });
			assert.equal(completion.status, 204);
		}
	})();

	return async () => {
		controller.abort();
		await loop;
	};
}

test("Crane real Next APIs deliver private bytes, reject ambient authority and revoke derived credentials", async () => {
	if (process.env.CI === "true") assert.ok(process.env.PAB_CRANE_BINARY, "CI must exercise the pinned standalone Crane, not the inline protocol client");
	await nextFixture(async (f) => {
		const scope = await seedScope(f.db);
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		const key = await createToken(
			f.pool,
			{ userId: "fixture-owner" },
			{
				scope: { type: "project", id: scope.project },
				name: "Crane setup",
				permissions: ["destinations.configure", "payload.read"],
				expiresAt: new Date(Date.now() + 60000),
			},
		);
		const destination = await createDestination(f.pool, { userId: "fixture-owner" }, { projectId: scope.project, name: "Private receiver", url: "http://crane.invalid" });
		const setupPath = f.url + "/api/v1/destinations/" + destination.id + "/crane";
		const configured = await fetch(setupPath, { method: "POST", headers: { authorization: "Bearer " + key.secret } });
		assert.equal(configured.status, 200);
		assert.equal(configured.headers.get("cache-control"), "no-store");
		const credential = await configured.json();
		for (const authorization of ["", "Bearer " + key.secret, "Bearer pabc_" + "0".repeat(64)]) {
			assert.equal((await fetch(f.url + "/api/v1/crane/connect", { headers: { authorization } })).status, 401);
		}

		const http = (await f.db.query("SELECT http_config FROM payloadbay.destination WHERE id=$1", [destination.id])).rows[0].http_config;
		const publication = (
			await f.db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,destination_snapshot,dependency_digest,created_by) SELECT endpoint_id,ingress_revision_id,processing_revision_id,$1,'crane-http','fixture-owner' FROM payloadbay.publication WHERE id=$2 RETURNING id", [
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
		await claimExecution(f.pool, executionId, 1, "crane-http-worker");
		const authority = {
			executionId,
			endpointId: scope.endpoint,
			generation: 1,
			owner: "crane-http-worker",
		};
		const encryptionKey = "fixture-encryption-key-32-characters";

		/** Accept a send and run its delivery, as the broker and the delivery job do. */
		async function start(input: Parameters<typeof managedSend>[3]) {
			const accepted = await managedSend(f.pool, authority, "default", input, { encryptionKey });

			return runDelivery(f.pool, accepted.deliveryId, { encryptionKey, timeoutMs: 10000 });
		}

		const sending = start({ operationId: "private-api-send", body: Buffer.from([0, 255, 42]) });
		const stopCrane = await startCrane(f.url, f.httpUrl + "/delivery", credential.token);
		try {
			assert.equal((await sending)?.state, "succeeded");
			assert.equal((await (await fetch(f.httpUrl + "/receipts")).json())[0].body, Buffer.from([0, 255, 42]).toString("base64"));
			for (const method of ["GET", "HEAD"] as const) {
				assert.equal((await start({ operationId: "private-api-" + method, method, body: "" }))?.state, "succeeded");
				const receipt = (await (await fetch(f.httpUrl + "/receipts")).json()).at(-1);
				assert.equal(receipt.method, method);
				assert.equal(receipt.body, "");
			}
		} finally {
			await stopCrane();
		}

		const headers = { authorization: "Bearer " + credential.token, "content-type": "application/json" };
		assert.equal((await fetch(f.url + "/api/v1/crane/deliveries/" + crypto.randomUUID() + "/complete", { method: "POST", headers, body: JSON.stringify({ leaseToken: "a".repeat(64), result: { networkError: "local_delivery_failed" } }) })).status, 409);
		await f.db.query("UPDATE payloadbay.api_token SET revoked_at=clock_timestamp() WHERE id=$1", [key.id]);
		assert.equal((await fetch(f.url + "/api/v1/crane/connect", { headers })).status, 401, "revoking the setup API key also revokes its derived Crane authority");
		const deleted = await fetch(setupPath, { method: "DELETE", headers: { authorization: "Bearer " + key.secret } });
		assert.equal(deleted.status, 401);
		const ownerKey = await createToken(
			f.pool,
			{ userId: "fixture-owner" },
			{
				scope: { type: "project", id: scope.project },
				name: "Revoke Crane",
				permissions: ["destinations.configure", "payload.read"],
				expiresAt: new Date(Date.now() + 60000),
			},
		);
		assert.equal((await fetch(setupPath, { method: "DELETE", headers: { authorization: "Bearer " + ownerKey.secret } })).status, 200);
	});
});

test("Crane target real Next APIs issue a target credential, show connectivity as health and revoke it", async () => {
	await nextFixture(async (f) => {
		const scope = await seedScope(f.db);
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		const key = await createToken(
			f.pool,
			{ userId: "fixture-owner" },
			{
				scope: { type: "project", id: scope.project },
				name: "Crane target setup",
				permissions: ["destinations.configure", "payload.read", "metadata.read"],
				expiresAt: new Date(Date.now() + 60000),
			},
		);
		const authorization = "Bearer " + key.secret;
		const json = { authorization, "content-type": "application/json" };
		const group = await (await fetch(f.url + "/api/v1/projects/" + scope.project + "/target-groups", { method: "POST", headers: json, body: JSON.stringify({ name: "private-apps" }) })).json();
		const created = await fetch(f.url + "/api/v1/target-groups/" + group.id + "/targets", { method: "POST", headers: json, body: JSON.stringify({ kind: "crane", name: "laptop" }) });
		assert.equal(created.status, 200);
		const target = await created.json();
		assert.equal(target.kind, "crane");
		assert.equal(target.crane.state, "never_connected");
		assert.equal((await fetch(f.url + "/api/v1/target-groups/" + group.id + "/targets", { method: "POST", headers: json, body: JSON.stringify({ kind: "crane", name: "bad", healthUrl: "http://127.0.0.1/health" }) })).status, 400);

		const setup = f.url + "/api/v1/targets/" + target.id + "/crane";
		const issued = await fetch(setup, { method: "POST", headers: { authorization } });
		assert.equal(issued.status, 200);
		assert.equal(issued.headers.get("cache-control"), "no-store");
		const credential = await issued.json();
		const crane = { authorization: "Bearer " + credential.token };
		const tunnel = new AbortController();
		await openTunnel(f.url, credential.token, tunnel.signal);
		const listed = await (await fetch(f.url + "/api/v1/target-groups/" + group.id, { headers: { authorization } })).json();
		assert.equal(listed.targets[0].health.healthy, true);
		assert.equal(listed.targets[0].crane.state, "connected");

		tunnel.abort();
		assert.equal((await fetch(setup, { method: "DELETE", headers: { authorization } })).status, 200);
		assert.equal((await fetch(f.url + "/api/v1/crane/connect", { headers: crane })).status, 401);
	});
});

test("Crane targets real Next APIs: one credential for several targets with local URLs, provisioned with an API token", async () => {
	await nextFixture(async (f) => {
		const scope = await seedScope(f.db);
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		const key = await createToken(
			f.pool,
			{ userId: "fixture-owner" },
			{
				scope: { type: "project", id: scope.project },
				name: "Crane provisioning",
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
			const created = await post("/target-groups/" + group.id + "/targets", { kind: "crane", name, deliveryUrl: "http://app:3000/webhooks/" + name });
			assert.equal(created.status, 200);
			targets[name] = await created.json();
			assert.equal(targets[name].deliveryUrl, "http://app:3000/webhooks/" + name);
		}

		const bare = await (await post("/target-groups/" + (await (await post("/projects/" + scope.project + "/target-groups", { name: "bare" })).json()).id + "/targets", { kind: "crane", name: "bare" })).json();
		const refused = await post("/projects/" + scope.project + "/crane-credentials", { targetIds: [targets.creem.id, bare.id] });
		assert.equal(refused.status, 409);
		assert.equal((await refused.json()).error.code, "crane_url_required");

		const issued = await post("/projects/" + scope.project + "/crane-credentials", { targetIds: [targets.creem.id, targets.stripe.id] });
		assert.equal(issued.status, 200);
		assert.equal(issued.headers.get("cache-control"), "no-store");
		const credential = await issued.json();
		assert.match(credential.token, /^pabc_[a-f0-9]{64}$/);

		const seen = async () => Object.fromEntries((await f.db.query("SELECT name,runner_seen_at IS NOT NULL AS seen FROM payloadbay.target WHERE kind='crane'")).rows.map((row) => [row.name, row.seen]));

		await f.db.query("UPDATE payloadbay.target SET runner_seen_at=NULL");
		const tunnel = new AbortController();
		await openTunnel(f.url, credential.token, tunnel.signal);
		assert.deepEqual(
			await seen(),
			{
				creem: true,
				stripe: true,
				eventsub: false,
				bare: false,
			},
			"opening the tunnel refreshes every bound target",
		);
		tunnel.abort();

		// Adding a target keeps the token; changing a local URL needs no Crane change.
		assert.equal((await post("/crane-credentials/" + credential.id + "/targets", { targetIds: [targets.eventsub.id] })).status, 200);
		const moved = await fetch(f.url + "/api/v1/targets/" + targets.eventsub.id, { method: "PATCH", headers: json, body: JSON.stringify({ deliveryUrl: "http://payments:8080/eventsub" }) });
		assert.equal((await moved.json()).deliveryUrl, "http://payments:8080/eventsub");
		const cleared = await fetch(f.url + "/api/v1/targets/" + targets.eventsub.id, { method: "PATCH", headers: json, body: JSON.stringify({ deliveryUrl: null }) });
		assert.equal(cleared.status, 409);
		const listed = await (await fetch(f.url + "/api/v1/projects/" + scope.project + "/crane-credentials", { headers: { authorization } })).json();
		assert.equal(listed.credentials.length, 1);
		assert.equal(listed.credentials[0].targets.length, 3);
		assert.equal(JSON.stringify(listed).includes("pabc_"), false);

		assert.equal((await fetch(f.url + "/api/v1/crane-credentials/" + credential.id + "/targets/" + targets.creem.id, { method: "DELETE", headers: { authorization } })).status, 200);
		assert.equal((await fetch(f.url + "/api/v1/crane-credentials/" + credential.id, { method: "DELETE", headers: { authorization } })).status, 200);
		assert.equal((await fetch(f.url + "/api/v1/crane/connect", { headers: { authorization: "Bearer " + credential.token } })).status, 401);

		// The released target can still get a single-target credential of its own.
		const single = await (await fetch(f.url + "/api/v1/targets/" + targets.creem.id + "/crane", { method: "POST", headers: { authorization } })).json();
		const again = new AbortController();
		await openTunnel(f.url, single.token, again.signal);
		again.abort();
	});
});
