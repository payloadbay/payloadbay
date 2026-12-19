import { expect, test } from "bun:test";
import { defaultFlow, flowDefinition, flowProblems, flowZones, messagePayload, nodeSecrets, nodeSetup, parseFlow, upgradeFlow, type FlowDefinition, type FlowNode } from "../../packages/contracts/src/flow.ts";
import { statusShape } from "../../packages/contracts/src/flow.ts";
import { evaluateExpression, ExpressionUnknown } from "../../packages/contracts/src/flow-expression.ts";
import { attributeLine, compileFlow } from "../../packages/script-sdk/src/flow/compiler.ts";
import { generatedLine } from "../../packages/domain/src/source-map.ts";

const connection = "3f0f6f0e-7c5b-4a53-9a44-0c9b7a1d1c11";

const ok = { status: 200, contentType: "text/plain", body: "ok" };

/** Webhook, signature, answer, code, a question, then a message or the route's destination. */
function paymentFlow(change: Partial<Record<string, Partial<FlowNode>>> = {}): FlowDefinition {
	const nodes = [
		{
			id: "webhook",
			type: "webhook",
			methods: ["POST"],
			respond: "node",
		},
		{
			id: "verify",
			type: "verify",
			provider: "stripe",
			secret: "STRIPE_SIGNING_SECRET",
		},
		{
			id: "respond",
			type: "respond",
			store: true,
			response: ok,
		},
		{
			id: "amount",
			type: "code",
			label: "Format amount",
			body: "return { total: body.data.object.amount_due / 100 };",
		},
		{
			id: "failed",
			type: "condition",
			label: "Payment failed?",
			value: "{{ body.type }}",
			operator: "equals",
			compare: "invoice.payment_failed",
		},
		{
			id: "tell",
			type: "message",
			channel: "discord",
			connection,
			text: "{{ body.data.object.customer_email }} couldn't pay {{ data.total }}",
		},
		{ id: "send", type: "send", body: "event" },
		{
			id: "refuse",
			type: "respond",
			store: false,
			response: { status: 401, body: "Invalid signature", contentType: "text/plain" },
		},
	] as FlowNode[];

	return {
		version: 1,
		nodes: nodes.map((node) => ({ ...node, ...change[node.id] }) as FlowNode),
		edges: [
			{ from: "webhook", port: "next", to: "verify" },
			{ from: "verify", port: "verified", to: "respond" },
			{ from: "verify", port: "failed", to: "refuse" },
			{ from: "respond", port: "next", to: "amount" },
			{ from: "amount", port: "next", to: "failed" },
			{ from: "failed", port: "yes", to: "tell" },
			{ from: "failed", port: "no", to: "send" },
		],
	};
}

test("a new route answers 200 ok and delivers, without any generated code", () => {
	const flow = defaultFlow();
	expect(flowDefinition.safeParse(flow).success).toBe(true);
	expect(flowProblems(flow)).toEqual([]);
	const compiled = compileFlow(flow);
	expect([compiled.ingress.native, compiled.processing.native]).toEqual([true, true]);
	expect(compileFlow(flow, { trace: {} }).ingress.body).toContain("flow.step");
	flow.nodes[0] = { ...flow.nodes[0], response: { ...ok, status: 202 } } as FlowNode;
	expect(compileFlow(flow).ingress.native).toBe(false);
});

test("a Webhook that answers right away answers after the signature checks, and runs every other node after it", () => {
	const flow = paymentFlow();
	flow.nodes = flow.nodes.filter((node) => node.id !== "respond" && node.id !== "refuse").map((node) => (node.type === "webhook" ? { ...node, respond: "immediately", response: { ...ok, status: 202 } } : node));
	flow.edges = flow.edges.filter((edge) => edge.to !== "respond" && edge.from !== "respond" && edge.to !== "refuse").concat({ from: "verify", port: "verified", to: "amount" });
	expect(flowProblems(flow)).toEqual([]);
	expect(Object.fromEntries(flowZones(flow).zones)).toMatchObject({
		webhook: "waiting",
		verify: "waiting",
		amount: "after",
		tell: "after",
	});
	const compiled = compileFlow(flow);
	expect(compiled.ingress.body).toContain("status: 202");
	expect(compiled.processing.body).toContain('case "amount"');

	const answering = structuredClone(paymentFlow());
	answering.nodes[0] = { ...answering.nodes[0], respond: "immediately" } as FlowNode;
	expect(flowProblems(answering).map((problem) => problem.nodeId)).toContain("respond");
});

test("with Respond nodes every path has to answer: an open end blocks publishing and answers 500 in a test", () => {
	const flow = paymentFlow();
	flow.nodes = flow.nodes.filter((node) => node.id !== "refuse");
	flow.edges = flow.edges.filter((edge) => edge.to !== "refuse");
	expect(flowProblems(flow)).toEqual([
		{
			nodeId: "verify",
			port: "failed",
			message: "Nothing answers the sender after Verify signature on Failed",
			setup: "Add a Respond node on Failed",
		},
	]);
	const ingress = compileFlow(flow, { trace: {} }).ingress.body;
	expect(ingress).toContain('reject({ status: 500, body: "The flow ended without an answer"');
	expect(ingress).not.toContain("Invalid signature");
});

test("a Webhook that answers right away gives its answer to a failed signature too, and needs no Respond node", () => {
	const flow = paymentFlow();
	flow.nodes = flow.nodes.filter((node) => node.id !== "respond" && node.id !== "refuse").map((node) => (node.type === "webhook" ? { ...node, respond: "immediately", response: { ...ok, status: 202 } } : node));
	flow.edges = flow.edges.filter((edge) => edge.to !== "respond" && edge.from !== "respond" && edge.to !== "refuse").concat({ from: "verify", port: "verified", to: "amount" });
	expect(flowProblems(flow)).toEqual([]);
	expect(compileFlow(flow).ingress.body).toContain('respondOnly({ status: 202, body: "ok"');
});

test("a flow saved before the Webhook had its answer setting gets a visible Respond node where Verify answered on its own", () => {
	const old = paymentFlow();
	old.nodes = old.nodes.filter((node) => node.id !== "refuse");
	old.edges = old.edges.filter((edge) => edge.to !== "refuse");
	old.nodes[0] = { id: "webhook", type: "webhook", methods: ["POST"] };
	old.nodes[1] = { ...old.nodes[1], failure: { status: 403, body: "Bad signature" } } as FlowNode;
	const upgraded = upgradeFlow(old);
	expect(upgraded.nodes[0]).toMatchObject({ respond: "node" });
	expect(upgraded.nodes[1]).not.toHaveProperty("failure");
	expect(upgraded.edges).toContainEqual({ from: "verify", port: "failed", to: "verify_failed" });
	expect(upgraded.nodes.find((node) => node.id === "verify_failed")).toMatchObject({ type: "respond", store: false, response: { status: 403, body: "Bad signature" } });
	expect(upgradeFlow(upgraded)).toBe(upgraded);
	expect(parseFlow(old).flow).toEqual(upgraded);
});

test("a complete flow has no problems, and nodes after the answer run in the background", () => {
	const flow = paymentFlow();
	expect(flowProblems(flow)).toEqual([]);
	const { zones } = flowZones(flow);
	expect(Object.fromEntries(zones)).toMatchObject({
		webhook: "waiting",
		verify: "waiting",
		respond: "answer",
		amount: "after",
		tell: "after",
	});
});

test("an unfinished draft is valid, and every missing setting is named in a few words", () => {
	const flow = paymentFlow({ verify: { provider: undefined, secret: "" }, tell: { connection: null, text: "" }, failed: { value: "", compare: "" } } as never);
	const parsed = parseFlow(flow);
	expect(parsed.flow).toBeDefined();
	expect(parsed.problems.map((problem) => [problem.nodeId, problem.setup])).toEqual([
		["verify", "Choose a provider"],
		["failed", "Set the condition"],
		["tell", "Connect Discord"],
	]);
	expect(
		nodeSetup({
			id: "a",
			type: "verify",
			provider: "stripe",
			secret: "",
		}),
	).toBe("Add signing secret");
	expect(
		nodeSetup({
			id: "a",
			type: "message",
			channel: "slack",
			connection,
			text: " ",
		}),
	).toBe("Write the message");
	expect(nodeSetup({ id: "a", type: "set", fields: [] })).toBe("Add a field");
	expect(
		nodeSetup({
			id: "a",
			type: "condition",
			value: "fixed",
			operator: "equals",
			compare: "other",
		}),
	).toBe("Use a value from the request");
});

test("an open end is fine: the path just ends there", () => {
	const flow = paymentFlow();
	flow.nodes = flow.nodes.filter((node) => node.id !== "send");
	flow.edges = flow.edges.filter((edge) => edge.to !== "send");
	expect(flowProblems(flow)).toEqual([]);
	expect(compileFlow(flow).processing.body).toContain("The path ended without sending");
});

test("request headers can be read in the background, the method can't", () => {
	expect(flowProblems(paymentFlow({ tell: { text: "{{ headers.x-shop }}" } as never }))).toEqual([]);
	expect(flowProblems(paymentFlow({ tell: { text: "{{ method }}" } as never }))[0]?.setup).toBeUndefined();
	expect(flowProblems(paymentFlow({ tell: { text: "{{ method }}" } as never }))).toHaveLength(1);
});

test("code and signature nodes name the secrets they read", () => {
	expect(
		nodeSecrets({
			id: "a",
			type: "verify",
			provider: "stripe",
			secret: "SIGNING",
		}),
	).toEqual(["SIGNING"]);
	expect(nodeSecrets({ id: "a", type: "code", body: 'return { a: secrets.API_KEY, b: secrets["OTHER"], c: mysecrets.NOPE, d: ctx.secrets.API_KEY };' })).toEqual(["API_KEY", "OTHER"]);
});

test("messages can't mention everyone, whatever the request holds", () => {
	expect(messagePayload("discord", "@everyone")).toEqual({ content: "@everyone", allowed_mentions: { parse: [] } });
	expect(messagePayload("slack", "<!channel> hi")).toEqual({ text: "&lt;!channel> hi" });
	expect(messagePayload("teams", "hi")).toMatchObject({ type: "message", attachments: [{ content: { type: "AdaptiveCard", body: [{ text: "hi" }] } }] });
});

test("generated code is the same for the same flow, and lines point at the node's own code", () => {
	const compiled = compileFlow(paymentFlow({ amount: { body: "const total = 1;\nreturn { total };" } as never }));
	expect(compileFlow(paymentFlow({ amount: { body: "const total = 1;\nreturn { total };" } as never }))).toEqual(compiled);
	const region = compiled.processing.regions.find((candidate) => candidate.nodeId === "amount")!;
	expect(compiled.processing.body.split("\n")[region.start]).toBe("return { total };");
	expect(attributeLine(compiled.processing.regions, region.start + 1)).toEqual({ nodeId: "amount", line: 2 });
	expect(attributeLine(compiled.processing.regions, 1)).toBeUndefined();
	expect(compiled.processing.body).not.toContain("__traced");
});

test("code written for the old context keeps it", () => {
	expect(compileFlow(paymentFlow({ amount: { body: "ctx.log.info(String(data.a));" } as never })).processing.body).toContain("__code_amount(ctx: ProcessingContext, data");
	expect(compileFlow(paymentFlow()).processing.body).toContain("__code_amount({ body, headers");
});

test("a stack frame is traced back to the line of the stage body", () => {
	const body = "a\nb\nc";
	const content = `header\n${body}\n`;
	// Line 1 of the bundle comes from line 1 of the source, line 2 from line 3.
	const map = { mappings: "AAAA;AAEA", sourcesContent: [content] };
	expect(generatedLine("Error: x\n at f (worker/bundle.js:2:5)", map, body)).toBe(2);
	expect(generatedLine("Error: x\n at f (main.js:2:5)", map, body)).toBeUndefined();
});

test("a question can compare with a value of the request, not only with fixed text", () => {
	const flow = paymentFlow({ failed: { compare: "{{ data.expected }}" } as Partial<FlowNode> });
	expect(flowProblems(flow)).toEqual([]);
	expect(compileFlow(flow).processing.body).toContain('__text(__field(__scope(), "data.expected"))');
});

test("{{ }} holds JavaScript: values are worked out per request, and mistakes are named before publishing", () => {
	const flow = paymentFlow({ respond: { response: { status: "{{ headers.signature ? 200 : 401 }}", body: "{{ body.data.object.lines.map((line) => line.sku).join(', ') }}", contentType: "text/plain" } } } as never);
	expect(flowProblems(flow)).toEqual([]);
	const ingress = compileFlow(flow).ingress.body;
	expect(ingress).toContain("__status(__expr(__scope()");
	expect(ingress).toContain("(line) => line.sku");
	expect(compileFlow(paymentFlow()).processing.body).toMatch(/JSON\.stringify\(\(__text\([^\n]*\)\.slice\(0, 2000\)\)/);

	const broken = paymentFlow({ tell: { text: "{{ body.amount_due * }}" }, failed: { value: "{{ secrets.KEY }}" } } as never);
	expect(flowProblems(broken).map((problem) => problem.nodeId)).toEqual(["failed", "tell"]);
	expect(flowProblems(broken)[0].message).toContain("secrets isn't known here");
	expect(flowProblems(paymentFlow({ tell: { text: "{{ (body.total = 1) }}" } } as never))[0].message).toContain("can't assign values");
	expect(flowProblems(paymentFlow({ respond: { response: { status: "401{{ 402 }}", body: "", contentType: "text/plain" } } } as never))).toEqual([{ nodeId: "respond", message: statusShape }]);
});

test("the editor works expressions out without running code", () => {
	const scope = {
		body: {
			type: "invoice.paid",
			lines: [
				{ sku: "A-1", qty: 2 },
				{ sku: "B-2", qty: 1 },
			],
		},
		headers: { "x-shop": "north", signature: "abc" },
		data: { total: 49 },
	};
	expect(evaluateExpression("headers.x-shop", scope)).toBe("north");
	expect(evaluateExpression("body.missing.deeper", scope)).toBeUndefined();
	expect(evaluateExpression("headers.signature ? 200 : 401", scope)).toBe(200);
	expect(evaluateExpression("body.lines.map((line) => line.sku).join(', ')", scope)).toBe("A-1, B-2");
	expect(evaluateExpression("body.lines.reduce((sum, line) => sum + line.qty, 0)", scope)).toBe(3);
	expect(evaluateExpression("`${body.type.toUpperCase()} ${Math.round(data.total * 1.19)}`", scope)).toBe("INVOICE.PAID 58");
	expect(evaluateExpression("body.nothing?.deeper ?? 'none'", scope)).toBe("none");
	expect(() => evaluateExpression("body.lines.sort()", scope)).toThrow(ExpressionUnknown);
	expect(() => evaluateExpression('body.lines["constructor"]', scope)).toThrow("constructor can't be used");
	expect(evaluateExpression("body.lines.constructor", scope)).toBeUndefined();
	expect(() => evaluateExpression("body.nothing.deeper + 1", scope)).toThrow("Cannot read properties of undefined");
});
