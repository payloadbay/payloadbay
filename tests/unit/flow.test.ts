import { expect, test } from "bun:test";
import { defaultFlow, flowDefinition, flowNodeCatalog, flowProblems, httpMethods, laneIsNative, parseFlow, type FlowDefinition, type FlowNode } from "../../packages/contracts/src/flow.ts";
import { attributeLine, compileFlow, flowFromScripts } from "../../packages/script-sdk/src/flow/compiler.ts";

const at = { x: 0, y: 0 };

/** A flow with every ingress step kind: verify, condition, code and three responses. */
function verifiedFlow(): FlowDefinition {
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
				body: 'import { tag } from "@shared/helpers";\nreturn ctx.continue({ request: { headers: { "x-tag": tag(ctx.request.method) } } });',
			},
			{
				id: "accept",
				type: "respond",
				lane: "ingress",
				position: at,
				action: "accept",
				response: { status: 202, body: "queued", contentType: "text/plain" },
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
				targets: ["production"],
			},
		],
		edges: [
			{ from: "webhook", port: "next", to: "verify" },
			{ from: "verify", port: "verified", to: "kind" },
			{ from: "kind", port: "yes", to: "tag" },
			{ from: "kind", port: "no", to: "ignore" },
			{ from: "tag", port: "next", to: "accept" },
			{ from: "event", port: "next", to: "deliver" },
		],
	};
}

test("FL1 the default flow is valid and both lanes are the built-in behavior", () => {
	const flow = defaultFlow();
	expect(flowDefinition.safeParse(flow).success).toBe(true);
	expect(flowProblems(flow)).toEqual([]);
	expect(laneIsNative(flow, "ingress")).toBe(true);
	expect(laneIsNative(flow, "processing")).toBe(true);
	const compiled = compileFlow(flow);
	expect(compiled.ingress).toEqual({
		body: "",
		native: true,
		regions: [],
		sharedBindings: [],
	});
	expect(compiled.processing.native).toBe(true);
	// A route that runs scripts anyway gets explicit code for the same behavior.
	const explicit = compileFlow(flow, { allowNative: false });
	expect(explicit.ingress.native).toBe(false);
	expect(explicit.ingress.body).toContain('return __ctx.accept({ event: { body: __ctx.request.body, contentType: __ctx.request.contentType }, response: { status: 200, body: "ok", headers: {"content-type":"text/plain"} } });');
	for (const method of httpMethods) expect(explicit.ingress.body).toContain(`export async function ${method}(ctx: IngressContext)`);
	expect(explicit.processing.body).toContain("export default async function processEvent(ctx: ProcessingContext)");
});

test("FL2 a changed response or a chosen target is no longer built in", () => {
	const flow = defaultFlow();
	const respond = flow.nodes[1] as Extract<FlowNode, { type: "respond" }>;
	respond.response.status = 202;
	expect(laneIsNative(flow, "ingress")).toBe(false);
	const deliver = flow.nodes[3] as Extract<FlowNode, { type: "deliver" }>;
	deliver.targets = ["production"];
	expect(laneIsNative(flow, "processing")).toBe(false);
	const narrowed = defaultFlow();
	(narrowed.nodes[0] as Extract<FlowNode, { type: "webhook" }>).methods = ["POST"];
	expect(laneIsNative(narrowed, "ingress")).toBe(false);
});

test("FL3 the schema rejects unknown steps, bad ids and conditions without a value", () => {
	expect(
		parseFlow({
			version: 1,
			nodes: [
				{
					id: "1bad",
					type: "webhook",
					lane: "ingress",
					position: at,
					methods: ["POST"],
				},
			],
			edges: [],
		}).flow,
	).toBeUndefined();
	expect(
		parseFlow({
			version: 1,
			nodes: [
				{
					id: "a",
					type: "transform",
					lane: "ingress",
					position: at,
				},
				{
					id: "b",
					type: "event",
					lane: "processing",
					position: at,
				},
			],
			edges: [],
		}).flow,
	).toBeUndefined();
	const missingValue = parseFlow({
		...defaultFlow(),
		nodes: [
			...defaultFlow().nodes,
			{
				id: "c",
				type: "condition",
				lane: "ingress",
				position: at,
				when: { source: "header", field: "x-kind", operator: "equals" },
			},
		],
	});
	expect(missingValue.flow).toBeUndefined();
	expect(missingValue.problems[0]).toEqual({ nodeId: "c", message: "when.value: Provide a value to compare with" });
	expect(
		parseFlow({
			...defaultFlow(),
			nodes: [
				...defaultFlow().nodes,
				{
					id: "c",
					type: "respond",
					lane: "ingress",
					position: at,
					action: "accept",
					response: {
						status: 200,
						body: "",
						contentType: "text/plain",
						headers: { "Content-Type": "text/html" },
					},
				},
			],
		}).flow,
	).toBeUndefined();
});

test("FL4 graph problems name the step they belong to", () => {
	const flow = verifiedFlow();
	expect(flowProblems(flow)).toEqual([]);

	const messages = (changed: (flow: FlowDefinition) => void) => {
		const copy = structuredClone(flow);
		changed(copy);

		return flowProblems(copy);
	};

	expect(messages((f) => f.edges.splice(2, 1))).toEqual([
		{ nodeId: "kind", port: "yes", message: "Connect the Yes outlet of Condition" },
		{ nodeId: "tag", message: "Code isn't connected to the flow" },
		{ nodeId: "accept", message: "Respond isn't connected to the flow" },
	]);
	expect(messages((f) => f.edges.push({ from: "kind", port: "yes", to: "ignore" }))).toEqual([{ nodeId: "kind", port: "yes", message: "The Yes outlet of Condition connects twice" }]);
	expect(messages((f) => f.edges.push({ from: "tag", port: "later", to: "ignore" }))).toEqual([{ nodeId: "tag", message: "Code has no later outlet" }]);
	expect(messages((f) => f.edges.push({ from: "accept", port: "next", to: "deliver" }))).toEqual([{ nodeId: "accept", message: "Respond has no next outlet" }]);
	expect(messages((f) => (f.edges[4] = { from: "tag", port: "next", to: "deliver" }))).toEqual([
		{ nodeId: "tag", port: "next", message: "Code can't connect to a step of the other lane" },
		{ nodeId: "accept", message: "Respond isn't connected to the flow" },
	]);
	expect(messages((f) => (f.edges[4] = { from: "tag", port: "next", to: "webhook" }))).toEqual([
		{ nodeId: "webhook", message: "Nothing can lead into Webhook received" },
		{ nodeId: "accept", message: "Respond isn't connected to the flow" },
	]);
	expect(messages((f) => (f.edges[4] = { from: "tag", port: "next", to: "kind" }))).toEqual([
		{ nodeId: "kind", message: "Condition leads back to itself" },
		{ nodeId: "accept", message: "Respond isn't connected to the flow" },
	]);
	expect(messages((f) => f.edges.push({ from: "tag", port: "next", to: "gone" }))).toEqual([{ nodeId: "tag", message: "A connection points to a step that doesn't exist" }]);
	expect(messages((f) => f.nodes.splice(0, 1))).toEqual([
		{ message: "The flow needs a Webhook received step" },
		{ nodeId: "verify", message: "A connection points to a step that doesn't exist" },
		{ nodeId: "verify", message: "Verify signature isn't connected to the flow" },
		{ nodeId: "kind", message: "Condition isn't connected to the flow" },
		{ nodeId: "tag", message: "Code isn't connected to the flow" },
		{ nodeId: "accept", message: "Respond isn't connected to the flow" },
		{ nodeId: "ignore", message: "Respond isn't connected to the flow" },
	]);
	expect(
		messages((f) =>
			f.nodes.push({
				id: "second",
				type: "event",
				lane: "processing",
				position: at,
			}),
		),
	).toEqual([
		{ nodeId: "second", message: "Only one Event accepted step is allowed" },
		{ nodeId: "second", port: "next", message: "Connect the Next outlet of Event accepted" },
	]);
	expect(messages((f) => f.nodes.push({ ...f.nodes[7] }))).toEqual([{ nodeId: "deliver", message: "Two steps share the id deliver" }]);
	expect(messages((f) => (f.nodes[1].lane = "processing"))).toEqual([
		{ nodeId: "verify", message: "Verify signature can't be used after acknowledging" },
		{ nodeId: "webhook", port: "next", message: "Webhook received can't connect to a step of the other lane" },
		{ nodeId: "verify", port: "verified", message: "Verify signature can't connect to a step of the other lane" },
	]);
	expect(messages((f) => ((f.nodes[2] as Extract<FlowNode, { type: "condition" }>).when = { source: "metadata", field: "kind", operator: "exists" }))).toEqual([{ nodeId: "kind", message: "Metadata field isn't available while the sender waits" }]);
	expect(messages((f) => ((f.nodes[1] as Extract<FlowNode, { type: "verify" }>).header = "x-signature"))).toEqual([{ nodeId: "verify", message: "Only the HMAC provider takes a header name" }]);
	expect(
		messages((f) =>
			f.nodes.push({
				id: "file",
				type: "script",
				lane: "processing",
				position: at,
				body: "return ctx.complete();",
			}),
		),
	).toEqual([
		{ nodeId: "file", message: "Script file must be the only step after the start of its lane" },
		{ nodeId: "file", message: "Script file isn't connected to the flow" },
	]);
	// A failed outlet may stay open: the verification then answers with its failure response.
	expect(flowNodeCatalog.verify.ports.find((port) => port.id === "failed")?.required).toBe(false);
});

test("FL5 the ingress lane compiles to method handlers with the steps in order, deterministically", () => {
	const flow = verifiedFlow();
	const first = compileFlow(flow);
	const second = compileFlow(structuredClone(flow));
	expect(second).toEqual(first);
	const { ingress, processing } = first;
	expect(ingress.native).toBe(false);
	expect(ingress.sharedBindings).toEqual(["helpers"]);
	expect(ingress.body.startsWith('import { tag } from "@shared/helpers";\n')).toBe(true);
	expect(ingress.body).toContain("export async function POST(ctx: IngressContext)");
	expect(ingress.body).not.toContain("export async function GET(");
	expect(ingress.body).toContain("async function __verifyStripe(");
	expect(ingress.body).not.toContain("async function __verifyTwitch(");
	expect(ingress.body).toContain('const __secret = __ctx.secrets["STRIPE_WEBHOOK_SECRET"];');
	expect(ingress.body).toContain('__matches("equals", __field(__json(__ctx.request.body), "type"), "charge.succeeded")');
	expect(ingress.body).toContain('__ctx.log.info("flow.step", { step: "kind", outcome: __matched ? "yes" : "no" });');
	expect(ingress.body).toContain('return __ctx.accept({ event: { body: __ctx.request.body, contentType: __ctx.request.contentType, metadata: {"kind":"charge"} }, response: { status: 202, body: "queued", headers: {"content-type":"text/plain"} } });');
	expect(ingress.body).toContain('return __ctx.respondOnly({ status: 200, body: "ignored", headers: {"content-type":"text/plain"} });');
	// The unconnected failed outlet answers with the default failure.
	expect(ingress.body).toContain('return __ctx.reject({ status: 401, body: "Invalid signature", headers: { "content-type": "text/plain" } });');
	// The code step keeps its lines, with the hoisted import replaced by a blank line, and the region points at them.
	const lines = ingress.body.split("\n");
	expect(ingress.regions).toEqual([{ nodeId: "tag", start: ingress.regions[0].start, end: ingress.regions[0].start + 1 }]);
	expect(lines[ingress.regions[0].start - 2]).toBe("async function __code_tag(ctx: IngressMiddlewareContext): Promise<IngressMiddlewareDecision> {");
	expect(lines[ingress.regions[0].start - 1]).toBe("");
	expect(lines[ingress.regions[0].start]).toBe('return ctx.continue({ request: { headers: { "x-tag": tag(ctx.request.method) } } });');
	expect(attributeLine(ingress.regions, ingress.regions[0].start + 1)).toEqual({ nodeId: "tag", line: 2 });
	expect(attributeLine(ingress.regions, 1)).toBeUndefined();

	expect(processing.native).toBe(false);
	expect(processing.body).toContain('__ctx.setTarget("production");');
	expect(processing.body).toContain("return __changed ? __ctx.complete({ event: { body: __ctx.event.body, contentType: __ctx.event.contentType } }) : __ctx.complete();");
});

test("FL6 processing steps compile to the middleware contract with drop and retry endings", () => {
	const flow: FlowDefinition = {
		version: 1,
		nodes: [
			{
				id: "webhook",
				type: "webhook",
				lane: "ingress",
				position: at,
				methods: [...httpMethods],
			},
			{
				id: "respond",
				type: "respond",
				lane: "ingress",
				position: at,
				action: "accept",
				response: { status: 200, body: "ok", contentType: "text/plain" },
			},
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
				id: "shape",
				type: "code",
				lane: "processing",
				position: at,
				body: 'return ctx.continue({ event: { body: JSON.stringify({ wrapped: true }), contentType: "application/json" } });',
			},
			{
				id: "busy",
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
			{ from: "test", port: "no", to: "shape" },
			{ from: "shape", port: "next", to: "busy" },
			{ from: "busy", port: "yes", to: "retry" },
			{ from: "busy", port: "no", to: "deliver" },
		],
	};
	expect(flowProblems(flow)).toEqual([]);
	const { ingress, processing } = compileFlow(flow);
	expect(ingress.native).toBe(true);
	expect(processing.body).toContain('__matches("equals", __field(__ctx.event.metadata, "livemode"), "false")');
	expect(processing.body).toContain('return __ctx.fail({ reason: "Test events are not delivered" });');
	expect(processing.body).toContain('return __ctx.retry({ reason: "XML is converted later", delayMs: 60000 });');
	expect(processing.body).toContain("async function __code_shape(ctx: ProcessingMiddlewareContext): Promise<ProcessingMiddlewareDecision> {");
	expect(processing.body).toContain("__ctx = __patchEvent(__ctx, __outcome.patch);");
	expect(processing.body).not.toContain("__verify");
});

test("FL7 scripts of an existing route become Script file steps and compile back to the same bodies", () => {
	const ingress = 'export async function POST(ctx: IngressContext): Promise<IngressDecision> {\n\treturn ctx.accept({ event: { body: ctx.request.body, contentType: ctx.request.contentType }, response: { status: 200, body: "ok" } });\n}\n';
	const converted = flowFromScripts({ ingress, processing: "" });
	expect(flowProblems(converted)).toEqual([]);
	expect(converted.nodes.map((node) => node.type)).toEqual(["webhook", "script", "event", "deliver"]);
	const compiled = compileFlow(converted);
	expect(compiled.ingress).toEqual({
		body: ingress,
		native: false,
		regions: [{ nodeId: "ingress_script", start: 1, end: 4 }],
		sharedBindings: [],
	});
	expect(compiled.processing.native).toBe(true);
	const helpers = flowFromScripts({ ingress: "", processing: 'import * as shape from "@shared/shape";\nexport default async function processEvent(ctx: ProcessingContext): Promise<ProcessingDecision> {\n\treturn ctx.complete(shape.wrap(ctx));\n}\n' });
	expect(compileFlow(helpers).processing.sharedBindings).toEqual(["shape"]);
	expect(flowFromScripts({ ingress: "  \n", processing: "" })).toEqual(defaultFlow());
});
