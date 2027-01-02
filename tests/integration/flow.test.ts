import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { authFixture } from "../helpers/auth-fixtures.ts";
import { seedReceiver, seedScope } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { defaultFlow, type FlowDefinition } from "../../packages/contracts/src/flow.ts";
import { compileFlow } from "../../packages/script-sdk/src/flow/compiler.ts";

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

/** A flow that verifies Twitch signatures and delivers the event; a Respond node refuses a failed signature. */
function twitchFlow(): FlowDefinition {
	return {
		version: 1,
		nodes: [
			{
				id: "webhook",
				type: "webhook",
				methods: ["POST"],
				respond: "node",
			},
			{
				id: "verify",
				type: "verify",
				provider: "twitch",
				secret: "TWITCH_WEBHOOK_SECRET",
			},
			{
				id: "accept",
				type: "respond",
				store: true,
				response: { status: 204, body: "", contentType: "text/plain" },
				metadata: { source: "twitch" },
			},
			{ id: "send", type: "send", body: "event" },
			{
				id: "refuse",
				type: "respond",
				store: false,
				response: { status: 401, body: "Invalid signature", contentType: "text/plain" },
			},
		],
		edges: [
			{ from: "webhook", port: "next", to: "verify" },
			{ from: "verify", port: "verified", to: "accept" },
			{ from: "accept", port: "next", to: "send" },
			{ from: "verify", port: "failed", to: "refuse" },
		],
	};
}

test("FI1 a route without a saved flow is read from its earlier code, or is the built-in flow when there is none", async () => {
	const { getFlow } = await import("../../packages/domain/src/flow.ts");
	await flowFixture(async ({ pool, db, scope }) => {
		await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body) VALUES($1,'ingress',$2),($1,'processing','')", [scope.endpoint, 'return ctx.respondOnly({status:200,body:"pong"});']);
		const converted = await getFlow(pool, owner, scope.endpoint);
		assert.equal(converted.version, 0);
		assert.equal(converted.converted, true);
		assert.deepEqual(converted.problems, []);
		assert.deepEqual(
			converted.definition.nodes.map((node) => node.type),
			["webhook", "script", "send"],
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

test("FI2 saving a complete flow writes both stage drafts and picks the secrets its nodes name", async () => {
	const { getFlow, saveFlow } = await import("../../packages/domain/src/flow.ts");
	const { saveDraft } = await import("../../packages/domain/src/publication.ts");
	await flowFixture(async ({ pool, db, scope }) => {
		await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body) VALUES($1,'ingress',''),($1,'processing','')", [scope.endpoint]);
		const flow = twitchFlow();
		const early = await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: flow, expectedVersion: 0 });
		assert.deepEqual(
			early.problems.map((problem) => [problem.nodeId, problem.setup]),
			[["verify", "Add signing secret"]],
			"a secret that isn't stored yet is named",
		);
		await db.query("DELETE FROM payloadbay.flow_draft WHERE endpoint_id=$1", [scope.endpoint]);
		await db.query("UPDATE payloadbay.draft SET body='',version=1 WHERE endpoint_id=$1", [scope.endpoint]);
		const { createSecret } = await import("../../packages/domain/src/secrets.ts");
		const place = { type: "project" as const, id: scope.project };
		await createSecret(pool, owner, { scope: place, name: "TWITCH_WEBHOOK_SECRET", value: "older" }, "fixture-key");
		const secret = await createSecret(pool, owner, { scope: place, name: "TWITCH_WEBHOOK_SECRET", value: "newer" }, "fixture-key");
		const saved = await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: flow, expectedVersion: 0 });
		assert.equal(saved.version, 1);
		assert.deepEqual(saved.problems, []);
		const expected = compileFlow(flow);
		const drafts = (await db.query("SELECT stage,body,version,secret_bindings,shared_bindings FROM payloadbay.draft WHERE endpoint_id=$1 ORDER BY stage", [scope.endpoint])).rows;
		assert.equal(drafts[0].body, expected.ingress.body);
		assert.equal(drafts[0].version, 2);
		assert.deepEqual(drafts[0].secret_bindings, { TWITCH_WEBHOOK_SECRET: secret.id }, "the newest version of the named secret is used");
		assert.equal(drafts[1].body, "", "built-in processing leaves the draft empty");
		assert.equal(drafts[1].version, 1, "an unchanged draft keeps its version");
		assert.deepEqual(saved.drafts, { ingress: { version: 2, sharedBindings: {}, secretBindings: { TWITCH_WEBHOOK_SECRET: secret.id } }, processing: { version: 1, sharedBindings: {}, secretBindings: {} } });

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
		// A client that still binds secrets through the drafts may do so while the body stays the same.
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
			["accept", "send", "verify"],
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
				assert.equal(error.details?.problems?.length, 3);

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

test("FI6 a message goes out through its connection without the request's headers, and its failures end or retry the event", async () => {
	const { createServer } = await import("node:http");
	const { saveFlow } = await import("../../packages/domain/src/flow.ts");
	const { testFlowMessage } = await import("../../packages/domain/src/flow-connections.ts");
	const { publish } = await import("../../packages/domain/src/publication.ts");
	const { receiveIngress } = await import("../../packages/domain/src/ingress.ts");
	const { removeAlertChannel } = await import("../../packages/domain/src/alert-channels.ts");
	const { encryptPrivate } = await import("../../packages/domain/src/private-crypto.ts");
	const { compile } = await import("../../apps/executor/src/compiler.ts");
	const { execute } = await import("../../apps/executor/src/supervisor.ts");
	const { processEventTask } = await import("../../apps/worker/src/tasks/process-event.ts");
	await flowFixture(async ({ pool, db, scope, receiver }) => {
		const posts: { headers: Record<string, unknown>; body: string }[] = [];
		let answer = 204;
		const service = createServer((request, response) => {
			let body = "";
			request.on("data", (chunk) => (body += chunk));
			request.on("end", () => {
				posts.push({ headers: request.headers, body });
				response.writeHead(answer).end();
			});
		});
		await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
		try {
			const url = `http://127.0.0.1:${(service.address() as { port: number }).port}/hook`;
			const connection = (await db.query("INSERT INTO payloadbay.alert_channel(project_id,name,preset,encrypted_url,url_host,created_by) VALUES($1,'Payments alerts','discord',$2,'discord.com','fixture-owner') RETURNING id", [scope.project, encryptPrivate({ url }, "fixture-key")])).rows[0].id as string;
			await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body) VALUES($1,'ingress',''),($1,'processing','')", [scope.endpoint]);

			const flow = defaultFlow();
			flow.nodes[1] = {
				id: "send",
				type: "message",
				channel: "discord",
				connection: null,
				text: "{{ body.email }} paid",
			};
			const unfinished = await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: flow, expectedVersion: 0 });
			assert.deepEqual(
				unfinished.problems.map((problem) => problem.setup),
				["Connect Discord"],
			);
			flow.nodes[1] = { ...flow.nodes[1], connection } as FlowDefinition["nodes"][number];
			const saved = await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: flow, expectedVersion: 1 });
			assert.deepEqual(saved.problems, []);
			await publish(pool, owner, {
				endpointId: scope.endpoint,
				expectedVersion: 1,
				draftVersions: { ingress: saved.drafts.ingress.version, processing: saved.drafts.processing.version },
				compile,
			});

			const key = (await db.query("SELECT ingress_key FROM payloadbay.endpoint WHERE id=$1", [scope.endpoint])).rows[0].ingress_key;
			const task = processEventTask(pool, { encryptionKey: "fixture-key", processingDeadlineMs: 10000 } as never, execute);

			const send = async () => {
				const { status } = await receiveIngress(
					pool,
					{
						key,
						body: new TextEncoder().encode('{"email":"mia@example.com"}'),
						headers: { "content-type": "application/json", "x-secret-token": "stays here" },
						method: "POST",
						url: "https://fixture.test/i/" + key,
					},
					{ encryptionKey: "fixture-key", run: execute, deadlineMs: 10000 },
				);
				assert.equal(status, 200);

				return (await db.query("SELECT id,dispatch_generation FROM payloadbay.execution WHERE endpoint_id=$1 ORDER BY created_at DESC LIMIT 1", [scope.endpoint])).rows[0] as { id: string; dispatch_generation: number };
			};

			const process = async (id: string) => {
				await db.query("UPDATE payloadbay.execution SET due_at=clock_timestamp() WHERE id=$1", [id]);
				const { dispatch_generation: generation } = (await db.query("SELECT dispatch_generation FROM payloadbay.execution WHERE id=$1", [id])).rows[0];
				await task({ executionId: id, endpointId: scope.endpoint, generation });

				return (await db.query("SELECT state,routing_decision FROM payloadbay.execution WHERE id=$1", [id])).rows[0];
			};

			const first = await process((await send()).id);
			assert.equal(first.state, "succeeded");
			assert.deepEqual(first.routing_decision.connection, { id: connection, name: "Payments alerts" });
			assert.deepEqual(JSON.parse(posts[0].body), { content: "mia@example.com paid", allowed_mentions: { parse: [] } });
			assert.equal(posts[0].headers["x-secret-token"], undefined);
			assert.equal(receiver.received(), 0, "the route's destination gets nothing");

			answer = 404;
			const refused = await send();
			assert.equal((await process(refused.id)).state, "failed_terminal");
			const attempt = (await db.query("SELECT status_code,target_name FROM payloadbay.delivery_attempt WHERE execution_id=$1", [refused.id])).rows[0];
			assert.deepEqual(attempt, { status_code: 404, target_name: "Payments alerts" });

			answer = 503;
			const busy = await send();
			assert.notEqual((await process(busy.id)).state, "failed_terminal", "a busy service is tried again");
			answer = 204;
			assert.equal((await process(busy.id)).state, "succeeded");

			assert.deepEqual(await testFlowMessage(pool, owner, scope.endpoint, { connection, text: "Hello" }, "fixture-key"), { sent: true, status: 204, message: null });
			answer = 404;
			assert.deepEqual(await testFlowMessage(pool, owner, scope.endpoint, { connection, text: "Hello" }, "fixture-key"), { sent: false, status: 404, message: "Discord answered 404. The webhook was probably deleted." });

			const orphan = await send();
			await removeAlertChannel(pool, owner, connection);
			assert.equal((await process(orphan.id)).state, "failed_terminal");
			const { getFlow } = await import("../../packages/domain/src/flow.ts");
			assert.deepEqual(
				(await getFlow(pool, owner, scope.endpoint)).problems.map((problem) => problem.setup),
				["Connect Discord"],
			);
		} finally {
			await new Promise<void>((resolve) => service.close(() => resolve()));
		}
	});
});

test("FI12 a Drop can delete the event: nothing of it is kept, it still counts, and an open run is waited for", async () => {
	const { saveFlow } = await import("../../packages/domain/src/flow.ts");
	const { publish } = await import("../../packages/domain/src/publication.ts");
	const { receiveIngress } = await import("../../packages/domain/src/ingress.ts");
	const { compile } = await import("../../apps/executor/src/compiler.ts");
	const { execute } = await import("../../apps/executor/src/supervisor.ts");
	const { processEventTask } = await import("../../apps/worker/src/tasks/process-event.ts");
	await flowFixture(async ({ pool, db, scope, receiver }) => {
		await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body) VALUES($1,'ingress',''),($1,'processing','')", [scope.endpoint]);
		// Only test events are deleted; everything else is delivered.
		const flow = defaultFlow();
		flow.nodes.push(
			{
				id: "if",
				type: "condition",
				value: "{{ body.test }}",
				operator: "exists",
			},
			{
				id: "drop",
				type: "drop",
				reason: "",
				deleteEvent: true,
			},
		);
		flow.edges = [
			{ from: "webhook", port: "next", to: "if" },
			{ from: "if", port: "yes", to: "drop" },
			{ from: "if", port: "no", to: "send" },
		];
		const saved = await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: flow, expectedVersion: 0 });
		assert.deepEqual(saved.problems, []);
		await publish(pool, owner, {
			endpointId: scope.endpoint,
			expectedVersion: 1,
			draftVersions: { ingress: saved.drafts.ingress.version, processing: saved.drafts.processing.version },
			compile,
		});
		const key = (await db.query("SELECT ingress_key FROM payloadbay.endpoint WHERE id=$1", [scope.endpoint])).rows[0].ingress_key;
		const task = processEventTask(pool, { encryptionKey: "fixture-key", processingDeadlineMs: 10000 } as never, execute);

		const send = async (body: string) => {
			const { status } = await receiveIngress(
				pool,
				{
					key,
					body: new TextEncoder().encode(body),
					headers: { "content-type": "application/json" },
					method: "POST",
					url: "https://fixture.test/i/" + key,
				},
				{ encryptionKey: "fixture-key", run: execute, deadlineMs: 10000 },
			);
			assert.equal(status, 200);

			return (await db.query("SELECT id,event_id FROM payloadbay.execution WHERE endpoint_id=$1 ORDER BY created_at DESC LIMIT 1", [scope.endpoint])).rows[0] as { id: string; event_id: string };
		};

		const process = async (id: string) => {
			await db.query("UPDATE payloadbay.execution SET due_at=clock_timestamp() WHERE id=$1", [id]);
			const { dispatch_generation: generation } = (await db.query("SELECT dispatch_generation FROM payloadbay.execution WHERE id=$1", [id])).rows[0];
			await task({ executionId: id, endpointId: scope.endpoint, generation });
		};

		const count = async (sql: string, id: string) => (await db.query(`SELECT count(*)::int AS n FROM ${sql}=$1`, [id])).rows[0].n;

		const dropped = await send('{"test":true}');
		// Only the worker that holds the run may delete its event.
		const ask = "SELECT payloadbay.discard_event($1,1,'someone-else') AS deleted";
		await db.query("SET ROLE payloadbay_worker");
		assert.equal((await db.query(ask, [dropped.id])).rows[0].deleted, false);
		await db.query("SET ROLE payloadbay_app");
		await assert.rejects(db.query(ask, [dropped.id]), /permission denied/);
		await db.query("RESET ROLE");
		await process(dropped.id);
		for (const table of ["payloadbay.event WHERE id", "payloadbay.execution WHERE event_id", "payloadbay.receipt WHERE event_id"]) assert.equal(await count(table, dropped.event_id), 0, table);
		for (const table of ["payloadbay.processing_attempt WHERE execution_id", "payloadbay.dispatch WHERE execution_id"]) assert.equal(await count(table, dropped.id), 0, table);
		assert.equal(await count("payloadbay.usage_fact WHERE metric='ingress.accepted' AND source_key", dropped.event_id), 1, "a deleted event counts like any other");
		assert.equal(await count("payloadbay.usage_fact WHERE metric='execution.succeeded' AND source_key", dropped.id), 1);
		assert.equal(receiver.received(), 0);

		const kept = await send('{"order":1}');
		await process(kept.id);
		assert.equal(await count("payloadbay.event WHERE id", kept.event_id), 1);
		assert.equal(receiver.received(), 1);

		// Another run of the same event is still open: the event stays until that one has ended.
		const shared = await send('{"test":true}');
		const other = (await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id,replay_of_id) SELECT event_id,endpoint_id,publication_id,id FROM payloadbay.execution WHERE id=$1 RETURNING id", [shared.id])).rows[0].id as string;
		await process(shared.id);
		assert.equal(await count("payloadbay.event WHERE id", shared.event_id), 1);
		assert.deepEqual((await db.query("SELECT state,attempt_number FROM payloadbay.execution WHERE id=$1", [shared.id])).rows[0], { state: "retry_wait", attempt_number: 0 });
		await db.query("UPDATE payloadbay.execution SET state='succeeded' WHERE id=$1", [other]);
		await process(shared.id);
		assert.equal(await count("payloadbay.event WHERE id", shared.event_id), 0);
	});
});

test("FI7 a test runs the flow on a stored request without delivering, and reports the path", async () => {
	const { testFlowRun } = await import("../../packages/domain/src/flow-testing.ts");
	const { compile } = await import("../../apps/executor/src/compiler.ts");
	const { execute } = await import("../../apps/executor/src/supervisor.ts");
	const { createSecret } = await import("../../packages/domain/src/secrets.ts");
	await flowFixture(async ({ pool, db, scope, receiver }) => {
		await createSecret(pool, owner, { scope: { type: "project", id: scope.project }, name: "TWITCH_WEBHOOK_SECRET", value: "fixture-twitch-secret" }, "fixture-key");
		const engine = { compile: (input: unknown) => compile(input as never), run: (options: Parameters<typeof execute>[0]) => execute({ ...options, deadlineMs: 10000 }) };
		const received = new Date(Date.now() - 3600000).toISOString();
		const body = '{"kind":"follow"}';

		const store = async (signature: string) =>
			(
				await db.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,headers,content_type,accepted_body,received_at,request_method) VALUES($1,$2,$3,$4,'application/json',$3,$5,'POST') RETURNING id", [
					scope.endpoint,
					scope.publication,
					Buffer.from(body),
					JSON.stringify({
						"content-type": "application/json",
						"twitch-eventsub-message-id": "m-1",
						"twitch-eventsub-message-timestamp": received,
						"twitch-eventsub-message-type": "notification",
						"twitch-eventsub-message-signature": signature,
					}),
					received,
				])
			).rows[0].id as string;

		const genuine = await store(
			"sha256=" +
				createHmac("sha256", "fixture-twitch-secret")
					.update("m-1" + received + body)
					.digest("hex"),
		);
		const result = await testFlowRun(pool, owner, scope.endpoint, { definition: twitchFlow(), eventId: genuine }, "fixture-key", engine);
		assert.deepEqual(
			result.steps.map((step) => `${step.nodeId}:${step.outcome}`),
			["webhook:next", "verify:verified", "accept:accept", "send:send"],
		);
		assert.equal(result.answer?.status, 204);
		assert.equal(result.delivery?.body, body);
		assert.equal(receiver.received(), 0);

		const forged = await testFlowRun(pool, owner, scope.endpoint, { definition: twitchFlow(), eventId: await store("sha256=" + "0".repeat(64)) }, "fixture-key", engine);
		assert.deepEqual(
			forged.steps.slice(1).map((step) => `${step.nodeId}:${step.outcome}`),
			["verify:failed", `refuse:${forged.steps.at(-1)?.outcome}`],
			"a failed signature goes to the Respond node on the Failed path",
		);
		assert.equal(forged.answer?.status, 401);

		const coded = twitchFlow();
		coded.nodes[1] = { id: "verify", type: "code", body: "const size: number = body.kind;\nreturn { size: size.missing };" };
		coded.edges[1].port = "next";
		coded.edges = coded.edges.filter((edge) => edge.port !== "failed");
		coded.nodes = coded.nodes.filter((node) => node.id !== "refuse");
		const broken = await testFlowRun(pool, owner, scope.endpoint, { definition: coded, eventId: genuine }, "fixture-key", engine);
		assert.deepEqual([broken.steps.at(-1)?.nodeId, broken.steps.at(-1)?.outcome, broken.steps.at(-1)?.line], ["verify", "error", 2]);

		// Code could hand a secret back, so testing it with secrets takes the right to publish.
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'tester')", [scope.installation]);
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('tester','project',$1,'custom',ARRAY['metadata.read','code.read','code.test','payload.read','secrets.use'])", [scope.project]);
		const leaking = twitchFlow();
		leaking.nodes.push({ id: "leak", type: "code", body: "return { value: btoa(secrets.TWITCH_WEBHOOK_SECRET) };" });
		leaking.edges[1].to = "leak";
		leaking.edges.push({ from: "leak", port: "next", to: "accept" });
		await assert.rejects(testFlowRun(pool, { userId: "tester" }, scope.endpoint, { definition: leaking, eventId: genuine }, "fixture-key", engine), { code: "forbidden" });
		assert.equal((await testFlowRun(pool, { userId: "tester" }, scope.endpoint, { definition: twitchFlow(), eventId: genuine }, "fixture-key", engine)).answer?.status, 204);
	});
});

test("FI10 a test runs on the editor's example with the route's helper imports, and refuses a broken flow", async () => {
	const { testFlowRun } = await import("../../packages/domain/src/flow-testing.ts");
	const { createSharedVersion } = await import("../../packages/domain/src/shared-code.ts");
	const { compile } = await import("../../apps/executor/src/compiler.ts");
	const { execute } = await import("../../apps/executor/src/supervisor.ts");
	await flowFixture(async ({ pool, db, scope }) => {
		const engine = { compile: (input: unknown) => compile(input as never), run: (options: Parameters<typeof execute>[0]) => execute({ ...options, deadlineMs: 10000 }) };
		await createSharedVersion(pool, owner, {
			scope: { type: "project", id: scope.project },
			name: "Greeting",
			source: 'export function hello(name: string) { return "Hello " + name; }',
			compile,
		});
		await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body) VALUES($1,'ingress',''),($1,'processing','')", [scope.endpoint]);
		const flow: FlowDefinition = {
			version: 1,
			nodes: [
				{
					id: "webhook",
					type: "webhook",
					methods: ["POST"],
					respond: "node",
				},
				{ id: "greet", type: "code", body: 'import { hello } from "@shared/Greeting";\nreturn { greeting: hello(headers["x-name"]) };' },
				{
					id: "answer",
					type: "respond",
					store: false,
					response: { status: 200, body: "{{ data.greeting }}", contentType: "text/plain" },
				},
			],
			edges: [
				{ from: "webhook", port: "next", to: "greet" },
				{ from: "greet", port: "next", to: "answer" },
			],
		};
		const example = {
			method: "POST" as const,
			contentType: "application/json",
			headers: { "X-Name": "Mia" },
			body: "{}",
		};
		const result = await testFlowRun(pool, owner, scope.endpoint, { definition: flow, example }, "fixture-key", engine);
		assert.deepEqual(result.steps.find((step) => step.nodeId === "greet")?.data, { greeting: "Hello Mia" }, "the example's headers arrive in lower case and the helper is imported");
		assert.equal(result.answer?.body, "Hello Mia");

		// A test has no effects: code in it can't reach the network.
		const offline = { ...flow, nodes: flow.nodes.map((node) => (node.id === "greet" ? { ...node, body: 'try { await fetch("http://127.0.0.1:1/unreachable"); return { greeting: "reached" }; } catch { return { greeting: "offline" }; }' } : node)) } as FlowDefinition;
		assert.equal((await testFlowRun(pool, owner, scope.endpoint, { definition: offline, example }, "fixture-key", engine)).answer?.body, "offline");

		const broken = { ...flow, edges: [...flow.edges, { from: "answer", port: "next", to: "nowhere" }] };
		await assert.rejects(testFlowRun(pool, owner, scope.endpoint, { definition: broken, example }, "fixture-key", engine), { code: "flow_invalid" });
	});
});

/** What a released route did with each request: its answer, and whether the event was delivered. */
type Behavior = { status: number; body: string; delivered: boolean }[];

/**
 * A route as releases before flows left it: two scripts, published, no flow. It gets real requests, is opened in the
 * editor (which converts it), saved and published again, and must then answer and deliver every request as before.
 */
async function migrate(scripts: { ingress: string; processing: string }, requests: { headers: Record<string, string>; body: string }[], options: { secret?: string; secretName?: string; nodes: string[] }) {
	const { getFlow, saveFlow } = await import("../../packages/domain/src/flow.ts");
	const { publish } = await import("../../packages/domain/src/publication.ts");
	const { compile } = await import("../../apps/executor/src/compiler.ts");
	const { execute } = await import("../../apps/executor/src/supervisor.ts");
	const { receiveIngress } = await import("../../packages/domain/src/ingress.ts");
	const { createSecret } = await import("../../packages/domain/src/secrets.ts");
	const { processEventTask } = await import("../../apps/worker/src/tasks/process-event.ts");
	await flowFixture(async ({ pool, db, scope, receiver }) => {
		await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body) VALUES($1,'ingress',$2),($1,'processing',$3)", [scope.endpoint, scripts.ingress, scripts.processing]);
		if (options.secret) {
			const secret = await createSecret(pool, owner, { scope: { type: "project", id: scope.project }, name: options.secretName ?? "SIGNING_SECRET", value: options.secret }, "fixture-key");
			await db.query("UPDATE payloadbay.draft SET secret_bindings=$2::jsonb WHERE endpoint_id=$1 AND stage='ingress'", [scope.endpoint, JSON.stringify({ [options.secretName ?? "SIGNING_SECRET"]: secret.id })]);
		}

		const live = async () => (await db.query("SELECT p.flow_definition FROM payloadbay.endpoint e JOIN payloadbay.publication p ON p.id=e.active_publication_id WHERE e.id=$1", [scope.endpoint])).rows[0] as { flow_definition: FlowDefinition | null };

		const key = (await db.query("SELECT ingress_key FROM payloadbay.endpoint WHERE id=$1", [scope.endpoint])).rows[0].ingress_key as string;
		const task = processEventTask(pool, { encryptionKey: "fixture-key", processingDeadlineMs: 10000 } as never, execute);

		const behavior = async (): Promise<Behavior> => {
			const seen: Behavior = [];
			for (const request of requests) {
				const before = receiver.received();
				const known = new Set((await db.query("SELECT id FROM payloadbay.execution WHERE endpoint_id=$1", [scope.endpoint])).rows.map((row) => row.id as string));
				const answer = await receiveIngress(
					pool,
					{
						key,
						body: new TextEncoder().encode(request.body),
						headers: request.headers,
						method: "POST",
						url: "https://fixture.test/i/" + key,
					},
					{ encryptionKey: "fixture-key", run: execute, deadlineMs: 10000 },
				);
				for (const { id, dispatch_generation: generation } of (await db.query("SELECT id,dispatch_generation FROM payloadbay.execution WHERE endpoint_id=$1", [scope.endpoint])).rows) {
					if (known.has(id)) continue;
					await db.query("UPDATE payloadbay.execution SET due_at=clock_timestamp() WHERE id=$1", [id]);
					await task({ executionId: id, endpointId: scope.endpoint, generation });
				}

				const body = (answer as { body?: unknown }).body;
				seen.push({ status: answer.status, body: typeof body === "string" ? body : body instanceof Uint8Array ? new TextDecoder().decode(body) : "", delivered: receiver.received() > before });
			}

			return seen;
		};

		const routeVersion = async () => (await db.query("SELECT config_version FROM payloadbay.endpoint WHERE id=$1", [scope.endpoint])).rows[0].config_version as number;

		// The route as it was released: published from its scripts, without a flow.
		await publish(pool, owner, {
			endpointId: scope.endpoint,
			expectedVersion: await routeVersion(),
			draftVersions: { ingress: 1, processing: 1 },
			compile,
		});
		assert.equal((await live()).flow_definition, null);
		const released = await behavior();
		assert.ok(released.some((answer) => answer.delivered) && released.some((answer) => !answer.delivered), "the requests cover a delivered and a refused or dropped event");

		// Opening it in the editor converts it; nothing changes until it is saved and published.
		const converted = await getFlow(pool, owner, scope.endpoint);
		assert.equal(converted.converted, true);
		assert.deepEqual(converted.problems, []);
		assert.deepEqual(
			converted.definition.nodes.map((node) => node.type),
			options.nodes,
		);
		assert.equal((await live()).flow_definition, null);

		const saved = await saveFlow(pool, owner, { endpointId: scope.endpoint, definition: converted.definition, expectedVersion: 0 });
		await publish(pool, owner, {
			endpointId: scope.endpoint,
			expectedVersion: await routeVersion(),
			draftVersions: { ingress: saved.drafts.ingress.version, processing: saved.drafts.processing.version },
			compile,
		});
		assert.deepEqual((await live()).flow_definition, converted.definition);

		assert.deepEqual(await behavior(), released, "the migrated flow answers and delivers every request as the released scripts did");
	});
}

const signed = (secret: string, body: string) => ({ "content-type": "application/json", "x-payloadbay-signature": createHmac("sha256", secret).update(body).digest("hex") });

test("FI8 a released route built from a template becomes nodes and behaves as before", async () => {
	const { hmacHttpTemplate } = await import("../../packages/script-sdk/src/templates/hmac.ts");
	const body = '{"type":"invoice.paid"}';
	await migrate(
		{ ingress: hmacHttpTemplate.source, processing: "export default async function processEvent(ctx: ProcessingContext): Promise<ProcessingDecision> {\n\treturn ctx.complete();\n}\n" },
		[
			{ headers: signed("fixture-signing-secret", body), body },
			{ headers: signed("someone-else", body), body },
			{ headers: { "content-type": "application/json" }, body },
		],
		{ secret: "fixture-signing-secret", nodes: ["webhook", "verify", "respond", "send", "respond"] },
	);
});

test("FI9 a released route with its own code keeps that code and behaves as before", async () => {
	const ingress = `export async function POST(ctx: IngressContext): Promise<IngressDecision> {
	const body = JSON.parse(new TextDecoder().decode(ctx.request.body));
	if (body.test) return ctx.respondOnly({ status: 200, body: "test ignored" });
	if (!body.id) return ctx.reject({ status: 422, body: "id is missing" });

	return ctx.accept({ event: { body: ctx.request.body, contentType: ctx.request.contentType, metadata: { id: String(body.id) } }, response: { status: 202, body: "queued " + body.id } });
}`;
	const processing = `export default async function processEvent(ctx: ProcessingContext): Promise<ProcessingDecision> {
	if (ctx.event.metadata.id === "skip") return ctx.fail({ reason: "skipped on purpose" });
	return ctx.complete();
}
`;
	const json = { "content-type": "application/json" };
	await migrate(
		{ ingress, processing },
		[
			{ headers: json, body: '{"id":"a1"}' },
			{ headers: json, body: '{"id":"skip"}' },
			{ headers: json, body: '{"test":true}' },
			{ headers: json, body: "{}" },
		],
		{ nodes: ["webhook", "script", "script"] },
	);
});

test("FI11 a released route with hand-written Twitch verification and two metadata fields becomes nodes, publishes and behaves as before", async () => {
	const ingress = `export async function POST(ctx: IngressContext): Promise<IngressDecision> {
	const secret = ctx.secrets.TWITCH_WEBHOOK_SECRET;
	if (!secret) return ctx.reject({ status: 503, body: "Signing secret is not configured" });

	const id = ctx.request.headers["twitch-eventsub-message-id"] ?? "";
	const timestamp = ctx.request.headers["twitch-eventsub-message-timestamp"] ?? "";
	const signatureHeader = ctx.request.headers["twitch-eventsub-message-signature"] ?? "";
	const age = Date.now() - Date.parse(timestamp);
	if (!id || !Number.isFinite(age) || age < -60000 || age > 600000 || !/^sha256=[0-9a-f]{64}$/i.test(signatureHeader)) {
		return ctx.reject({ status: 401, body: "Invalid signature" });
	}

	const prefix = new TextEncoder().encode(id + timestamp);
	const payload = new Uint8Array(prefix.length + ctx.request.body.length);
	payload.set(prefix);
	payload.set(ctx.request.body, prefix.length);
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
	const signature = Uint8Array.from(signatureHeader.slice(7).match(/../g)!, (byte) => parseInt(byte, 16));
	if (!(await crypto.subtle.verify("HMAC", key, signature, payload))) return ctx.reject({ status: 401, body: "Invalid signature" });

	const type = ctx.request.headers["twitch-eventsub-message-type"];
	if (type === "webhook_callback_verification") {
		let challenge: unknown;
		try {
			challenge = JSON.parse(new TextDecoder().decode(ctx.request.body)).challenge;
		} catch {
			return ctx.reject({ status: 400, body: "Invalid challenge" });
		}
		if (typeof challenge !== "string") return ctx.reject({ status: 400, body: "Invalid challenge" });

		return ctx.respondOnly({ status: 200, headers: { "content-type": "text/plain" }, body: challenge });
	}
	if (type !== "notification" && type !== "revocation") return ctx.reject({ status: 400, body: "Unknown message type" });

	return ctx.accept({
		event: { body: ctx.request.body, contentType: ctx.request.contentType, metadata: { providerMessageId: id, messageType: type } },
		response: { status: 204, body: "" },
	});
}`;
	const secret = "fixture-twitch-secret";

	const twitch = (type: string, body: string, options: { signedWith?: string; ageMs?: number } = {}) => {
		const id = "message-" + type + "-" + body.length;
		const timestamp = new Date(Date.now() - (options.ageMs ?? 0)).toISOString();
		const signature =
			"sha256=" +
			createHmac("sha256", options.signedWith ?? secret)
				.update(id + timestamp + body)
				.digest("hex");

		return {
			headers: {
				"content-type": "application/json",
				"twitch-eventsub-message-id": id,
				"twitch-eventsub-message-timestamp": timestamp,
				"twitch-eventsub-message-signature": signature,
				"twitch-eventsub-message-type": type,
			},
			body,
		};
	};

	await migrate({ ingress, processing: "" }, [twitch("notification", '{"subscription":{"type":"stream.online"}}'), twitch("webhook_callback_verification", '{"challenge":"pogchamp"}'), twitch("revocation", '{"subscription":{"status":"authorization_revoked"}}'), twitch("notification", '{"x":1}', { signedWith: "someone-else" }), twitch("notification", '{"x":2}', { ageMs: 3600000 }), twitch("something_else", '{"x":3}')], {
		secret,
		secretName: "TWITCH_WEBHOOK_SECRET",
		nodes: ["webhook", "verify", "respond", "send", "respond"],
	});
});
