import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { compile } from "../../apps/executor/src/compiler.ts";
import { execute } from "../../apps/executor/src/supervisor.ts";
import { flowProblems, type FlowDefinition, type FlowNode, type FlowStage, upgradeFlow } from "../../packages/contracts/src/flow.ts";
import { attributeLine, compileFlow, type CompileFlowOptions } from "../../packages/script-sdk/src/flow/compiler.ts";
import { generatedLine } from "../../packages/domain/src/source-map.ts";

const secret = "synthetic-flow-signing-secret";

const connection = "3f0f6f0e-7c5b-4a53-9a44-0c9b7a1d1c11";

type Decision = {
	kind: string;
	response?: { status: number; body: string };
	event?: { body: Uint8Array | string; contentType: string; metadata?: Record<string, unknown> };
	targets?: string[];
	connection?: string;
	reason?: string;
	delayMs?: number;
};

type Log = { level: string; message: string; data?: Record<string, unknown> };

const path = (logs: Log[]) => logs.filter((log) => log.message === "flow.step").map((log) => `${log.data?.step}:${log.data?.outcome}`);

/** Connects the nodes in order; `edges` adds the ones that branch. */
function chain(nodes: FlowNode[], edges: FlowDefinition["edges"] = []): FlowDefinition {
	return { version: 1, nodes, edges };
}

const respond: FlowNode = {
	id: "respond",
	type: "respond",
	store: true,
	response: { status: 200, contentType: "text/plain", body: "ok" },
};

const webhook: FlowNode = { id: "webhook", type: "webhook", methods: ["POST"] };

async function run(flow: FlowDefinition, stage: FlowStage, context: Record<string, unknown>, options: CompileFlowOptions = { allowNative: false }) {
	const source = compileFlow(flow, options)[stage];
	const bundle = await compile({
		stage,
		body: source.body,
		sourceId: stage,
		sharedModules: {},
	});
	const result = await execute({
		stage,
		bundle: bundle.bundle,
		deadlineMs: 10000,
		input: context,
	});

	return {
		decision: result.decision as Decision,
		logs: result.logs as Log[],
		source,
		bundle,
	};
}

const request = (body: unknown, headers: Record<string, string> = {}) => ({
	request: {
		body: new TextEncoder().encode(JSON.stringify(body)),
		headers,
		method: "POST",
		contentType: "application/json",
		url: "https://hooks.example.test",
	},
	endpointId: "endpoint",
	receivedAt: new Date().toISOString(),
	secrets: { STRIPE: secret },
});

const event = (body: unknown, metadata: Record<string, unknown> = {}, headers: Record<string, string> = {}) => ({
	event: {
		id: "event",
		body: new TextEncoder().encode(JSON.stringify(body)),
		originalBody: new Uint8Array(),
		contentType: "application/json",
		headers,
		metadata,
	},
	executionId: "execution",
	generation: 0,
	attempt: 0,
	secrets: {},
});

function stripe(body: unknown, at = Math.floor(Date.now() / 1000)) {
	return {
		"Stripe-Signature": `t=${at},v1=${createHmac("sha256", secret)
			.update(`${at}.${JSON.stringify(body)}`)
			.digest("hex")}`,
	};
}

const verified = chain(
	[
		webhook,
		{
			id: "verify",
			type: "verify",
			provider: "stripe",
			secret: "STRIPE",
		},
		respond,
		{ id: "send", type: "send", body: "event" },
	],
	[
		{ from: "webhook", port: "next", to: "verify" },
		{ from: "verify", port: "verified", to: "respond" },
		{ from: "respond", port: "next", to: "send" },
	],
);

test("FE1 a genuine request is stored and answered, a forged or stale one is refused", async () => {
	// Saved before the Webhook had its Respond setting: it is read with the 401 as a Respond node on Failed.
	assert.deepEqual(flowProblems(upgradeFlow(verified)), []);
	const body = { type: "invoice.paid" };
	const genuine = await run(verified, "ingress", request(body, stripe(body)));
	assert.equal(genuine.decision.kind, "accept");
	assert.equal(genuine.decision.response?.status, 200);
	assert.deepEqual(path(genuine.logs), ["webhook:next", "verify:verified", "respond:accept"]);

	const forged = await run(verified, "ingress", request(body, { "stripe-signature": "t=1,v1=00" }));
	assert.equal(forged.decision.kind, "reject");
	assert.equal(forged.decision.response?.status, 401);
});

test("FE2 a test checks the signature as of the arrival, and lets an unsigned example pass", async () => {
	const body = { type: "invoice.paid" };
	const hourAgo = Math.floor(Date.now() / 1000) - 3600;
	const stored = { ...request(body, stripe(body, hourAgo)), receivedAt: new Date(hourAgo * 1000).toISOString() };
	assert.equal((await run(verified, "ingress", stored)).decision.kind, "reject");
	assert.equal((await run(verified, "ingress", stored, { trace: {} })).decision.kind, "accept");
	const example = await run(verified, "ingress", request(body), { trace: { unsigned: true } });
	assert.deepEqual(path(example.logs), ["webhook:next", "verify:skipped", "respond:accept"]);
});

const background = (nodes: FlowNode[], edges: FlowDefinition["edges"]) => chain([webhook, respond, ...nodes], [{ from: "webhook", port: "next", to: "respond" }, { from: "respond", port: "next", to: nodes[0].id }, ...edges]);

const tell = background(
	[
		{ id: "amount", type: "code", body: "return { total: body.amount / 100, shop: headers['x-shop'] };" },
		{ id: "fields", type: "set", fields: [{ name: "currency", value: "{{ body.currency }}" }] },
		{
			id: "failed",
			type: "condition",
			value: "{{ body.type }}",
			operator: "equals",
			compare: "payment_failed",
		},
		{
			id: "tell",
			type: "message",
			channel: "discord",
			connection,
			text: 'From {{ data.shop }}: "{{ body.email }}" owes {{ data.total }} {{ data.currency }}',
		},
		{
			id: "send",
			type: "send",
			body: "event",
			targets: ["primary"],
		},
	],
	[
		{ from: "amount", port: "next", to: "fields" },
		{ from: "fields", port: "next", to: "failed" },
		{ from: "failed", port: "yes", to: "tell" },
		{ from: "failed", port: "no", to: "send" },
	],
);

test("FE3 code and fields travel along to the message, which names its connection", async () => {
	assert.deepEqual(flowProblems(tell), []);
	const sent = await run(
		tell,
		"processing",
		event(
			{
				type: "payment_failed",
				amount: 4900,
				currency: "eur",
				email: "mia@example.com",
			},
			{},
			{ "X-Shop": "north" },
		),
	);
	assert.equal(sent.decision.kind, "complete");
	assert.equal(sent.decision.connection, connection);
	assert.deepEqual(JSON.parse(String(sent.decision.event?.body)), { content: 'From north: "mia@example.com" owes 49 eur', allowed_mentions: { parse: [] } });
	assert.deepEqual(path(sent.logs), ["amount:next", "fields:next", "failed:yes", "tell:send"]);

	const other = await run(tell, "processing", event({ type: "paid", amount: 1 }));
	assert.deepEqual(other.decision.targets, ["primary"]);
	assert.equal(other.decision.connection, undefined);
	assert.equal(
		other.logs.some((log) => log.data?.data),
		false,
		"a live run doesn't log payload data",
	);
});

test("FE4 a test reports what every node added, and stops where a setting is missing", async () => {
	const unfinished = structuredClone(tell);
	(unfinished.nodes.find((node) => node.id === "tell") as { connection: string | null }).connection = null;
	const result = await run(unfinished, "processing", event({ type: "payment_failed", amount: 4900, currency: "eur" }), { trace: {} });
	assert.deepEqual(path(result.logs), ["amount:next", "fields:next", "failed:yes", "tell:setup"]);
	assert.deepEqual(result.logs.map((log) => log.data?.data).filter(Boolean), [{ total: 49 }, { currency: "eur" }]);
});

test("FE5 a Code node that throws names its line in a test", async () => {
	const broken = background(
		[
			{ id: "code", type: "code", body: "const object = body.data;\nreturn {\n  total: object.amount / 100,\n};" },
			{ id: "send", type: "send", body: "event" },
		],
		[{ from: "code", port: "next", to: "send" }],
	);
	const { logs, bundle, source } = await run(broken, "processing", event({}), { trace: {} });
	const failure = logs.find((log) => log.data?.outcome === "error")!;
	assert.match(String(failure.data?.message), /reading 'amount'/);
	const line = generatedLine(String(failure.data?.stack), bundle.sourceMap, source.body);
	assert.deepEqual(attributeLine(source.regions, line!), { nodeId: "code", line: 3 });
});

test("FE6 Set fields before the answer carries its values into the background", async () => {
	const flow = chain(
		[
			webhook,
			{ id: "copy", type: "set", fields: [{ name: "verb", value: "{{ method }}" }] },
			respond,
			{
				id: "send",
				type: "send",
				body: "template",
				template: '{"verb":"{{ data.verb }}"}',
			},
		],
		[
			{ from: "webhook", port: "next", to: "copy" },
			{ from: "copy", port: "next", to: "respond" },
			{ from: "respond", port: "next", to: "send" },
		],
	);
	assert.deepEqual(flowProblems(flow), []);
	const accepted = await run(flow, "ingress", request({}));
	const sent = await run(flow, "processing", event({}, accepted.decision.event?.metadata));
	assert.equal(String(sent.decision.event?.body), '{"verb":"POST"}');
});

test("FE7 Drop and Retry later work without a reason", async () => {
	const ends = (node: FlowNode) => background([node], []);

	assert.equal((await run(ends({ id: "drop", type: "drop", reason: "" }), "processing", event({}))).decision.kind, "fail");
	const retry = await run(
		ends({
			id: "retry",
			type: "retry",
			reason: "",
			delayMs: 60000,
		}),
		"processing",
		event({}),
	);
	assert.deepEqual([retry.decision.kind, retry.decision.delayMs], ["retry", 60000]);
});

test("FE8 a Code node may go over the request's lists without writing types", async () => {
	const flow = chain(
		[webhook, { id: "code", type: "code", body: "return { skus: body.lines.map((line) => line.sku), total: body.lines.reduce((sum, { qty }) => sum + qty, 0) };" }, { ...respond, store: false, response: { status: 200, contentType: "text/plain", body: "{{ data.total }} of {{ data.skus[1] }}" } }],
		[
			{ from: "webhook", port: "next", to: "code" },
			{ from: "code", port: "next", to: "respond" },
		],
	);
	assert.deepEqual(flowProblems(flow), []);
	const { decision } = await run(
		flow,
		"ingress",
		request({
			lines: [
				{ sku: "A-1", qty: 2 },
				{ sku: "B-7", qty: 1 },
			],
		}),
	);
	assert.equal(decision.response?.body, "3 of B-7");
});

test("FE9 {{ }} expressions run as JavaScript, and a status that isn't one fails the request", async () => {
	const answer = (status: string, body: string): FlowDefinition => chain([{ ...webhook, respond: "node" } as FlowNode, { ...respond, store: false, response: { status, body, contentType: "text/plain" } }], [{ from: "webhook", port: "next", to: "respond" }]);

	const flow = answer("{{ headers['x-signature'] ? 200 : 401 }}", "{{ body.lines.map((line) => line.sku).join(', ') }} for {{ (body.total * 1.19).toFixed(2) }}");
	assert.deepEqual(flowProblems(flow), []);
	const body = { total: 10, lines: [{ sku: "A-1" }, { sku: "B-7" }] };
	const signed = await run(flow, "ingress", request(body, { "x-signature": "abc" }));
	assert.deepEqual([signed.decision.kind, signed.decision.response?.status, signed.decision.response?.body], ["respondOnly", 200, "A-1, B-7 for 11.90"]);
	const unsigned = await run(flow, "ingress", request(body));
	assert.deepEqual([unsigned.decision.kind, unsigned.decision.response?.status], ["reject", 401]);

	await assert.rejects(run(answer("{{ body.total ? 0 : 200 }}", "ok"), "ingress", request(body)), /execution_error/);
	await assert.rejects(run(answer("{{ 200 }}", "{{ body.missing.deeper + 1 }}"), "ingress", request(body)), /execution_error/);
});

test("FE10 a GitHub signature is checked, and a generic HMAC signature may start with sha256=", async () => {
	const body = { action: "purchased" };
	const signature = createHmac("sha256", secret).update(JSON.stringify(body)).digest("hex");

	const outcome = async (settings: Partial<FlowNode>, headers: Record<string, string>) => {
		const flow = chain(
			[
				webhook,
				{
					id: "verify",
					type: "verify",
					provider: "github",
					secret: "STRIPE",
					...settings,
				} as FlowNode,
				respond,
			],
			[...verified.edges.slice(0, 2)],
		);

		return (await run(flow, "ingress", request(body, headers))).decision.kind;
	};

	assert.equal(await outcome({}, { "X-Hub-Signature-256": "sha256=" + signature }), "accept");
	assert.equal(await outcome({}, { "x-hub-signature-256": "sha256=" + "0".repeat(64) }), "reject");
	assert.equal(await outcome({}, {}), "reject");
	assert.equal(await outcome({ provider: "hmac", header: "x-signature" }, { "x-signature": "sha256=" + signature }), "accept");
	assert.equal(await outcome({ provider: "hmac", header: "x-signature" }, { "x-signature": signature }), "accept");
	assert.equal(await outcome({ provider: "hmac", header: "x-signature" }, { "x-signature": "sha1=" + signature }), "reject");
});

test("FE11 a Drop that deletes the event says so to the worker", async () => {
	const { decision } = await run(
		background(
			[
				{
					id: "drop",
					type: "drop",
					reason: "",
					deleteEvent: true,
				},
			],
			[],
		),
		"processing",
		event({}),
	);
	assert.deepEqual(decision, { kind: "discard" });
});
