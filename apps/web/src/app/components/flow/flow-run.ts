import { evaluateExpression, ExpressionUnknown, expressionPath, expressionProblem, splitTemplate, templateExpressions, wholeExpression } from "@contracts/flow-expression";
import { flowPorts, nextOf, nodeTitle, webhookAnswer, type FlowDefinition, type FlowNode, type FlowNodeOf, type FlowResponse, statusShape } from "@contracts/flow";
import type { FlowTestResult, FlowTestStep } from "@contracts/flow-test";
import { edgeInto, needOf, nodeById, webhookOf, type FlowResources } from "./flow-model";

/** A request the flow can be tried with: one the route received, or the example. */
export type FlowRequest = {
	/** The event id, or `example`. */
	id: string;
	kind: "event" | "example";
	receivedAt: string | null;
	method: string;
	bytes: number;
	/** What the route answered when it arrived. */
	status: number | null;
	/** Loaded when the request is chosen. */
	payload: RequestPayload | null;
};

export type RequestPayload = {
	body: unknown;
	/** The body as text, for the test endpoint and the code preview. */
	text: string;
	headers: Record<string, string>;
	contentType: string;
	method: string;
};

/** What the nodes can read: the request, and the fields earlier nodes added. */
export type FlowScope = {
	body: unknown;
	headers: Record<string, string>;
	method?: string;
	contentType: string;
	metadata?: Record<string, unknown>;
	data: Record<string, unknown>;
};

/** The fields one node added, shown as a group in the next node's Input. */
export type DataGroup = { node: FlowNode; added: Record<string, unknown> };

export type NodeState = "ok" | "setup" | "refused" | "broke" | "would" | "unknown";

export type NodeRun = {
	/** What the node received. */
	scope: FlowScope;
	groups: DataGroup[];
	state: NodeState;
	/** The outlet the request left through. */
	port?: string;
	added?: Record<string, unknown>;
	large?: boolean;
	/** Why it stopped or what it still needs. */
	why?: string;
	line?: number;
	note?: string;
	/** If: the value it compared, as text. */
	value?: string;
	/** Respond: what the sender gets. */
	answer?: { status: number; contentType: string; body: string };
	logs?: FlowTestStep["logs"];
};

export type FlowRun = {
	requestId: string;
	runs: Record<string, NodeRun>;
	/** The nodes the request passed, in order. */
	order: string[];
	/** The wires it travelled, as `node|port`. */
	edges: string[];
	answer: { status: number; contentType: string; body: string } | null;
};

/** What the server reported for a node: the only source for signatures and code. */
export type StepResult = Pick<FlowTestStep, "outcome" | "data" | "large" | "message" | "line" | "logs">;

/** Reads `a.b[0].c` like the generated code does: own fields only, array indexes as digits. */
export function readPath(document: unknown, path: string): unknown {
	let current: unknown = document;
	for (const segment of path.split(/[.[\]]+/).filter(Boolean)) {
		if (Array.isArray(current)) {
			if (!/^[0-9]+$/.test(segment)) return undefined;
			current = current[Number(segment)];
		} else {
			if (current === null || typeof current !== "object" || !Object.hasOwn(current, segment)) return undefined;
			current = (current as Record<string, unknown>)[segment];
		}
	}

	return current;
}

/** A value as text, the way a template shows it. */
export function asText(value: unknown) {
	return value === undefined || value === null ? "" : typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value);
}

function tryValue(scope: FlowScope, expression: string): unknown {
	try {
		return evaluateExpression(expression, scope);
	} catch {
		return undefined;
	}
}

/** A template's value: one `{{ }}` alone keeps its type, otherwise the filled in text. An expression the preview can't work out reads as empty. */
export function templateValue(scope: FlowScope, template: string): unknown {
	const whole = wholeExpression(template);
	if (whole !== undefined) return tryValue(scope, whole);

	return splitTemplate(template)
		.map((part) => ("text" in part ? part.text : asText(tryValue(scope, part.expression))))
		.join("");
}

export const renderTemplate = (scope: FlowScope, template: string) => asText(templateValue(scope, template));

/** The first `{{ path }}` of a template that this request doesn't have. */
export function missingPath(scope: FlowScope, template: string) {
	return templateExpressions(template).find((expression) => expressionPath(expression) && readPath(scope, expression) === undefined);
}

/** Why the preview of a template isn't its real value: an expression that fails, or one only a test works out. */
export function templateIssue(scope: FlowScope, template: string): { text: string; tone: "warning" | "muted" } | undefined {
	for (const expression of templateExpressions(template)) {
		const problem = expressionProblem(expression);
		if (problem) return { text: problem, tone: "warning" };
		try {
			evaluateExpression(expression, scope);
		} catch (error) {
			if (error instanceof ExpressionUnknown) return { text: `{{ ${expression} }} is worked out when you test the flow.`, tone: "muted" };

			return { text: `{{ ${expression} }}: ${error instanceof Error ? error.message : String(error)}`, tone: "warning" };
		}
	}

	return undefined;
}

/** An answer as the sender gets it for this request. A status expression that doesn't come out as a status fails, as on the server. */
export function answerFor(scope: FlowScope, response: FlowResponse): { status: number; contentType: string; body: string } {
	if (typeof response.status === "number") return { status: response.status, contentType: response.contentType, body: renderTemplate(scope, response.body) };
	const expression = wholeExpression(response.status);
	if (expression === undefined) return { status: 500, contentType: "text/plain", body: statusShape };
	let value: unknown;
	try {
		value = evaluateExpression(expression, scope);
	} catch (error) {
		return { status: 500, contentType: "text/plain", body: `{{ ${expression} }}: ${error instanceof Error ? error.message : String(error)}` };
	}

	const status = typeof value === "string" && value.trim() ? Number(value) : value;
	if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599) return { status: 500, contentType: "text/plain", body: `The status has to be a whole number from 200 to 599, not ${JSON.stringify(value)}` };

	return { status, contentType: response.contentType, body: renderTemplate(scope, response.body) };
}

/** The If node's comparison, as the generated code makes it. */
export function matches(operator: string, found: unknown, expected?: string) {
	const actual = found === undefined || found === null ? undefined : Array.isArray(found) ? found.map((item) => (typeof item === "string" ? item : JSON.stringify(item))) : typeof found === "string" ? found : typeof found === "object" ? JSON.stringify(found) : String(found);
	if (operator === "exists") return actual !== undefined;
	if (operator === "not_exists") return actual === undefined;
	if (actual === undefined || expected === undefined) return operator === "not_equals";
	if (operator === "equals") return Array.isArray(actual) ? actual.includes(expected) : actual === expected;
	if (operator === "not_equals") return Array.isArray(actual) ? !actual.includes(expected) : actual !== expected;

	return Array.isArray(actual) ? actual.some((item) => item.includes(expected)) : actual.includes(expected);
}

/** What the first node sees. */
export function requestScope(payload: RequestPayload): FlowScope {
	const headers = Object.fromEntries(Object.entries(payload.headers).map(([name, value]) => [name.toLowerCase(), value]));

	return {
		body: payload.body,
		headers,
		method: payload.method.toUpperCase(),
		contentType: payload.contentType,
		data: {},
	};
}

/** Turns stored bytes into what the flow reads: JSON when it parses, text otherwise. */
export function decodeBody(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

/** Where a cached server result for a node belongs: the same request, node settings and incoming data. */
export function resultKey(requestId: string, node: FlowNode, scope: FlowScope) {
	if (node.type === "verify") return `${requestId}|${JSON.stringify(node)}`;
	if (node.type === "code") return `${requestId}|${node.id}|${node.body}|${JSON.stringify(scope.data)}`;

	return null;
}

type RunOptions = {
	request: { id: string; kind: FlowRequest["kind"]; payload: RequestPayload };
	resources: FlowResources;
	/** What the server reported for a node, if anything. */
	stepOf: (node: FlowNode, scope: FlowScope) => StepResult | undefined;
	/** A test result: every node follows its reported outcome, and the walk ends where the reports end. */
	strict?: boolean;
	/** Stop once this node has run, for its own preview. */
	upto?: string;
	/** Take the branches that lead to this node, also where the request would go the other way. */
	toward?: string;
};

/**
 * Walks the flow with one request. Fields, If and Respond are worked out here, at once; signatures and code only run
 * on the server, so their outcome comes from the last test. A node whose outcome isn't known yet is `unknown`, and
 * the walk goes on along its first outlet.
 */
export function runFlow(flow: FlowDefinition, options: RunOptions): FlowRun {
	const { request } = options;
	const runs: Record<string, NodeRun> = {};
	const order: string[] = [];
	const edges: string[] = [];
	let answer: FlowRun["answer"] = null;
	let scope = requestScope(request.payload);
	let groups: DataGroup[] = [];
	const webhook = webhookOf(flow) as FlowNodeOf<"webhook">;

	const webhookResponse = () => answerFor(scope, webhookAnswer(webhook));

	// Answered right away: the sender has the Webhook's answer once the request passed the signature checks.
	let pendingAnswer = webhook.respond === "immediately";
	let id: string | undefined = webhook.id;
	const seen = new Set<string>();
	const turns = new Map<string, string>();
	for (let edge = options.toward ? edgeInto(flow, options.toward) : undefined; edge && !turns.has(edge.from); edge = edgeInto(flow, edge.from)) turns.set(edge.from, edge.port);

	while (id && !seen.has(id)) {
		seen.add(id);
		const node = nodeById(flow, id);
		if (!node) break;
		if (pendingAnswer && node.type !== "webhook" && node.type !== "verify") {
			answer = webhookResponse();
			pendingAnswer = false;
			scope = { ...scope, method: undefined, metadata: {} };
		}

		const step = options.stepOf(node, scope);
		if (options.strict && !step && node.type !== "webhook") break;
		const run: NodeRun = { scope, groups, state: "ok" };
		runs[id] = run;
		order.push(id);
		const ports = flowPorts(node);
		let port: string | undefined = ports[0]?.id;

		const need = node.type === "webhook" ? undefined : needOf(node, options.resources);
		if (need || step?.outcome === "setup") {
			run.state = "setup";
			run.why = need ?? "Finish the setup";
			break;
		}

		if (step?.outcome === "error") {
			run.state = "broke";
			run.why = step.message ?? "It stopped with an error";
			run.line = step.line;
			run.logs = step.logs;
			break;
		}

		switch (node.type) {
			case "verify":
				if (request.kind === "example") run.note = "The example isn't signed, so the check is skipped.";
				else if (!step) {
					run.state = "unknown";
					run.note = "Test the flow to check the signature.";
				} else if (step.outcome === "skipped") run.note = "The check was skipped.";
				else if (step.outcome === "missing_secret") {
					run.state = "broke";
					run.why = `There is no secret named ${node.secret}`;
				} else if (step.outcome === "failed") {
					run.state = "refused";
					port = "failed";
				} else if (step.outcome === "respond") {
					run.note = "The provider's check was answered here.";
					port = undefined;
				}

				break;
			case "condition": {
				const found = templateValue(scope, node.value);
				const compare = node.compare === undefined ? undefined : renderTemplate(scope, node.compare);
				const yes = step ? step.outcome === "yes" : matches(node.operator, found, compare);
				port = yes ? "yes" : "no";
				run.value = asText(found);
				break;
			}

			case "set":
				run.added = Object.fromEntries(node.fields.filter((field) => field.name).map((field) => [field.name, templateValue(scope, field.value)]));
				break;
			case "code":
				if (!step) {
					run.state = "unknown";
					run.note = "Run the code to see what it adds.";
				} else {
					run.added = step.data ?? {};
					run.large = step.large;
					run.logs = step.logs;
				}

				break;
			case "respond": {
				run.answer = answerFor(scope, node.response);
				answer = run.answer;
				if (!node.store) port = undefined;
				break;
			}

			case "send":
			case "message":
				run.state = "would";
				break;
			case "script":
				run.state = "unknown";
				run.note = "Code written before this route was a flow.";
				break;
			default:
				break;
		}

		if (run.state === "broke") break;
		if (node.type === "condition" || node.type === "verify") port = turns.get(id) ?? port;
		run.port = port;
		if (id === options.upto) break;

		if (run.added && Object.keys(run.added).length) {
			scope = { ...scope, data: { ...scope.data, ...run.added } };
			groups = [{ node, added: run.added }, ...groups];
		}

		if (node.type === "respond" && node.store) {
			// After the answer the event is read from storage: no method, and the values the answer saved as metadata.
			scope = { ...scope, method: undefined, metadata: Object.fromEntries(Object.entries(node.metadata ?? {}).map(([key, value]) => [key, renderTemplate(scope, value)])) };
		}

		const next: string | undefined = port ? nextOf(flow, id, port) : undefined;
		if (next) edges.push(id + "|" + port);
		// A path that ends before any answer: the Webhook's answer when it answers right away, otherwise nothing answers.
		if (!next && !answer && run.state !== "unknown") answer = webhook.respond === "immediately" ? webhookResponse() : { status: 500, contentType: "text/plain", body: "The flow ended without an answer" };
		if (!next) break;
		id = next;
	}

	return {
		requestId: request.id,
		runs,
		order,
		edges,
		answer,
	};
}

/** A test result as a run, with the server's word for every node it reached. */
export function runFromTest(flow: FlowDefinition, result: FlowTestResult, options: Omit<RunOptions, "stepOf" | "strict">): FlowRun {
	const steps = new Map(result.steps.map((step) => [step.nodeId, step]));
	const run = runFlow(flow, { ...options, strict: true, stepOf: (node) => steps.get(node.id) });

	return { ...run, answer: result.answer ?? run.answer };
}

/** The status the sender got, or would get. */
export function senderStatus(_flow: FlowDefinition, run: FlowRun) {
	return run.answer?.status ?? null;
}

/** The test result in one line, for the test bar. */
export function resultLine(flow: FlowDefinition, run: FlowRun): { text: string; tone: "default" | "danger" | "warning"; nodeId?: string } {
	const last = nodeById(flow, run.order.at(-1));
	if (!last) return { text: "No result for this flow yet.", tone: "default" };
	const state = run.runs[last.id];
	if (state.state === "broke") return { text: `Stopped at ${nodeTitle(last)}: ${state.why}`, tone: "danger", nodeId: last.id };
	if (state.state === "setup") return { text: `${nodeTitle(last)}: ${(state.why ?? "").replace(/^\w/, (letter) => letter.toLowerCase())} to go on.`, tone: "warning", nodeId: last.id };
	const status = senderStatus(flow, run);
	if (run.order.some((id) => run.runs[id].state === "refused")) return { text: `Refused. Sender gets ${status}.`, tone: "default" };
	// A node added since the test has no result, so what happens from there on isn't known.
	if (flow.edges.some((edge) => edge.from === last.id && edge.port === state.port)) return { text: status ? `Sender gets ${status}.` : "No result for this flow yet.", tone: "default" };
	const sends = last.type === "message" ? "1 message not sent in this test." : last.type === "send" ? "1 delivery not sent in this test." : last.type === "retry" ? "It would be retried later." : last.type === "drop" && last.deleteEvent ? "The event would be deleted." : "Nothing is sent on this path.";

	return { text: `Sender gets ${status ?? "no answer"}. ${sends}`, tone: "default" };
}

const listOf = (names: string[]) => (names.length <= 2 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2}`);

/** What a node did in this run, in a few words, for its line on the canvas and its row in the run panel. */
export function runLine(node: FlowNode, state: NodeRun): string {
	if (state.state === "broke") return "Stopped with an error";
	if (state.state === "setup") return state.why ?? "Finish the setup";
	if (state.state === "unknown") return "Test to see";
	switch (node.type) {
		case "webhook":
			return `${state.scope.method ?? "Request"} received`;
		case "verify":
			return state.state === "refused" ? "Signature didn't match" : state.note ? "Check skipped" : "Signature valid";
		case "condition":
			return state.port === "yes" ? "Yes" : "No";
		case "set":
		case "code": {
			const names = Object.keys(state.added ?? {});

			return names.length ? `Added ${listOf(names)}` : "Nothing added";
		}

		case "respond":
			return state.answer ? `Answered ${state.answer.status}${node.store ? ", event stored" : ""}` : "Answered";
		case "send":
			return "Mocked delivery";
		case "message":
			return "Mocked message";
		case "drop":
			return node.deleteEvent ? "Event deleted" : "Dropped";
		case "retry":
			return "Would retry later";
		default:
			return "Ran";
	}
}

/** A short name for a request in lists: its event type when the body names one. */
export function requestTitle(request: FlowRequest) {
	const body = request.payload?.body;
	const named = body && typeof body === "object" && !Array.isArray(body) ? ["type", "event", "event_type", "topic", "action"].map((key) => (body as Record<string, unknown>)[key]).find((value) => typeof value === "string" && value.length <= 80) : undefined;
	const header = request.payload?.headers["x-github-event"] ?? request.payload?.headers["x-shopify-topic"];

	return (named as string | undefined) ?? header ?? `${request.method} request`;
}

/** The example a route starts with when nothing has arrived yet. */
export function exampleRequest(): FlowRequest {
	const body = {
		type: "order.created",
		id: "evt_example",
		created: 1765972931,
		data: {
			order: {
				id: "ord_1001",
				total: 4900,
				currency: "eur",
				customer: { email: "mia@example.com", name: "Mia" },
			},
		},
	};
	const text = JSON.stringify(body, null, 2);

	return {
		id: "example",
		kind: "example",
		receivedAt: null,
		method: "POST",
		bytes: text.length,
		status: null,
		payload: {
			body,
			text,
			headers: { "content-type": "application/json", "user-agent": "Example" },
			contentType: "application/json",
			method: "POST",
		},
	};
}
