import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { authFixture } from "../helpers/auth-fixtures.ts";
import { seedReceiver, seedScope } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { defaultFlow, type FlowDefinition } from "../../packages/contracts/src/flow.ts";
import { compileFlow } from "../../packages/script-sdk/src/flow/compiler.ts";

const at = { x: 0, y: 0 };

const owner = { userId: "fixture-owner" };

async function flowFixture(run: (f: Parameters<Parameters<typeof authFixture>[0]>[0] & { scope: Awaited<ReturnType<typeof seedScope>>; receiver: Awaited<ReturnType<typeof seedReceiver>> }) => Promise<void>) {
	await authFixture(async (f) => {
		const scope = await seedScope(f.db);
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','instance',$1,'owner',$2)", [scope.installation, permissions]);
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		const receiver = await seedReceiver(f.db, scope);
		try {
			await run({ ...f, scope, receiver });
		} finally {
			await receiver.close();
		}
	});
}

/** A flow that verifies Twitch signatures, tags charge events and ignores the rest. */
function twitchFlow(): FlowDefinition {
	return {
		version: 1,
		nodes: [
			{
				id: "webhook",
				type: "webhook",
				lane: "ingress",
				position: at,
				methods: ["POST"],
			},
			{
				id: "verify",
				type: "verify",
				lane: "ingress",
				position: at,
				provider: "twitch",
				secret: "TWITCH_WEBHOOK_SECRET",
			},
			{
				id: "accept",
				type: "respond",
				lane: "ingress",
				position: at,
				action: "accept",
				response: { status: 204, body: "", contentType: "text/plain" },
				metadata: { source: "twitch" },
			},
			{
				id: "event",
				type: "event",
				lane: "processing",
				position: at,
			},
			{
				id: "deliver",
				type: "deliver",
				lane: "processing",
				position: at,
			},
		],
		edges: [
			{ from: "webhook", port: "next", to: "verify" },
			{ from: "verify", port: "verified", to: "accept" },
			{ from: "event", port: "next", to: "deliver" },
		],
	};
}

test("FI1 a route without a saved flow shows its scripts as Script file steps, or the built-in flow when they are empty", async () => {
	const { getFlow } = await import("../../packages/domain/src/flow.ts");
	await flowFixture(async ({ pool, db, scope }) => {
		await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body) VALUES($1,'ingress',$2),($1,'processing','')", [scope.endpoint, 'return ctx.respondOnly({status:200,body:"pong"});']);
		const converted = await getFlow(pool, owner, scope.endpoint);
		assert.equal(converted.version, 0);
		assert.equal(converted.converted, true);
		assert.deepEqual(converted.problems, []);
		assert.deepEqual(
			converted.definition.nodes.map((node) => node.type),
			["webhook", "script", "event", "deliver"],
		);
		assert.equal(converted.compiled?.ingress.body, 'return ctx.respondOnly({status:200,body:"pong"});');
		assert.equal(converted.compiled?.processing.native, true, "an empty processing script on a group route stays built in");
		assert.deepEqual(converted.drafts.ingress, { version: 1, sharedBindings: {}, secretBindings: {} });

		await db.query("UPDATE payloadbay.draft SET body='' WHERE endpoint_id=$1", [scope.endpoint]);
		const empty = await getFlow(pool, owner, scope.endpoint);
		assert.deepEqual(empty.definition, defaultFlow());
		assert.equal(empty.compiled?.ingress.native, true);
	});
});

test("FI2 saving a complete flow writes both stage drafts and keeps their secret bindings; scripts then change only through the flow", async () => {
	const { getFlow, saveFlow } = await import("../../packages/domain/src/flow.ts");
	const { saveDraft } = await import("../../packages/domain/src/publication.ts");
	await flowFixture(async ({ pool, db, scope }) => {
		await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body,secret_bindings) VALUES($1,'ingress','',$2),($1,'processing','','{}')", [scope.endpoint, JSON.stringify({ TWITCH_WEBHOOK_SECRET: "00000000-0000-4000-8000-000000000009" })]);
		const flow = twitchFlow();
		const saved = await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: flow, expectedVersion: 0 });
		assert.equal(saved.version, 1);
		assert.deepEqual(saved.problems, []);
		const expected = compileFlow(flow);
		const drafts = (await db.query("SELECT stage,body,version,secret_bindings,shared_bindings FROM payloadbay.draft WHERE endpoint_id=$1 ORDER BY stage", [scope.endpoint])).rows;
		assert.equal(drafts[0].body, expected.ingress.body);
		assert.equal(drafts[0].version, 2);
		assert.deepEqual(drafts[0].secret_bindings, { TWITCH_WEBHOOK_SECRET: "00000000-0000-4000-8000-000000000009" }, "the Secrets page's bindings survive a flow save");
		assert.equal(drafts[1].body, "", "the built-in processing lane leaves the draft empty");
		assert.equal(drafts[1].version, 1, "an unchanged draft keeps its version");
		assert.deepEqual(saved.drafts, { ingress: { version: 2, sharedBindings: {}, secretBindings: { TWITCH_WEBHOOK_SECRET: "00000000-0000-4000-8000-000000000009" } }, processing: { version: 1, sharedBindings: {}, secretBindings: {} } });

		const read = await getFlow(pool, owner, scope.endpoint);
		assert.equal(read.version, 1);
		assert.equal(read.converted, false);
		assert.deepEqual(read.definition, flow);

		await assert.rejects(saveFlow(pool, owner, { endpointId: scope.endpoint, definition: flow, expectedVersion: 0 }), { code: "version_conflict" });
		await assert.rejects(saveFlow(pool, owner, { endpointId: scope.endpoint, definition: { version: 1, nodes: [], edges: [] }, expectedVersion: 1 }), { code: "invalid_flow" });
		await assert.rejects(
			saveDraft(pool, owner, {
				endpointId: scope.endpoint,
				stage: "ingress",
				body: "return ctx.reject({status:403,body:'no'});",
				expectedVersion: 2,
			}),
			{ code: "flow_managed" },
		);
		// The Secrets page saves bindings through the drafts; with the body unchanged that still works on a flow-managed route.
		const rebound = await saveDraft(pool, owner, {
			endpointId: scope.endpoint,
			stage: "ingress",
			body: drafts[0].body,
			secretBindings: {},
			expectedVersion: 2,
		});
		assert.equal(rebound.version, 3);
		assert.deepEqual(rebound.secret_bindings, {});

		// Work in progress is saved, but the scripts stay as they were until the flow is complete again.
		const incomplete = structuredClone(flow);
		incomplete.edges.splice(1, 1);
		const partial = await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: incomplete, expectedVersion: 1 });
		assert.equal(partial.version, 2);
		assert.equal(partial.compiled, null);
		assert.deepEqual(
			partial.problems.map((problem) => problem.nodeId),
			["verify", "accept"],
		);
		assert.equal((await db.query("SELECT body FROM payloadbay.draft WHERE endpoint_id=$1 AND stage='ingress'", [scope.endpoint])).rows[0].body, expected.ingress.body);
	});
});

test("FI3 publishing records the flow, refuses an incomplete one and runs the generated ingress for real requests", async () => {
	const { saveFlow } = await import("../../packages/domain/src/flow.ts");
	const { publish } = await import("../../packages/domain/src/publication.ts");
	const { compile } = await import("../../apps/executor/src/compiler.ts");
	const { execute } = await import("../../apps/executor/src/supervisor.ts");
	const { receiveIngress } = await import("../../packages/domain/src/ingress.ts");
	const { createSecret } = await import("../../packages/domain/src/secrets.ts");
	await flowFixture(async ({ pool, db, scope }) => {
		await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body) VALUES($1,'ingress',''),($1,'processing','')", [scope.endpoint]);
		const secret = await createSecret(pool, owner, { scope: { type: "project", id: scope.project }, name: "TWITCH_WEBHOOK_SECRET", value: "fixture-twitch-secret" }, "fixture-key");
		await db.query("UPDATE payloadbay.draft SET secret_bindings=$2::jsonb WHERE endpoint_id=$1 AND stage='ingress'", [scope.endpoint, JSON.stringify({ TWITCH_WEBHOOK_SECRET: secret.id })]);

		const incomplete = twitchFlow();
		incomplete.edges.splice(1, 1);
		await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: incomplete, expectedVersion: 0 });
		await assert.rejects(
			publish(pool, owner, {
				endpointId: scope.endpoint,
				expectedVersion: 1,
				draftVersions: { ingress: 1, processing: 1 },
				compile,
			}),
			(error: Error & { code?: string; details?: { problems?: unknown[] } }) => {
				assert.equal(error.code, "flow_invalid");
				assert.equal(error.details?.problems?.length, 2);

				return true;
			},
		);

		const saved = await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: twitchFlow(), expectedVersion: 1 });
		const published = await publish(pool, owner, {
			endpointId: scope.endpoint,
			expectedVersion: 1,
			draftVersions: { ingress: saved.drafts.ingress.version, processing: saved.drafts.processing.version },
			compile,
		});
		const row = (await db.query("SELECT p.flow_definition,p.shared_versions,s.sdk_version AS processing_sdk FROM payloadbay.publication p JOIN payloadbay.stage_revision s ON s.id=p.processing_revision_id WHERE p.id=$1", [published.id])).rows[0];
		assert.deepEqual(row.flow_definition, twitchFlow());
		assert.equal(row.processing_sdk, "native");
		assert.deepEqual(row.shared_versions.ingress.secrets, { TWITCH_WEBHOOK_SECRET: secret.id });

		const key = (await db.query("SELECT ingress_key FROM payloadbay.endpoint WHERE id=$1", [scope.endpoint])).rows[0].ingress_key;
		const time = new Date().toISOString();
		const body = new TextEncoder().encode('{"subscription":{"type":"channel.follow"}}');

		const headers = (signature: string) => ({
			"content-type": "application/json",
			"twitch-eventsub-message-id": "m-1",
			"twitch-eventsub-message-timestamp": time,
			"twitch-eventsub-message-type": "notification",
			"twitch-eventsub-message-signature": signature,
		});

		const valid =
			"sha256=" +
			createHmac("sha256", "fixture-twitch-secret")
				.update("m-1" + time)
				.update(body)
				.digest("hex");
		const accepted = await receiveIngress(
			pool,
			{
				key,
				body,
				headers: headers(valid),
				method: "POST",
				url: "https://fixture.test/i/" + key,
			},
			{ encryptionKey: "fixture-key", run: execute, deadlineMs: 10000 },
		);
		assert.equal(accepted.status, 204);
		const event = (await db.query("SELECT metadata,ingress_outcome FROM payloadbay.event WHERE endpoint_id=$1", [scope.endpoint])).rows[0];
		assert.deepEqual(event.metadata, { source: "twitch" });
		assert.equal(event.ingress_outcome, "accept");
		const forged = await receiveIngress(
			pool,
			{
				key,
				body,
				headers: headers("sha256=" + "0".repeat(64)),
				method: "POST",
				url: "https://fixture.test/i/" + key,
			},
			{ encryptionKey: "fixture-key", run: execute, deadlineMs: 10000 },
		);
		assert.equal(forged.status, 401);
		const wrongMethod = await receiveIngress(
			pool,
			{
				key,
				body,
				headers: headers(valid),
				method: "GET",
				url: "https://fixture.test/i/" + key,
			},
			{ encryptionKey: "fixture-key", run: execute, deadlineMs: 10000 },
		);
		assert.equal(wrongMethod.status, 405);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.event WHERE endpoint_id=$1 AND ingress_outcome='accept'", [scope.endpoint])).rows[0].n, 1);
	});
});

test("FI4 reading a flow needs code.read, saving needs code.edit, and deleting the route removes it", async () => {
	const { getFlow, saveFlow } = await import("../../packages/domain/src/flow.ts");
	const { createEndpoint, deleteEndpoint } = await import("../../packages/domain/src/endpoints.ts");
	await flowFixture(async ({ pool, db, scope, receiver }) => {
		await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body) VALUES($1,'ingress',''),($1,'processing','')", [scope.endpoint]);
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'viewer'),($1,'reader')", [scope.installation]);
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('viewer','project',$1,'viewer',ARRAY['metadata.read']),('reader','project',$1,'custom',ARRAY['metadata.read','code.read'])", [scope.project]);
		await assert.rejects(getFlow(pool, { userId: "viewer" }, scope.endpoint), { code: "forbidden" });
		assert.equal((await getFlow(pool, { userId: "reader" }, scope.endpoint)).converted, true);
		await assert.rejects(saveFlow(pool, { userId: "reader" }, { endpointId: scope.endpoint, definition: defaultFlow(), expectedVersion: 0 }), { code: "forbidden" });
		// A fresh route has no history yet and may be deleted; its flow goes with it.
		const fresh = await createEndpoint(pool, owner, {
			projectId: scope.project,
			name: "Fresh",
			slug: "fresh",
			groupId: receiver.groupId,
		});
		await saveFlow(pool, owner, { endpointId: fresh.id, definition: defaultFlow(), expectedVersion: 0 });
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.flow_draft WHERE endpoint_id=$1", [fresh.id])).rows[0].n, 1);
		const version = (await db.query("SELECT config_version FROM payloadbay.endpoint WHERE id=$1", [fresh.id])).rows[0].config_version;
		await deleteEndpoint(pool, owner, fresh.id, version);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.flow_draft WHERE endpoint_id=$1", [fresh.id])).rows[0].n, 0);
	});
});

test("FI5 a secret rotation and a rollback after it keep the flow the version was made from", async () => {
	const { saveFlow } = await import("../../packages/domain/src/flow.ts");
	const { activatePublication, publish } = await import("../../packages/domain/src/publication.ts");
	const { compile } = await import("../../apps/executor/src/compiler.ts");
	const { createSecret } = await import("../../packages/domain/src/secrets.ts");
	const { rotateSecret } = await import("../../packages/domain/src/secret-rotation.ts");
	await flowFixture(async ({ pool, db, scope }) => {
		const name = "TWITCH_WEBHOOK_SECRET";
		const secret = await createSecret(pool, owner, { scope: { type: "project", id: scope.project }, name, value: "fixture-twitch-secret" }, "fixture-key");
		await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body,secret_bindings) VALUES($1,'ingress','',$2::jsonb),($1,'processing','','{}')", [scope.endpoint, JSON.stringify({ [name]: secret.id })]);

		const live = async () => (await db.query("SELECT e.config_version,p.id,p.flow_definition,p.shared_versions FROM payloadbay.endpoint e JOIN payloadbay.publication p ON p.id=e.active_publication_id WHERE e.id=$1", [scope.endpoint])).rows[0];

		const first = twitchFlow();
		const saved = await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: first, expectedVersion: 0 });
		const original = await publish(pool, owner, {
			endpointId: scope.endpoint,
			expectedVersion: 1,
			draftVersions: { ingress: saved.drafts.ingress.version, processing: saved.drafts.processing.version },
			compile,
		});

		const changed = twitchFlow();
		changed.nodes.find((node) => node.type === "respond")!.label = "Answer Twitch";
		const draft = await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: changed, expectedVersion: 1 });
		const second = await publish(pool, owner, {
			endpointId: scope.endpoint,
			expectedVersion: original.version,
			draftVersions: { ingress: draft.drafts.ingress.version, processing: draft.drafts.processing.version },
			compile,
		});

		const rotation = await rotateSecret(
			pool,
			owner,
			{
				secretId: secret.id,
				value: "fixture-twitch-secret-2",
				expectedVersion: 1,
				endpointIds: [scope.endpoint],
				overlapSeconds: 0,
			},
			"fixture-key",
		);
		const rotated = await live();
		assert.notEqual(rotated.id, second.id, "a rotation puts a new version live");
		assert.deepEqual(rotated.shared_versions.ingress.secrets, { [name]: rotation.secret.id });
		assert.deepEqual(rotated.flow_definition, changed);

		// The rotation moved the draft's secret too, and its scripts still match the saved flow, so it publishes as is.
		const drafts = (await db.query("SELECT stage,version FROM payloadbay.draft WHERE endpoint_id=$1", [scope.endpoint])).rows as { stage: string; version: number }[];
		const versions = Object.fromEntries(drafts.map((row) => [row.stage, row.version])) as { ingress: number; processing: number };
		const republished = await publish(pool, owner, {
			endpointId: scope.endpoint,
			expectedVersion: rotated.config_version,
			draftVersions: versions,
			compile,
		});

		const back = await activatePublication(pool, owner, { endpointId: scope.endpoint, publicationId: original.id, expectedVersion: republished.version });
		assert.notEqual(back.id, original.id, "the old secret does not come back, so a new version goes live");
		const restored = await live();
		assert.deepEqual(restored.flow_definition, first);
		assert.deepEqual(restored.shared_versions.ingress.secrets, { [name]: rotation.secret.id });
	});
});
