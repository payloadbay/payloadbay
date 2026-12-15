import { flowNodeCatalog, httpMethods, laneIsNative, laneOf, nextOf, nodeTitle, type FlowCondition, type FlowDefinition, type FlowLane, type FlowNode, type FlowNodeOf, type FlowResponse } from "../../../contracts/src/flow.ts";
import { flowRuntime, flowRuntimeDependencies, flowRuntimeOrder, type FlowRuntimeHelper } from "./runtime.ts";

/** Where a step's own code sits in the generated stage body (1-based, inclusive lines), so compile errors point at the step. */
export type FlowRegion = { nodeId: string; start: number; end: number };

export type LaneCompilation = {
	/** The stage script; empty when the lane is the built-in behavior and the route may run without an executor. */
	body: string;
	native: boolean;
	regions: FlowRegion[];
	/** Helper modules the lane imports, by name. */
	sharedBindings: string[];
};

export type FlowCompilation = Record<FlowLane, LaneCompilation>;

export type CompileFlowOptions = {
	/** Whether a built-in lane may stay empty (routes that deliver to a target group); otherwise every lane gets a script. */
	allowNative?: boolean;
};

const quote = (value: unknown) => JSON.stringify(value);

const text = `{ "content-type": "text/plain" }`;

/** `import ... from "@shared/..."` lines, wherever they stand in a body: the compiler hoists them to the module header. */
const importLine = /^\s*import\s[^;\n]*?\sfrom\s*(["'])([^"'\n]+)\1\s*;?\s*$/;

function hoistImports(body: string, imports: Set<string>) {
	const kept: string[] = [];
	for (const line of body.split("\n")) {
		const match = importLine.exec(line);
		if (match && match[2].startsWith("@shared/")) {
			imports.add(line.trim().replace(/;?$/, ";"));
			kept.push("");
		} else kept.push(line);
	}

	return kept;
}

function sharedNames(imports: Iterable<string>) {
	const names = new Set<string>();
	for (const line of imports) {
		const match = /from\s*["']@shared\/([^"']+)["']/.exec(line);
		if (match) names.add(match[1]);
	}

	return [...names].sort();
}

function responseLiteral(response: FlowResponse) {
	const headers = { "content-type": response.contentType, ...(response.headers ?? {}) };

	return `{ status: ${response.status}, body: ${quote(response.body)}, headers: ${quote(headers)} }`;
}

function conditionExpression(when: FlowCondition, lane: FlowLane, helpers: Set<FlowRuntimeHelper>) {
	helpers.add("matches");
	const expected = "value" in when && when.value !== undefined ? ", " + quote(when.value) : "";
	switch (when.source) {
		case "header":
			helpers.add("header");

			return `__matches(${quote(when.operator)}, __header(__ctx.request.headers, ${quote(when.field)})${expected})`;
		case "method":
			return `__matches(${quote(when.operator)}, __ctx.request.method.toUpperCase(), ${quote(when.value)})`;
		case "content_type":
			return `__matches(${quote(when.operator)}, ${lane === "ingress" ? "__ctx.request.contentType" : "__ctx.event.contentType"}${expected})`;
		case "body":
			helpers.add("json");
			helpers.add("field");

			return `__matches(${quote(when.operator)}, __field(__json(${lane === "ingress" ? "__ctx.request.body" : "__ctx.event.body"}), ${quote(when.field)})${expected})`;
		case "metadata":
			helpers.add("field");

			return `__matches(${quote(when.operator)}, __field(__ctx.event.metadata, ${quote(when.field)})${expected})`;
	}
}

function trace(id: string, outcome: string) {
	return `__ctx.log.info("flow.step", { step: ${quote(id)}, outcome: ${outcome} });`;
}

/** A lane's `case` for one step; `go(port)` hands control to the connected step or ends the lane when none is connected. */
function stepCase(node: FlowNode, flow: FlowDefinition, helpers: Set<FlowRuntimeHelper>, lane: FlowLane) {
	const lines: string[] = [];

	const go = (port: string, fallback: string) => {
		const next = nextOf(flow, node.id, port);

		return next ? `__step = ${quote(next)};\nbreak;` : fallback;
	};

	const reject = (status: number, body: string) => `return __ctx.reject({ status: ${status}, body: ${quote(body)}, headers: ${text} });`;

	switch (node.type) {
		case "webhook":
		case "event":
			lines.push(go("next", lane === "ingress" ? reject(500, "The flow has no step after the start") : `return __ctx.fail({ reason: "The flow has no step after the start" });`));
			break;
		case "verify": {
			const helper = node.provider === "stripe" ? "verifyStripe" : node.provider === "twitch" ? "verifyTwitch" : "verifyHmac";
			helpers.add(helper);
			const failure = node.failure ?? { status: 401, body: "Invalid signature" };
			lines.push(`const __secret = __ctx.secrets[${quote(node.secret)}];`);
			lines.push(`if (!__secret) {`, trace(node.id, quote("missing_secret")), reject(503, "Signing secret is not configured"), `}`);
			lines.push(`const __signature = await __${helper}(__ctx.request, __secret${node.provider === "hmac" ? ", " + quote(node.header ?? "x-payloadbay-signature") : ""});`);
			lines.push(trace(node.id, "__signature.kind"));
			lines.push(`if (__signature.kind === "respond") return __ctx.respondOnly(__signature.response);`);
			lines.push(`if (__signature.kind === "verified") {`, go("verified", reject(500, "The flow has no step after the verification")), `}`);
			lines.push(go("failed", reject(failure.status, failure.body)));
			break;
		}

		case "condition":
			lines.push(`const __matched = ${conditionExpression(node.when, lane, helpers)};`);
			lines.push(trace(node.id, `__matched ? "yes" : "no"`));
			lines.push(`if (__matched) {`, go("yes", lane === "ingress" ? reject(500, "The condition has no yes path") : `return __ctx.fail({ reason: "The condition has no yes path" });`), `}`);
			lines.push(go("no", lane === "ingress" ? reject(500, "The condition has no no path") : `return __ctx.fail({ reason: "The condition has no no path" });`));
			break;
		case "code": {
			helpers.add(lane === "ingress" ? "patchRequest" : "patchEvent");
			const patchType = lane === "ingress" ? "IngressMiddlewarePatch" : "ProcessingMiddlewarePatch";
			const decisionType = lane === "ingress" ? "IngressMiddlewareDecision" : "ProcessingMiddlewareDecision";
			lines.push(`const __outcome = await __code_${node.id}({ ...__ctx, continue: (patch?: ${patchType}): ${decisionType} => ({ kind: "continue", ...(patch === undefined ? {} : { patch }) }) });`);
			lines.push(trace(node.id, "__outcome.kind"));
			lines.push(`if (__outcome.kind !== "continue") return __outcome;`);
			if (lane === "ingress") lines.push(`__ctx = __patchRequest(__ctx, __outcome.patch);`);
			else lines.push(`if (__outcome.patch?.event?.body !== undefined || __outcome.patch?.event?.contentType !== undefined) __changed = true;`, `__ctx = __patchEvent(__ctx, __outcome.patch);`);
			lines.push(go("next", lane === "ingress" ? reject(500, `${nodeTitle(node)} continued, but nothing follows it`) : `return __ctx.fail({ reason: ${quote(`${nodeTitle(node)} continued, but nothing follows it`)} });`));
			break;
		}

		case "respond":
			lines.push(trace(node.id, quote(node.action)));
			if (node.action === "accept") lines.push(`return __ctx.accept({ event: { body: __ctx.request.body, contentType: __ctx.request.contentType${node.metadata ? `, metadata: ${quote(node.metadata)}` : ""} }, response: ${responseLiteral(node.response)} });`);
			else lines.push(`return __ctx.${node.action}(${responseLiteral(node.response)});`);
			break;
		case "deliver":
			lines.push(trace(node.id, quote("deliver")));
			if (node.targets) lines.push(`__ctx.setTarget(${node.targets.map(quote).join(", ")});`);
			lines.push(`return __changed ? __ctx.complete({ event: { body: __ctx.event.body, contentType: __ctx.event.contentType } }) : __ctx.complete();`);
			break;
		case "drop":
			lines.push(trace(node.id, quote("drop")), `return __ctx.fail({ reason: ${quote(node.reason)} });`);
			break;
		case "retry":
			lines.push(trace(node.id, quote("retry")), `return __ctx.retry({ reason: ${quote(node.reason)}${node.delayMs === undefined ? "" : `, delayMs: ${node.delayMs}`} });`);
			break;
		case "script":
			break;
	}

	return [`case ${quote(node.id)}: {`, ...lines.flatMap((line) => line.split("\n")).map((line) => "\t" + line), `}`];
}

function indent(lines: string[], depth: number) {
	return lines.map((line) => (line ? "\t".repeat(depth) + line : line));
}

function orderedHelpers(used: Set<FlowRuntimeHelper>) {
	const wanted = new Set<FlowRuntimeHelper>();

	const add = (helper: FlowRuntimeHelper) => {
		for (const dependency of flowRuntimeDependencies[helper] ?? []) add(dependency);
		wanted.add(helper);
	};

	for (const helper of used) add(helper);

	return flowRuntimeOrder.filter((helper) => wanted.has(helper));
}

function compileLane(flow: FlowDefinition, lane: FlowLane, allowNative: boolean): LaneCompilation {
	const { nodes } = laneOf(flow, lane);
	const script = nodes.find((node) => node.type === "script") as FlowNodeOf<"script"> | undefined;
	if (script) {
		const lines = script.body.split("\n");

		return {
			body: script.body,
			native: false,
			regions: [{ nodeId: script.id, start: 1, end: lines.length }],
			sharedBindings: sharedNames(lines.filter((line) => importLine.test(line))),
		};
	}

	if (allowNative && laneIsNative(flow, lane))
		return {
			body: "",
			native: true,
			regions: [],
			sharedBindings: [],
		};

	const start = nodes.find((node) => flowNodeCatalog[node.type].start)!;
	const helpers = new Set<FlowRuntimeHelper>();
	const imports = new Set<string>();
	const regions: FlowRegion[] = [];
	const ctxType = lane === "ingress" ? "IngressContext" : "ProcessingContext";
	const decisionType = lane === "ingress" ? "IngressDecision" : "ProcessingDecision";

	const cases = nodes.flatMap((node) => stepCase(node, flow, helpers, lane));

	const functions: string[] = [];
	const codeNodes = nodes.filter((node): node is FlowNodeOf<"code"> => node.type === "code");
	const codeBodies = new Map(codeNodes.map((node) => [node.id, hoistImports(node.body, imports)]));

	const header = [...imports].sort();
	const out: string[] = [...header, ...(header.length ? [""] : [])];
	out.push(`/* Generated from this route's flow. Change the flow, not this file. */`, "");
	for (const helper of orderedHelpers(helpers)) out.push(...flowRuntime[helper].split("\n"), "");
	for (const node of codeNodes) {
		out.push(`async function __code_${node.id}(ctx: ${lane === "ingress" ? "IngressMiddlewareContext" : "ProcessingMiddlewareContext"}): Promise<${lane === "ingress" ? "IngressMiddlewareDecision" : "ProcessingMiddlewareDecision"}> {`);
		const body = codeBodies.get(node.id)!;
		regions.push({ nodeId: node.id, start: out.length + 1, end: out.length + body.length });
		out.push(...body, "}", "");
	}

	functions.push(`async function __flow(ctx: ${ctxType}): Promise<${decisionType}> {`);
	functions.push(`\tlet __ctx: ${ctxType} = ctx;`);
	if (lane === "processing") functions.push(`\tlet __changed = false;`);
	functions.push(`\tlet __step = ${quote(start.id)};`);
	functions.push(`\tfor (let __hop = 0; __hop < 64; __hop++) {`, `\t\tswitch (__step) {`);
	functions.push(...indent(cases, 3));
	functions.push(`\t\t\tdefault:`, `\t\t\t\t${lane === "ingress" ? `return __ctx.reject({ status: 500, body: "The flow has no step " + __step, headers: ${text} });` : `return __ctx.fail({ reason: "The flow has no step " + __step });`}`);
	functions.push(`\t\t}`, `\t}`, "");
	functions.push(`\t${lane === "ingress" ? `return __ctx.reject({ status: 500, body: "The flow didn't finish", headers: ${text} });` : `return __ctx.fail({ reason: "The flow didn't finish" });`}`, `}`, "");
	out.push(...functions);
	if (lane === "ingress") {
		const methods = (start as FlowNodeOf<"webhook">).methods;
		for (const method of httpMethods) if (methods.includes(method)) out.push(`export async function ${method}(ctx: IngressContext): Promise<IngressDecision> {`, `\treturn __flow(ctx);`, `}`, "");
	} else out.push(`export default async function processEvent(ctx: ProcessingContext): Promise<ProcessingDecision> {`, `\treturn __flow(ctx);`, `}`, "");

	while (out.length && out[out.length - 1] === "") out.pop();

	return {
		body: out.join("\n") + "\n",
		native: false,
		regions,
		sharedBindings: sharedNames(imports),
	};
}

/**
 * Turns a valid flow into the route's two stage scripts. The result is deterministic: the same flow always yields the
 * same bodies, so a saved flow and its drafts stay in step. Call `flowProblems` first; a flow with problems is not
 * compiled.
 */
export function compileFlow(flow: FlowDefinition, options: CompileFlowOptions = {}): FlowCompilation {
	const allowNative = options.allowNative ?? true;

	return { ingress: compileLane(flow, "ingress", allowNative), processing: compileLane(flow, "processing", allowNative) };
}

/** The step a compile diagnostic belongs to, with the line inside that step's own code; undefined for generated glue. */
export function attributeLine(regions: FlowRegion[], line: number) {
	const region = regions.find((candidate) => line >= candidate.start && line <= candidate.end);

	return region ? { nodeId: region.nodeId, line: line - region.start + 1 } : undefined;
}

/**
 * The flow of a route that was written as two scripts: each non-empty script becomes a Script file step after its
 * lane's start, so the route behaves exactly as before; an empty script becomes the lane's built-in steps.
 */
export function flowFromScripts(scripts: { ingress: string; processing: string }): FlowDefinition {
	const nodes: FlowNode[] = [];
	const edges: FlowDefinition["edges"] = [];
	nodes.push({
		id: "webhook",
		type: "webhook",
		lane: "ingress",
		position: { x: 0, y: 0 },
		methods: [...httpMethods],
	});
	if (scripts.ingress.trim())
		nodes.push({
			id: "ingress_script",
			type: "script",
			lane: "ingress",
			label: "Ingress script",
			position: { x: 320, y: 0 },
			body: scripts.ingress,
		});
	else
		nodes.push({
			id: "respond",
			type: "respond",
			lane: "ingress",
			position: { x: 320, y: 0 },
			action: "accept",
			response: { status: 200, body: "ok", contentType: "text/plain" },
		});
	edges.push({ from: "webhook", port: "next", to: nodes[1].id });
	nodes.push({
		id: "event",
		type: "event",
		lane: "processing",
		position: { x: 0, y: 0 },
	});
	if (scripts.processing.trim())
		nodes.push({
			id: "processing_script",
			type: "script",
			lane: "processing",
			label: "Processing script",
			position: { x: 320, y: 0 },
			body: scripts.processing,
		});
	else
		nodes.push({
			id: "deliver",
			type: "deliver",
			lane: "processing",
			position: { x: 320, y: 0 },
		});
	edges.push({ from: "event", port: "next", to: nodes[3].id });

	return { version: 1, nodes, edges };
}
