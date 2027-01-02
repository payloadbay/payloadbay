import { defaultResponse, flowPorts, flowZones, httpMethods, isAnswer, runningFlow, upgradeFlow, webhookAnswer, messagePayload, nextOf, nodeSetup, nodeTitle, type FlowDefinition, type FlowNode, type FlowNodeOf, type FlowResponse, type FlowStage } from "../../../contracts/src/flow.ts";
import { expressionPath, splitTemplate, wholeExpression } from "../../../contracts/src/flow-expression.ts";
import { convertScripts } from "./convert.ts";
import { flowRuntime, flowRuntimeDependencies, flowRuntimeOrder, type FlowRuntimeHelper } from "./runtime.ts";

/** Where a node's own code sits in the generated stage body (1-based, inclusive lines), so compile errors point at the node. */
export type FlowRegion = { nodeId: string; start: number; end: number };

export type StageCompilation = {
	/** The stage script; empty when the stage is the built-in behavior and the route may run without an executor. */
	body: string;
	native: boolean;
	regions: FlowRegion[];
	/** Helper modules the stage imports, by name. */
	sharedBindings: string[];
};

/** @deprecated Use StageCompilation. */
export type LaneCompilation = StageCompilation;

export type FlowCompilation = Record<FlowStage, StageCompilation>;

export type CompileFlowOptions = {
	/** Whether a built-in stage may stay empty (routes that deliver to a target group); otherwise every stage gets a script. */
	allowNative?: boolean;
	/**
	 * For a test in the editor: the flow may be unfinished (a node without its settings ends the run with the outcome
	 * `setup`), every node logs what it added to `data`, a Code node that throws logs why, and signatures are checked as
	 * of the time the request arrived. `unsigned` lets an example request pass the signature check.
	 */
	trace?: { unsigned?: boolean };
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

/** The code of one `{{ }}` expression over `scope`: a plain path is read safely, anything else runs as JavaScript. */
function expressionCode(expression: string, scope: string, helpers: Set<FlowRuntimeHelper>) {
	if (expressionPath(expression)) {
		helpers.add("field");

		return `__field(${scope}, ${quote(expression)})`;
	}

	helpers.add("expr");

	return `__expr(${scope}, ${quote(expression)}, (body, headers, method, contentType, data, metadata) => (\n${expression}\n))`;
}

/** A template's value: one expression alone keeps its type, anything else is text. */
function templateValue(template: string, scope: string, helpers: Set<FlowRuntimeHelper>) {
	const whole = wholeExpression(template);

	return whole === undefined ? templateText(template, scope, helpers) : expressionCode(whole, scope, helpers);
}

/** A template as text, with each expression's value written in. */
function templateText(template: string, scope: string, helpers: Set<FlowRuntimeHelper>) {
	const parts = splitTemplate(template);
	if (!parts.some((part) => "expression" in part)) return quote(template);
	helpers.add("text");

	const pieces = parts.map((part) => ("expression" in part ? `__text(${expressionCode(part.expression, scope, helpers)})` : quote(part.text)));

	return pieces.length === 1 ? pieces[0] : `(${pieces.join(" + ")})`;
}

/** A status: a number, or an expression that has to come out as one. */
function statusCode(status: FlowResponse["status"], helpers: Set<FlowRuntimeHelper>) {
	if (typeof status === "number") return String(status);
	helpers.add("status");

	return `__status(${templateValue(status, "__scope()", helpers)})`;
}

function responseExpression(response: FlowResponse, helpers: Set<FlowRuntimeHelper>) {
	const headers = { "content-type": response.contentType, ...(response.headers ?? {}) };

	return `{ status: ${statusCode(response.status, helpers)}, body: ${templateText(response.body, "__scope()", helpers)}, headers: ${quote(headers)} }`;
}

/** Answers without storing: a refusal from 400 on, otherwise only an answer. */
function answerOnly(response: FlowResponse, helpers: Set<FlowRuntimeHelper>) {
	const code = responseExpression(response, helpers);
	if (typeof response.status === "number") return `return __ctx.${response.status >= 400 ? "reject" : "respondOnly"}(${code});`;

	return `const __answer = ${code};\nreturn __answer.status >= 400 ? __ctx.reject(__answer) : __ctx.respondOnly(__answer);`;
}

function trace(id: string, outcome: string) {
	return `__ctx.log.info("flow.step", { step: ${quote(id)}, outcome: ${outcome} });`;
}

/** The JSON a chat service expects, with the rendered text in place. */
function messageBody(node: FlowNodeOf<"message">, helpers: Set<FlowRuntimeHelper>) {
	const [before, after] = JSON.stringify(messagePayload(node.channel, "__TEXT__")).split('"__TEXT__"');
	const value = templateText(node.text, "__scope()", helpers);
	const limited = node.channel === "discord" ? `${value}.slice(0, 2000)` : node.channel === "slack" ? `${value}.replaceAll("<!", "&lt;!")` : value;

	return `${quote(before)} + JSON.stringify(${limited}) + ${quote(after)}`;
}

type Context = {
	flow: FlowDefinition;
	stage: FlowStage;
	helpers: Set<FlowRuntimeHelper>;
	/** Ingress: whether an answer that stores the event also stores where the flow continues and its data. */
	carry: boolean;
	/** The Webhook's answer when it answers right away, for a path that ends before it (a failed signature). */
	answer: FlowResponse | null;
	trace?: CompileFlowOptions["trace"];
};

/** The parameters of a Code node. Bodies written before flows read `ctx`, so those keep it. */
const codeParameters = "{ body, headers, method, contentType, metadata, data, secrets, log }: { body: any; headers: Record<string, string>; method: string; contentType: string; metadata: Record<string, any>; data: Record<string, any>; secrets: Readonly<Record<string, string>>; log: Log }";

const readsContext = (body: string) => /\bctx\b/.test(body);

/** A stage's `case` for one node; `go(port)` hands control to the connected node, or ends the stage when none is connected. */
function nodeCase(node: FlowNode, context: Context) {
	const { flow, stage, helpers } = context;
	const lines: string[] = [];

	const stop = (message: string) => (stage === "ingress" ? `return __ctx.reject({ status: 500, body: ${quote(message)}, headers: ${text} });` : `return __ctx.fail({ reason: ${quote(message)} });`);

	// A path that ends: before the answer the sender gets the Webhook's answer; after it, nothing more happens.
	const end = stage === "processing" ? `return __ctx.fail({ reason: "The path ended without sending" });` : context.answer ? answerOnly(context.answer, helpers) : `return __ctx.reject({ status: 500, body: "The flow ended without an answer", headers: ${text} });`;

	const go = (port: string) => {
		const next = nextOf(flow, node.id, port);

		return next ? `__step = ${quote(next)};\nbreak;` : end;
	};

	// A test stops at a node that isn't set up; publishing never gets here.
	if (context.trace && nodeSetup(node)) return [`case ${quote(node.id)}: {`, `\t${trace(node.id, quote("setup"))}`, `\t${stop("This node isn't set up yet")}`, `}`];

	const added = (value: string) => (context.trace ? `__ctx.log.info("flow.step", { step: ${quote(node.id)}, outcome: "next", ...__traced(${value}) });` : trace(node.id, quote("next")));

	const reject = (status: number, body: string) => `return __ctx.reject({ status: ${status}, body: ${quote(body)}, headers: ${text} });`;

	switch (node.type) {
		case "webhook":
			lines.push(trace(node.id, quote("next")), go("next"));
			break;
		case "verify": {
			const helper = node.provider === "stripe" ? "verifyStripe" : node.provider === "twitch" ? "verifyTwitch" : "verifyHmac";
			helpers.add(helper);
			if (context.trace?.unsigned) {
				lines.push(trace(node.id, quote("skipped")), go("verified"));
				break;
			}

			lines.push(`const __secret = __ctx.secrets[${quote(node.secret)}];`);
			lines.push(`if (!__secret) {`, trace(node.id, quote("missing_secret")), reject(503, "Signing secret is not configured"), `}`);
			const argument = node.provider === "github" ? quote("x-hub-signature-256") : node.provider === "hmac" ? quote(node.header ?? "x-payloadbay-signature") : context.trace ? "Date.parse(__ctx.receivedAt)" : "Date.now()";
			lines.push(`const __signature = await __${helper}(__ctx.request, __secret, ${argument});`);
			lines.push(trace(node.id, "__signature.kind"));
			lines.push(`if (__signature.kind === "respond") return __ctx.respondOnly(__signature.response);`);
			lines.push(`if (__signature.kind === "verified") {`, go("verified"), `}`);
			lines.push(go("failed"));
			break;
		}

		case "condition": {
			helpers.add("matches");
			lines.push(`const __matched = __matches(${quote(node.operator)}, ${templateValue(node.value, "__scope()", helpers)}${node.compare === undefined || node.operator === "exists" || node.operator === "not_exists" ? "" : `, ${templateText(node.compare, "__scope()", helpers)}`});`);
			lines.push(trace(node.id, `__matched ? "yes" : "no"`));
			lines.push(`if (__matched) {`, go("yes"), `}`);
			lines.push(go("no"));
			break;
		}

		case "set":
			if (context.trace) helpers.add("traced");
			lines.push(`const __fields = __scope();`);
			lines.push(`const __added = { ${node.fields.map((field) => `${quote(field.name)}: ${templateValue(field.value, "__fields", helpers)}`).join(", ")} };`);
			lines.push(`__data = { ...__data, ...__added };`);
			lines.push(added("__added"), go("next"));
			break;
		case "code": {
			helpers.add("code");
			if (context.trace) helpers.add("traced");
			const call = `__codeResult(${quote(nodeTitle(node))}, await __code_${node.id}(${readsContext(node.body) ? "__ctx, __data" : `{ ...__scope(), data: __data, secrets: __ctx.secrets, log: __ctx.log } as any`}))`;
			if (context.trace) lines.push(`let __added: Record<string, unknown>;`, `try {`, `__added = ${call};`, `} catch (__error) {`, `__ctx.log.error("flow.step", { step: ${quote(node.id)}, outcome: "error", message: __error instanceof Error ? __error.message : String(__error), stack: __error instanceof Error ? String(__error.stack).slice(0, 1000) : "" });`, stop("The code stopped with an error"), `}`);
			else lines.push(`const __added = ${call};`);
			lines.push(`__data = { ...__data, ...__added };`);
			lines.push(added("__added"), go("next"));
			break;
		}

		case "respond": {
			const response = responseExpression(node.response, helpers);
			lines.push(trace(node.id, node.store ? quote("accept") : typeof node.response.status === "number" ? quote(node.response.status >= 400 ? "reject" : "respondOnly") : `"answer"`));
			if (node.store) {
				const fields = Object.entries(node.metadata ?? {});
				const parts = [...fields.map(([key, value]) => `${quote(key)}: ${templateText(value, "__scope()", helpers)}`), ...(context.carry ? [`flow: { entry: ${quote(node.id)}, data: __data }`] : [])];
				lines.push(`return __ctx.accept({ event: { body: __ctx.request.body, contentType: __ctx.request.contentType${parts.length ? `, metadata: { ${parts.join(", ")} }` : ""} }, response: ${response} });`);
			} else lines.push(answerOnly(node.response, helpers));
			break;
		}

		case "send":
			lines.push(trace(node.id, quote("send")));
			if (node.targets) lines.push(`__ctx.setTarget(${node.targets.map(quote).join(", ")});`);
			if (node.body === "template") {
				lines.push(`return __ctx.complete({ event: { body: ${templateText(node.template ?? "", "__scope()", helpers)}, contentType: ${quote(node.contentType ?? "application/json")} } });`);
			} else lines.push(`return __ctx.complete();`);
			break;
		case "message":
			lines.push(trace(node.id, quote("send")));
			lines.push(`return Object.assign(__ctx.complete({ event: { body: ${messageBody(node, helpers)}, contentType: "application/json" } }), { connection: ${quote(node.connection ?? "")} });`);
			break;
		case "drop":
			lines.push(trace(node.id, quote("drop")), `return __ctx.fail({ reason: ${quote(node.reason || "Stopped by the flow")} });`);
			break;
		case "delete":
			lines.push(trace(node.id, quote("delete")), `return { kind: "discard" };`);
			break;
		case "retry":
			lines.push(trace(node.id, quote("retry")), `return __ctx.retry({ reason: ${quote(node.reason || "Retry later")}${node.delayMs === undefined ? "" : `, delayMs: ${node.delayMs}`} });`);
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

const empty = {
	body: "",
	native: true,
	regions: [],
	sharedBindings: [],
} satisfies StageCompilation;

function script(node: FlowNodeOf<"script">): StageCompilation {
	const lines = node.body.split("\n");

	return {
		body: node.body,
		native: false,
		regions: [{ nodeId: node.id, start: 1, end: lines.length }],
		sharedBindings: sharedNames(lines.filter((line) => importLine.test(line))),
	};
}

/** Assembles a stage module: hoisted imports, the runtime helpers, one function per Code node, then the node loop. */
function assemble(stage: FlowStage, nodes: FlowNode[], context: Context, preamble: string[], exportsFor: string[]): StageCompilation {
	const imports = new Set<string>();
	const regions: FlowRegion[] = [];
	const ctxType = stage === "ingress" ? "IngressContext" : "ProcessingContext";
	const decisionType = stage === "ingress" ? "IngressDecision" : "ProcessingDecision";
	context.helpers.add(stage === "ingress" ? "scopeIngress" : "scopeProcessing");
	const cases = nodes.flatMap((node) => nodeCase(node, context));
	const codeNodes = nodes.filter((node): node is FlowNodeOf<"code"> => node.type === "code");
	const codeBodies = new Map(codeNodes.map((node) => [node.id, hoistImports(node.body, imports)]));

	const header = [...imports].sort();
	const out: string[] = [...header, ...(header.length ? [""] : [])];
	out.push(`/* Generated from this route's flow. Change the flow, not this file. */`, "");
	for (const helper of orderedHelpers(context.helpers)) out.push(...flowRuntime[helper].split("\n"), "");
	for (const node of codeNodes) {
		out.push(`async function __code_${node.id}(${readsContext(node.body) ? `ctx: ${ctxType}, data: Record<string, any>` : codeParameters}): Promise<Record<string, unknown> | void> {`);
		const body = codeBodies.get(node.id)!;
		regions.push({ nodeId: node.id, start: out.length + 1, end: out.length + body.length });
		out.push(...body, "}", "");
	}

	out.push(`async function __flow(ctx: ${ctxType}): Promise<${decisionType}> {`);
	out.push(`\tconst __ctx: ${ctxType} = ctx;`);
	out.push(...indent(preamble, 1));
	out.push(`\tconst __scope = () => __scope${stage === "ingress" ? "Ingress" : "Processing"}(__ctx, __data);`);
	out.push(`\tfor (let __hop = 0; __hop < 64; __hop++) {`, `\t\tswitch (__step) {`);
	out.push(...indent(cases, 3));
	out.push(`\t\t\tdefault:`, `\t\t\t\t${stage === "ingress" ? `return __ctx.reject({ status: 500, body: "The flow has no node " + __step, headers: ${text} });` : `return __ctx.fail({ reason: "The flow has no node " + __step });`}`);
	out.push(`\t\t}`, `\t}`, "");
	out.push(`\t${stage === "ingress" ? `return __ctx.reject({ status: 500, body: "The flow didn't finish", headers: ${text} });` : `return __ctx.fail({ reason: "The flow didn't finish" });`}`, `}`, "");
	out.push(...exportsFor);
	while (out.length && out[out.length - 1] === "") out.pop();

	return {
		body: out.join("\n") + "\n",
		native: false,
		regions,
		sharedBindings: sharedNames(imports),
	};
}

function methodExports(methods: readonly string[], body: string[]) {
	const out: string[] = [];
	for (const method of httpMethods) if (methods.includes(method)) out.push(`export async function ${method}(ctx: IngressContext): Promise<IngressDecision> {`, ...body.map((line) => "\t" + line), `}`, "");

	return out;
}

/** Whether the waiting part is what a route does without any code: take every method, answer 200 "ok" and store the event. */
function plainAnswer(flow: FlowDefinition, webhook: FlowNodeOf<"webhook">) {
	const next = flow.nodes.find((node) => node.id === nextOf(flow, webhook.id, "next"));
	if (next?.type !== "respond" || !next.store || Object.keys(next.metadata ?? {}).length || webhook.methods.length !== httpMethods.length) return false;
	const { response } = next;

	return response.status === defaultResponse.status && response.body === defaultResponse.body && response.contentType === defaultResponse.contentType && !Object.keys(response.headers ?? {}).length;
}

/**
 * Turns a valid flow into the route's two stage scripts. The ingress script runs every node before the answer and the
 * answer itself; the processing script runs the nodes after it, starting behind the answer that stored the event. The
 * result is deterministic: the same flow always yields the same bodies, so a saved flow and its drafts stay in step.
 * Call `flowProblems` first; a flow with problems is only compiled for a test (`trace`), and then only when all of them
 * are missing settings.
 */
export function compileFlow(saved: FlowDefinition, options: CompileFlowOptions = {}): FlowCompilation {
	const allowNative = options.allowNative ?? true;
	const flow = runningFlow(upgradeFlow(saved));
	const { zones } = flowZones(flow);
	const webhook = flow.nodes.find((node): node is FlowNodeOf<"webhook"> => node.type === "webhook")!;
	const before = flow.nodes.filter((node) => zones.get(node.id) === "waiting" || zones.get(node.id) === "answer");
	const after = flow.nodes.filter((node) => zones.get(node.id) === "after");
	const entries = before.filter((node) => isAnswer(node) && flowPorts(node).length > 0 && nextOf(flow, node.id, "next"));
	const carriesData = before.some((node) => node.type === "set" || node.type === "code");

	const { trace } = options;

	let ingress: StageCompilation;
	const ingressScript = before.find((node): node is FlowNodeOf<"script"> => node.type === "script");
	if (ingressScript) ingress = script(ingressScript);
	else if (allowNative && !trace && plainAnswer(flow, webhook)) ingress = empty;
	else {
		const context: Context = {
			flow,
			stage: "ingress",
			helpers: new Set(),
			carry: entries.length > 1 || carriesData,
			answer: saved.nodes.some((node) => node.type === "webhook" && node.respond === "immediately") ? webhookAnswer(webhook) : null,
			trace,
		};
		ingress = assemble("ingress", before, context, [`let __data: Record<string, unknown> = {};`, `let __step = ${quote(webhook.id)};`], methodExports(webhook.methods, [`return __flow(ctx);`]));
	}

	let processing: StageCompilation;
	const processingScript = after.find((node): node is FlowNodeOf<"script"> => node.type === "script");
	const first = entries.length === 1 ? after.find((node) => node.id === nextOf(flow, entries[0].id, "next")) : undefined;
	if (processingScript) processing = script(processingScript);
	else if (!after.length || (allowNative && !trace && entries.length === 1 && first?.type === "send" && !first.targets && first.body === "event"))
		processing = allowNative
			? empty
			: {
					body: `export default async function processEvent(ctx: ProcessingContext): Promise<ProcessingDecision> {\n\treturn ctx.complete();\n}\n`,
					native: false,
					regions: [],
					sharedBindings: [],
				};
	else {
		const map = Object.fromEntries(entries.map((entry) => [entry.id, nextOf(flow, entry.id, "next")!]));
		const fallback = map[entries[0]?.id] ?? after[0].id;
		const context: Context = {
			flow,
			stage: "processing",
			helpers: new Set(),
			carry: false,
			answer: saved.nodes.some((node) => node.type === "webhook" && node.respond === "immediately") ? webhookAnswer(webhook) : null,
			trace,
		};
		processing = assemble(
			"processing",
			after,
			context,
			[`const __carried = (__ctx.event.metadata.flow ?? {}) as { entry?: string; data?: Record<string, unknown> };`, `const __entries: Record<string, string> = ${quote(map)};`, `let __data: Record<string, unknown> = __carried.data ?? {};`, `let __step = (__carried.entry && __entries[__carried.entry]) || ${quote(fallback)};`],
			[`export default async function processEvent(ctx: ProcessingContext): Promise<ProcessingDecision> {`, `\treturn __flow(ctx);`, `}`],
		);
	}

	return { ingress, processing };
}

/** The node a compile diagnostic belongs to, with the line inside that node's own code; undefined for generated glue. */
export function attributeLine(regions: FlowRegion[], line: number) {
	const region = regions.find((candidate) => line >= candidate.start && line <= candidate.end);

	return region ? { nodeId: region.nodeId, line: line - region.start + 1 } : undefined;
}

/**
 * The flow of a route that was written as two scripts, so it behaves exactly as before: known shapes become nodes, code
 * before a plain answer or delivery a Code node, and any other script a Script node in its place. See `convertScripts`.
 */
export function flowFromScripts(scripts: { ingress: string; processing: string }): FlowDefinition {
	return convertScripts(scripts).flow;
}
