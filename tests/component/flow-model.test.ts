import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultFlow, flowProblems, nextOf, type FlowDefinition, type FlowNode } from "@contracts/flow";
import { deletable, deletedWith, deleteNode, duplicateNode, flowChanges, flowWires, inBackground, insertNode, layoutFlow, nodeById, setupTasks, summaryOf, updateNode, type FlowResources } from "@components/flow/flow-model";
import { exampleRequest, requestScope, resultLine, runFlow, runFromTest, runLine, type FlowRequest } from "@components/flow/flow-run";

const resources: FlowResources = { connections: [{ id: "c-1", name: "#alerts", preset: "discord" }], secrets: ["STRIPE_SIGNING_SECRET"], destination: { name: "Orders", targets: ["primary"] } };

const change = (flow: FlowDefinition, id: string, values: Record<string, unknown>) => updateNode(flow, id, (node) => ({ ...node, ...values }) as FlowNode);

const order = exampleRequest();

const request = { ...order, kind: "event" } as FlowRequest & { payload: NonNullable<FlowRequest["payload"]> };

const answer = (_flow: FlowDefinition) => "respond";

/** A flow whose Respond node answers: Webhook, Respond 200 that saves the event, then the destination. */
function respondFlow(): FlowDefinition {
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
				id: "respond",
				type: "respond",
				store: true,
				response: { status: 200, body: "ok", contentType: "text/plain" },
			},
			{ id: "send", type: "send", body: "event" },
		],
		edges: [
			{ from: "webhook", port: "next", to: "respond" },
			{ from: "respond", port: "next", to: "send" },
		],
	};
}

test("FM1 a node added on a connection goes in between, and one added at an open end hangs there", () => {
	const start = respondFlow();
	const verify = insertNode(start, "verify", { from: "webhook", port: "next" });
	assert.equal(nextOf(verify.flow, "webhook", "next"), verify.id);
	assert.equal(nextOf(verify.flow, verify.id, "verified"), answer(start));
	assert.deepEqual(
		nodeById(verify.flow, nextOf(verify.flow, verify.id, "failed")),
		{
			id: "respond_2",
			type: "respond",
			label: "Respond 2",
			store: false,
			response: { status: 401, body: "Invalid signature", contentType: "text/plain" },
		},
		"what a failed signature answers is a node of its own",
	);
	assert.equal(nextOf(insertNode(defaultFlow(), "verify", { from: "webhook", port: "next" }).flow, "verify", "failed"), undefined, "a Webhook that answers right away needs no Respond node");

	const question = insertNode(verify.flow, "condition", { from: answer(start), port: "next" });
	const tell = insertNode(question.flow, "discord", { from: question.id, port: "no" });
	assert.equal(nextOf(tell.flow, question.id, "no"), tell.id);
	assert.ok(inBackground(tell.flow, tell.id));
	assert.ok(!inBackground(tell.flow, verify.id));

	const second = insertNode(tell.flow, "code", { from: "webhook", port: "next" });
	const third = insertNode(second.flow, "code", { from: second.id, port: "next" });
	assert.equal(nodeById(third.flow, third.id)?.label, "Code 2");
});

test("FM2 deleting closes the gap, takes the second path along and keeps the start", () => {
	const start = respondFlow();
	const question = insertNode(start, "condition", { from: answer(start), port: "next" });
	const tell = insertNode(question.flow, "discord", { from: question.id, port: "no" });
	const behind = nextOf(start, answer(start), "next");
	assert.deepEqual(
		deletedWith(tell.flow, question.id).map((node) => node.id),
		[tell.id],
	);
	const after = deleteNode(tell.flow, question.id);
	assert.equal(nextOf(after, answer(start), "next"), behind);
	assert.equal(nodeById(after, tell.id), undefined);
	assert.equal(deletable(after, nodeById(after, "webhook")!), false);
	assert.equal(deletable(after, nodeById(after, "respond")!), true, "only the Webhook is fixed");

	const code = insertNode(start, "code", { from: "webhook", port: "next" });
	const copy = duplicateNode(code.flow, code.id);
	assert.equal(nextOf(copy.flow, code.id, "next"), copy.id);
	assert.equal(nextOf(copy.flow, copy.id, "next"), answer(start));
});

test("FM3 setup tasks name what a node still needs, also when its connection or secret is gone", () => {
	const verify = insertNode(respondFlow(), "verify", { from: "webhook", port: "next" });
	const missing = change(verify.flow, verify.id, { provider: "stripe", secret: "GONE" });
	assert.deepEqual(
		setupTasks(missing, resources).map((task) => task.text),
		["Add signing secret"],
	);
	const ready = change(verify.flow, verify.id, { provider: "stripe", secret: "STRIPE_SIGNING_SECRET" });
	assert.deepEqual(setupTasks(ready, resources), []);
	assert.deepEqual(flowProblems(ready), []);
	assert.deepEqual(
		setupTasks(ready, { ...resources, destination: null }).map((task) => task.text),
		["Connect your app"],
	);

	const tell = insertNode(ready, "discord", { from: answer(ready), port: "next" });
	const removed = change(tell.flow, tell.id, { connection: "deleted", text: "Hi" });
	assert.ok(setupTasks(removed, resources).some((task) => task.text === "Connect Discord"));
});

test("FM4 the layout gives every node its own place, left to right along the connections", () => {
	const start = respondFlow();
	const verify = insertNode(start, "verify", { from: "webhook", port: "next" });
	const question = insertNode(verify.flow, "condition", { from: answer(start), port: "next" });
	const { flow } = insertNode(question.flow, "discord", { from: question.id, port: "no" });
	const layout = layoutFlow(flow);
	const places = Object.values(layout.positions).map(({ x, y }) => `${x}:${y}`);
	assert.equal(new Set(places).size, flow.nodes.length);
	for (const edge of flow.edges) assert.ok(layout.positions[edge.to].x > layout.positions[edge.from].x, `${edge.from} → ${edge.to}`);
	assert.deepEqual(
		flowWires(flow, layout).filter((wire) => !wire.to),
		[],
	);
});

test("FM5 changes say what differs from the published version, without blaming moved neighbours", () => {
	const start = respondFlow();
	assert.deepEqual(flowChanges(start, structuredClone(start)), []);
	const reordered = change(start, answer(start), { response: Object.fromEntries(Object.entries((nodeById(start, answer(start)) as { response: object }).response).reverse()) });
	assert.deepEqual(flowChanges(start, reordered), [], "the database doesn't keep the order of fields");
	const code = insertNode(start, "code", { from: "webhook", port: "next" });
	const edited = change(code.flow, answer(start), { response: { status: 202, body: "ok", contentType: "text/plain" } });
	assert.deepEqual(
		flowChanges(start, edited).map(({ node, kind }) => [node.type, kind]),
		[
			["respond", "Changed"],
			["code", "Added"],
		],
	);
	assert.deepEqual(
		flowChanges(code.flow, start).map((item) => item.kind),
		["Removed"],
	);
});

test("FR1 the preview follows the request: values, questions and what each node adds", () => {
	const start = respondFlow();
	const set = insertNode(start, "set", { from: answer(start), port: "next" });
	const question = insertNode(change(set.flow, set.id, { fields: [{ name: "kind", value: "{{ body.type }}" }] }), "condition", { from: set.id, port: "next" });
	const flow = change(question.flow, question.id, { value: "{{ data.kind }}", operator: "equals", compare: "{{ body.type }}" });
	const run = runFlow(flow, { request, resources, stepOf: () => undefined });
	assert.equal(run.runs[question.id].port, "yes");
	assert.equal(runLine(nodeById(flow, question.id)!, run.runs[question.id]), "Yes");
	assert.equal(runLine(nodeById(flow, set.id)!, run.runs[set.id]), "Added kind");
	assert.deepEqual(run.runs[set.id].added, { kind: (requestScope(request.payload).body as { type: string }).type });
	assert.equal(run.runs[question.id].scope.method, undefined, "the method can't be read after the answer");
	assert.ok(summaryOf(nodeById(flow, question.id)!, resources).length > 0);
});

test("FR2 a test shows the server's outcome: refused, failed code and what wasn't sent", () => {
	const start = respondFlow();
	const verify = insertNode(start, "verify", { from: "webhook", port: "next" });
	const flow = change(verify.flow, verify.id, { provider: "stripe", secret: "STRIPE_SIGNING_SECRET" });
	const result = { answer: null, delivery: null, durationMs: 3 };
	const refused = runFromTest(
		flow,
		{
			...result,
			steps: [
				{ nodeId: "webhook", outcome: "next" },
				{ nodeId: verify.id, outcome: "failed" },
			],
		},
		{ request, resources },
	);
	assert.equal(refused.runs[verify.id].state, "refused");
	assert.match(resultLine(flow, refused).text, /^Refused/);
	assert.equal(runLine(nodeById(flow, verify.id)!, refused.runs[verify.id]), "Signature didn't match");

	const code = insertNode(start, "code", { from: "webhook", port: "next" });
	const broke = runFromTest(
		code.flow,
		{
			...result,
			steps: [
				{ nodeId: "webhook", outcome: "next" },
				{
					nodeId: code.id,
					outcome: "error",
					message: "x is not defined",
					line: 2,
				},
			],
		},
		{ request, resources },
	);
	assert.equal(broke.runs[code.id].state, "broke");
	assert.equal(broke.runs[code.id].line, 2);
	assert.equal(resultLine(code.flow, broke).nodeId, code.id);
	assert.equal(runLine(nodeById(code.flow, code.id)!, broke.runs[code.id]), "Stopped with an error");
	assert.equal(broke.runs[answer(start)], undefined);
});

test("FR3 a node on the path a request doesn't take still gets that request's values", () => {
	const start = respondFlow();
	const question = insertNode(start, "condition", { from: answer(start), port: "next" });
	const tell = insertNode(question.flow, "discord", { from: question.id, port: "no" });
	const flow = change(tell.flow, question.id, { value: "{{ body.type }}", operator: "exists", compare: undefined });
	const options = { request, resources, stepOf: () => undefined };
	assert.equal(runFlow(flow, options).runs[tell.id], undefined);
	const led = runFlow(flow, { ...options, toward: tell.id });
	assert.equal(led.runs[question.id].port, "no");
	assert.deepEqual(led.runs[tell.id].scope.body, request.payload.body);
});

test("FR4 the preview gives the Webhook's answer when it answers right away, and 500 where a path ends before any Respond node", () => {
	const quick = runFlow(defaultFlow(), { request, resources, stepOf: () => undefined });
	assert.equal(quick.answer?.status, 200);
	assert.equal(quick.runs.send.scope.method, undefined, "the nodes run after the answer");

	const flow = change(respondFlow(), "webhook", { response: { status: 204, body: "", contentType: "text/plain" } });
	const question = insertNode(flow, "condition", { from: "webhook", port: "next" });
	const ended = change(question.flow, question.id, { value: "{{ body.type }}", operator: "equals", compare: "never" });
	const run = runFlow(ended, { request, resources, stepOf: () => undefined });
	assert.equal(run.runs[question.id].port, "no");
	assert.equal(run.answer?.status, 500);
	assert.ok(
		setupTasks(ended, resources).some((task) => task.node.id === question.id && task.port === "no"),
		"the open end is named before publishing",
	);
});
