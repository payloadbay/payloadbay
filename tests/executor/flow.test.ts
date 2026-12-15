import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { compile, CompilationError } from "../../apps/executor/src/compiler.ts";
import { execute } from "../../apps/executor/src/supervisor.ts";
import { defaultFlow, flowProblems, type FlowDefinition } from "../../packages/contracts/src/flow.ts";
import { attributeLine, compileFlow } from "../../packages/script-sdk/src/flow/compiler.ts";

const secret = "synthetic-flow-signing-secret";

const at = { x: 0, y: 0 };

type Decision = {
	kind: string;
	response?: { status: number; body: string; headers?: Record<string, string> };
	event?: { body: Uint8Array; contentType: string; metadata?: Record<string, unknown> };
	targets?: string[];
	reason?: string;
	delayMs?: number;
};

type Run = { decision: Decision; logs: { level: string; message: string; data?: Record<string, unknown> }[] };

/** The steps a run passed, from the trace the generated code writes. */
const path = (run: Run) => run.logs.filter((log) => log.message === "flow.step").map((log) => `${log.data?.step}:${log.data?.outcome}`);

async function ingressHandler(flow: FlowDefinition, sharedModules: Record<string, { source: string; revisionId: string }> = {}) {
	assert.deepEqual(flowProblems(flow), []);
	const compiled = compileFlow(flow, { allowNative: false });
	const bundle = (
		await compile({
			stage: "ingress",
			body: compiled.ingress.body,
			sourceId: "ingress",
			sharedModules,
		})
	).bundle;

	return async (
		request: {
			body?: string | Uint8Array;
			headers?: Record<string, string>;
			method?: string;
			contentType?: string;
		},
		secrets: Record<string, string> = {},
	) => {
		const result = await execute({
			stage: "ingress",
			bundle,
			// The first run of a file pays for starting the sandbox; live requests keep their own deadline.
			deadlineMs: 10000,
			input: {
				request: {
					body: typeof request.body === "string" ? new TextEncoder().encode(request.body) : (request.body ?? new Uint8Array()),
					headers: request.headers ?? {},
					method: request.method ?? "POST",
					contentType: request.contentType ?? "application/json",
					url: "https://hooks.example.test/r/orders",
				},
				secrets,
				endpointId: "00000000-0000-4000-8000-000000000001",
				receivedAt: new Date().toISOString(),
			},
		});
		assert.equal((result as { code?: string }).code, undefined, JSON.stringify(result));

		return result as unknown as Run;
	};
}

async function processingHandler(flow: FlowDefinition) {
	assert.deepEqual(flowProblems(flow), []);
	const compiled = compileFlow(flow, { allowNative: false });
	const bundle = (await compile({ stage: "processing", body: compiled.processing.body, sourceId: "processing" })).bundle;

	return async (event: { body: string; contentType?: string; metadata?: Record<string, unknown> }) => {
		const body = new TextEncoder().encode(event.body);
		const result = await execute({
			stage: "processing",
			bundle,
			deadlineMs: 10000,
			input: {
				event: {
					id: "00000000-0000-4000-8000-000000000002",
					body,
					originalBody: body,
					contentType: event.contentType ?? "application/json",
					metadata: event.metadata ?? {},
				},
				executionId: "00000000-0000-4000-8000-000000000003",
				generation: 1,
				attempt: 1,
				secrets: {},
			},
		});
		assert.equal((result as { code?: string }).code, undefined, JSON.stringify(result));

		return result as unknown as Run;
	};
}

const text = (decision: Decision) => new TextDecoder().decode(decision.event!.body);

test("flow ingress: the built-in lane compiled explicitly answers 200 ok for every method and 405 otherwise", async () => {
	const run = await ingressHandler(defaultFlow());
	for (const method of ["GET", "POST", "DELETE"]) {
		const { decision } = await run({ body: '{"a":1}', method });
		assert.equal(decision.kind, "accept");
		assert.deepEqual(decision.response, { status: 200, body: "ok", headers: { "content-type": "text/plain" } });
		assert.equal(text(decision), '{"a":1}');
	}

	const narrowed = defaultFlow();
	(narrowed.nodes[0] as Extract<FlowDefinition["nodes"][number], { type: "webhook" }>).methods = ["POST"];
	const only = await ingressHandler(narrowed);
	assert.equal((await only({ method: "GET" })).decision.response?.status, 405);
});

test("flow ingress: Stripe verification, a body condition, a code step and responses run in workerd", async () => {
	const flow: FlowDefinition = {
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
				provider: "stripe",
				secret: "STRIPE_WEBHOOK_SECRET",
			},
			{
				id: "kind",
				type: "condition",
				lane: "ingress",
				position: at,
				when: {
					source: "body",
					field: "type",
					operator: "equals",
					value: "charge.succeeded",
				},
			},
			{
				id: "tag",
				type: "code",
				lane: "ingress",
				position: at,
				body: 'import { tag } from "@shared/helpers";\nctx.log.info("tagging");\nreturn ctx.continue({ request: { headers: { "x-tag": tag(ctx.request.method) }, contentType: "application/vnd.shop+json" } });',
			},
			{
				id: "accept",
				type: "respond",
				lane: "ingress",
				position: at,
				action: "accept",
				response: {
					status: 202,
					body: "queued",
					contentType: "application/json",
					headers: { "x-flow": "yes" },
				},
				metadata: { kind: "charge" },
			},
			{
				id: "ignore",
				type: "respond",
				lane: "ingress",
				position: at,
				action: "respondOnly",
				response: { status: 200, body: "ignored", contentType: "text/plain" },
			},
			{
				id: "bad",
				type: "respond",
				lane: "ingress",
				position: at,
				action: "reject",
				response: { status: 403, body: "nope", contentType: "text/plain" },
			},
			...defaultFlow().nodes.filter((node) => node.lane === "processing"),
		],
		edges: [
			{ from: "webhook", port: "next", to: "verify" },
			{ from: "verify", port: "verified", to: "kind" },
			{ from: "verify", port: "failed", to: "bad" },
			{ from: "kind", port: "yes", to: "tag" },
			{ from: "kind", port: "no", to: "ignore" },
			{ from: "tag", port: "next", to: "accept" },
			{ from: "event", port: "next", to: "deliver" },
		],
	};
	const helpers = { helpers: { revisionId: "fixture", source: "export function tag(method: string) {\n\treturn method.toLowerCase();\n}\n" } };
	const run = await ingressHandler(flow, helpers);
	const body = '{"type":"charge.succeeded","amount":12}';
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");
	const signed = { "stripe-signature": `t=${timestamp},v1=${signature}` };

	const accepted = await run({ body, headers: signed }, { STRIPE_WEBHOOK_SECRET: secret });
	assert.equal(accepted.decision.kind, "accept");
	assert.deepEqual(accepted.decision.response, { status: 202, body: "queued", headers: { "content-type": "application/json", "x-flow": "yes" } });
	assert.deepEqual(accepted.decision.event?.metadata, { kind: "charge" });
	assert.equal(accepted.decision.event?.contentType, "application/vnd.shop+json", "a code step's patch reaches the response");
	assert.equal(text(accepted.decision), body);
	assert.deepEqual(path(accepted), ["verify:verified", "kind:yes", "tag:continue", "accept:accept"]);
	assert.ok(
		accepted.logs.some((log) => log.message === "tagging"),
		"the code step's own logs are kept",
	);

	const other = '{"type":"charge.refunded"}';
	const ignored = await run({ body: other, headers: { "stripe-signature": `t=${timestamp},v1=${createHmac("sha256", secret).update(`${timestamp}.`).update(other).digest("hex")}` } }, { STRIPE_WEBHOOK_SECRET: secret });
	assert.equal(ignored.decision.kind, "respondOnly");
	assert.deepEqual(path(ignored), ["verify:verified", "kind:no", "ignore:respondOnly"]);

	const forged = await run({ body, headers: { "stripe-signature": `t=${timestamp},v1=${"0".repeat(64)}` } }, { STRIPE_WEBHOOK_SECRET: secret });
	assert.deepEqual(forged.decision, { kind: "reject", response: { status: 403, body: "nope", headers: { "content-type": "text/plain" } } });
	assert.deepEqual(path(forged), ["verify:failed", "bad:reject"]);

	const unconfigured = await run({ body, headers: signed });
	assert.equal(unconfigured.decision.response?.status, 503);
	assert.deepEqual(path(unconfigured), ["verify:missing_secret"]);
});

test("flow ingress: Twitch answers challenges itself and HMAC verification uses the chosen header", async () => {
	const twitch: FlowDefinition = {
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
				failure: { status: 400, body: "bad signature" },
			},
			{
				id: "accept",
				type: "respond",
				lane: "ingress",
				position: at,
				action: "accept",
				response: { status: 204, body: "", contentType: "text/plain" },
			},
			...defaultFlow().nodes.filter((node) => node.lane === "processing"),
		],
		edges: [
			{ from: "webhook", port: "next", to: "verify" },
			{ from: "verify", port: "verified", to: "accept" },
			{ from: "event", port: "next", to: "deliver" },
		],
	};
	const run = await ingressHandler(twitch);
	const time = new Date().toISOString();

	const headers = (body: string, type: string) => ({
		"Twitch-Eventsub-Message-Id": "id-1",
		"twitch-eventsub-message-timestamp": time,
		"twitch-eventsub-message-type": type,
		"twitch-eventsub-message-signature":
			"sha256=" +
			createHmac("sha256", secret)
				.update("id-1" + time)
				.update(body)
				.digest("hex"),
	});

	const challenge = await run({ body: '{"challenge":"abc é"}', headers: headers('{"challenge":"abc é"}', "webhook_callback_verification") }, { TWITCH_WEBHOOK_SECRET: secret });
	assert.deepEqual(challenge.decision, { kind: "respondOnly", response: { status: 200, headers: { "content-type": "text/plain" }, body: "abc é" } });
	const notification = await run({ body: '{"event":1}', headers: headers('{"event":1}', "notification") }, { TWITCH_WEBHOOK_SECRET: secret });
	assert.equal(notification.decision.kind, "accept");
	assert.equal(notification.decision.response?.status, 204);
	const forged = await run({ body: '{"event":1}', headers: { ...headers('{"event":1}', "notification"), "twitch-eventsub-message-signature": "sha256=" + "f".repeat(64) } }, { TWITCH_WEBHOOK_SECRET: secret });
	assert.deepEqual(forged.decision.response, { status: 400, body: "bad signature", headers: { "content-type": "text/plain" } });

	const hmac: FlowDefinition = structuredClone(twitch);
	hmac.nodes[1] = {
		id: "verify",
		type: "verify",
		lane: "ingress",
		position: at,
		provider: "hmac",
		secret: "SIGNING_SECRET",
		header: "x-shop-signature",
	};
	const signed = await ingressHandler(hmac);
	const digest = createHmac("sha256", secret).update("payload").digest("hex");
	assert.equal((await signed({ body: "payload", headers: { "X-Shop-Signature": digest } }, { SIGNING_SECRET: secret })).decision.kind, "accept");
	assert.equal((await signed({ body: "payload", headers: { "x-payloadbay-signature": digest } }, { SIGNING_SECRET: secret })).decision.response?.status, 401);
});

test("flow ingress: header and method conditions and a deciding code step", async () => {
	const flow: FlowDefinition = {
		version: 1,
		nodes: [
			{
				id: "webhook",
				type: "webhook",
				lane: "ingress",
				position: at,
				methods: ["POST", "PUT"],
			},
			{
				id: "method",
				type: "condition",
				lane: "ingress",
				position: at,
				when: { source: "method", operator: "equals", value: "PUT" },
			},
			{
				id: "header",
				type: "condition",
				lane: "ingress",
				position: at,
				when: {
					source: "header",
					field: "X-Kind",
					operator: "contains",
					value: "ping",
				},
			},
			{
				id: "decide",
				type: "code",
				lane: "ingress",
				position: at,
				body: 'if (ctx.request.body.length === 0) return ctx.reject({ status: 400, body: "empty" });\nreturn ctx.continue();',
			},
			{
				id: "accept",
				type: "respond",
				lane: "ingress",
				position: at,
				action: "accept",
				response: { status: 200, body: "ok", contentType: "text/plain" },
			},
			{
				id: "pong",
				type: "respond",
				lane: "ingress",
				position: at,
				action: "respondOnly",
				response: { status: 200, body: "pong", contentType: "text/plain" },
			},
			{
				id: "put",
				type: "respond",
				lane: "ingress",
				position: at,
				action: "reject",
				response: { status: 405, body: "no put", contentType: "text/plain" },
			},
			...defaultFlow().nodes.filter((node) => node.lane === "processing"),
		],
		edges: [
			{ from: "webhook", port: "next", to: "method" },
			{ from: "method", port: "yes", to: "put" },
			{ from: "method", port: "no", to: "header" },
			{ from: "header", port: "yes", to: "pong" },
			{ from: "header", port: "no", to: "decide" },
			{ from: "decide", port: "next", to: "accept" },
			{ from: "event", port: "next", to: "deliver" },
		],
	};
	const run = await ingressHandler(flow);
	assert.equal((await run({ body: "x", method: "PUT" })).decision.response?.status, 405);
	assert.equal((await run({ body: "x", headers: { "x-kind": "a-ping" } })).decision.response?.body, "pong");
	const empty = await run({ body: "" });
	assert.deepEqual(empty.decision, { kind: "reject", response: { status: 400, body: "empty" } });
	assert.deepEqual(path(empty), ["method:no", "header:no", "decide:reject"]);
	assert.equal((await run({ body: "x" })).decision.kind, "accept");
});

test("flow processing: conditions, a shaping code step, targets, drop and retry run in workerd", async () => {
	const flow: FlowDefinition = {
		version: 1,
		nodes: [
			...defaultFlow().nodes.filter((node) => node.lane === "ingress"),
			{
				id: "event",
				type: "event",
				lane: "processing",
				position: at,
			},
			{
				id: "test",
				type: "condition",
				lane: "processing",
				position: at,
				when: {
					source: "metadata",
					field: "livemode",
					operator: "equals",
					value: "false",
				},
			},
			{
				id: "drop",
				type: "drop",
				lane: "processing",
				position: at,
				reason: "Test events are not delivered",
			},
			{
				id: "xml",
				type: "condition",
				lane: "processing",
				position: at,
				when: { source: "content_type", operator: "contains", value: "xml" },
			},
			{
				id: "retry",
				type: "retry",
				lane: "processing",
				position: at,
				reason: "XML is converted later",
				delayMs: 60000,
			},
			{
				id: "shape",
				type: "code",
				lane: "processing",
				position: at,
				body: "const parsed = JSON.parse(new TextDecoder().decode(ctx.event.body)) as { items?: unknown[] };\nif (!parsed.items) return ctx.continue();\nreturn ctx.continue({ event: { body: JSON.stringify({ count: parsed.items.length }), metadata: { shaped: true } } });",
			},
			{
				id: "big",
				type: "condition",
				lane: "processing",
				position: at,
				when: { source: "body", field: "count", operator: "exists" },
			},
			{
				id: "bulk",
				type: "deliver",
				lane: "processing",
				position: at,
				targets: ["bulk", "archive"],
			},
			{
				id: "deliver",
				type: "deliver",
				lane: "processing",
				position: at,
			},
		],
		edges: [
			{ from: "webhook", port: "next", to: "respond" },
			{ from: "event", port: "next", to: "test" },
			{ from: "test", port: "yes", to: "drop" },
			{ from: "test", port: "no", to: "xml" },
			{ from: "xml", port: "yes", to: "retry" },
			{ from: "xml", port: "no", to: "shape" },
			{ from: "shape", port: "next", to: "big" },
			{ from: "big", port: "yes", to: "bulk" },
			{ from: "big", port: "no", to: "deliver" },
		],
	};
	const run = await processingHandler(flow);
	const dropped = await run({ body: "{}", metadata: { livemode: false } });
	assert.deepEqual(dropped.decision, { kind: "fail", reason: "Test events are not delivered" });
	assert.deepEqual(path(dropped), ["test:yes", "drop:drop"]);
	const retried = await run({ body: "<a/>", contentType: "application/xml" });
	assert.deepEqual(retried.decision, { kind: "retry", reason: "XML is converted later", delayMs: 60000 });
	const plain = await run({ body: '{"id":1}' });
	assert.deepEqual(plain.decision, { kind: "complete" }, "an unchanged event is delivered as stored");
	assert.deepEqual(path(plain), ["test:no", "xml:no", "shape:continue", "big:no", "deliver:deliver"]);
	const shaped = await run({ body: '{"items":[1,2,3]}' });
	assert.equal(shaped.decision.kind, "complete");
	assert.deepEqual(shaped.decision.targets, ["bulk", "archive"]);
	assert.equal(text(shaped.decision), '{"count":3}', "a code step's new body reaches delivery and later conditions");
	assert.equal(shaped.decision.event?.contentType, "application/json");
});

test("flow compile errors inside a code step point at the step and its own line", async () => {
	const flow = defaultFlow();
	flow.nodes.splice(1, 0, {
		id: "broken",
		type: "code",
		lane: "ingress",
		position: at,
		body: 'ctx.log.info("first line");\nconst n: number = "text";\nreturn ctx.continue();',
	});
	flow.edges[0] = { from: "webhook", port: "next", to: "broken" };
	flow.edges.push({ from: "broken", port: "next", to: "respond" });
	assert.deepEqual(flowProblems(flow), []);
	const compiled = compileFlow(flow);
	await assert.rejects(compile({ stage: "ingress", body: compiled.ingress.body, sourceId: "ingress" }), (error: unknown) => {
		assert.ok(error instanceof CompilationError);
		const located = error.diagnostics.map((diagnostic) => attributeLine(compiled.ingress.regions, diagnostic.line));
		assert.deepEqual(located, [{ nodeId: "broken", line: 2 }]);

		return true;
	});
});
