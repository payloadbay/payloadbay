import { flowConditionSources, flowNodeCatalog, httpMethods, nodeTitle, verifyProviderNames, type FlowCondition, type FlowDefinition, type FlowEdge, type FlowLane, type FlowNode, type FlowNodeType, type FlowProblem } from "@contracts/flow";
import type { CompilationDiagnostic } from "@contracts/compilation";
import { attributeLine, type FlowCompilation } from "@sdk/flow/compiler";

/** Steps a person can add to each lane, in the order the Add step menu lists them. Start steps are fixed. */
/** Drag payload type of a palette chip dropped on the canvas. */
export const dragType = "application/x-payloadbay-flow-step";

export const addableTypes: Record<FlowLane, FlowNodeType[]> = {
	ingress: ["verify", "condition", "code", "respond", "script"],
	processing: ["condition", "code", "deliver", "drop", "retry", "script"],
};

export const actionNames: Record<"accept" | "reject" | "respondOnly", string> = { accept: "Accept and store the event", reject: "Reject", respondOnly: "Answer without storing" };

export const operatorNames: Record<"equals" | "not_equals" | "contains" | "exists", string> = {
	equals: "is",
	not_equals: "is not",
	contains: "contains",
	exists: "exists",
};

/** The ingress script a Script file step starts with: accept everything, like the built-in Respond step. */
export const defaultIngressScript = 'export async function POST(ctx: IngressContext): Promise<IngressDecision> {\n\treturn ctx.accept({ event: { body: ctx.request.body, contentType: ctx.request.contentType }, response: { status: 200, body: "ok" } });\n}\n';

export const defaultProcessingScript = "export default async function processEvent(ctx: ProcessingContext): Promise<ProcessingDecision> {\n\treturn ctx.complete();\n}\n";

const horizontalGap = 320;

/** A free id for a new step: the type name, numbered when taken. */
export function newNodeId(flow: Pick<FlowDefinition, "nodes">, type: FlowNodeType) {
	const taken = new Set(flow.nodes.map((node) => node.id));
	if (!taken.has(type)) return type;
	for (let index = 2; ; index++) if (!taken.has(`${type}_${index}`)) return `${type}_${index}`;
}

/** Where a new step goes: right of the lane's rightmost step, on its row. */
export function nextPosition(flow: Pick<FlowDefinition, "nodes">, lane: FlowLane) {
	const nodes = flow.nodes.filter((node) => node.lane === lane);
	if (!nodes.length) return { x: 0, y: 0 };
	const rightmost = nodes.reduce((best, node) => (node.position.x > best.position.x ? node : best));

	return { x: rightmost.position.x + horizontalGap, y: rightmost.position.y };
}

/** A step of `type` with sensible defaults for its lane. */
export function newNode(type: FlowNodeType, lane: FlowLane, id: string, position: { x: number; y: number }): FlowNode {
	const base = { id, lane, position };
	switch (type) {
		case "webhook":
			return { ...base, type, methods: [...httpMethods] };
		case "event":
			return { ...base, type };
		case "verify":
			return {
				...base,
				type,
				provider: "stripe",
				secret: "STRIPE_WEBHOOK_SECRET",
			};
		case "condition":
			return { ...base, type, when: lane === "ingress" ? { source: "method", operator: "equals", value: "POST" } : { source: "body", field: "type", operator: "exists" } };
		case "code":
			return { ...base, type, body: lane === "ingress" ? "// ctx.request is the incoming request; continue to follow the outlet, or decide here.\nreturn ctx.continue();" : "// ctx.event is the stored event; continue to follow the outlet, or decide here.\nreturn ctx.continue();" };
		case "script":
			return { ...base, type, body: lane === "ingress" ? defaultIngressScript : defaultProcessingScript };
		case "respond":
			return {
				...base,
				type,
				action: "accept",
				response: { status: 200, body: "ok", contentType: "text/plain" },
			};
		case "deliver":
			return { ...base, type };
		case "drop":
			return { ...base, type, reason: "not_needed" };
		case "retry":
			return {
				...base,
				type,
				reason: "not_ready",
				delayMs: 60000,
			};
	}
}

function quoteValue(value: string | undefined) {
	return value === undefined ? "" : ` "${value}"`;
}

/** "Header x-event is "ping"", "Method is POST", "Body field type exists". */
export function conditionSummary(when: FlowCondition) {
	const operator = operatorNames[when.operator];
	switch (when.source) {
		case "header":
			return `Header ${when.field} ${operator}${quoteValue(when.value)}`;
		case "method":
			return `Method ${operator} ${when.value}`;
		case "content_type":
			return `Content type ${operator}${quoteValue(when.value)}`;
		case "body":
			return `Body field ${when.field} ${operator}${quoteValue(when.value)}`;
		case "metadata":
			return `Metadata ${when.field} ${operator}${quoteValue(when.value)}`;
	}
}

function lineCount(body: string) {
	const lines = body.split("\n").length;

	return `${lines} ${lines === 1 ? "line" : "lines"}`;
}

export function formatDelay(ms: number) {
	if (ms < 1000) return `${ms} ms`;
	if (ms < 60000) return `${Math.round(ms / 1000)} s`;
	if (ms < 3600000) return `${Math.round(ms / 60000)} min`;

	return `${Math.round(ms / 3600000)} h`;
}

const actionSummaries: Record<"accept" | "reject" | "respondOnly", string> = { accept: "Accept", reject: "Reject", respondOnly: "Answer only" };

/** One line under a step's title on the canvas: what it is set to. */
export function stepSummary(node: FlowNode, context: { destination?: string | null } = {}): string {
	switch (node.type) {
		case "webhook":
			return node.methods.length === httpMethods.length ? "Any method" : node.methods.join(", ");
		case "event":
			return "Stored and ready for delivery";
		case "verify":
			return `${verifyProviderNames[node.provider]} · ${node.secret}`;
		case "condition":
			return conditionSummary(node.when);
		case "code":
			return lineCount(node.body);
		case "script":
			return lineCount(node.body);
		case "respond":
			return `${actionSummaries[node.action]} · HTTP ${node.response.status}`;
		case "deliver":
			return node.targets ? `To ${node.targets.join(", ")}` : context.destination ? `To ${context.destination}` : "To the route's destination";
		case "drop":
			return node.reason;
		case "retry":
			return node.delayMs === undefined ? `${node.reason} · backs off` : `${node.reason} · after ${formatDelay(node.delayMs)}`;
	}
}

export function problemsByNode(problems: FlowProblem[]) {
	const map = new Map<string, FlowProblem[]>();
	for (const problem of problems) {
		if (!problem.nodeId) continue;
		map.set(problem.nodeId, [...(map.get(problem.nodeId) ?? []), problem]);
	}

	return map;
}

export function nodeById(flow: Pick<FlowDefinition, "nodes">, id: string | null | undefined) {
	return id ? flow.nodes.find((node) => node.id === id) : undefined;
}

/** Connects an outlet to a step, replacing what the outlet led to before. */
export function connect(flow: FlowDefinition, edge: FlowEdge): FlowDefinition {
	return { ...flow, edges: [...flow.edges.filter((existing) => !(existing.from === edge.from && existing.port === edge.port)), edge] };
}

export function disconnect(flow: FlowDefinition, edge: Pick<FlowEdge, "from" | "port">): FlowDefinition {
	return { ...flow, edges: flow.edges.filter((existing) => !(existing.from === edge.from && existing.port === edge.port)) };
}

/** Removes steps and every connection to or from them. Start steps stay. */
export function removeNodes(flow: FlowDefinition, ids: string[]): FlowDefinition {
	const removable = new Set(ids.filter((id) => !flowNodeCatalog[nodeById(flow, id)?.type ?? "webhook"].start));
	if (!removable.size) return flow;

	return { ...flow, nodes: flow.nodes.filter((node) => !removable.has(node.id)), edges: flow.edges.filter((edge) => !removable.has(edge.from) && !removable.has(edge.to)) };
}

export function updateNode(flow: FlowDefinition, id: string, update: (node: FlowNode) => FlowNode): FlowDefinition {
	return { ...flow, nodes: flow.nodes.map((node) => (node.id === id ? update(node) : node)) };
}

export function moveNode(flow: FlowDefinition, id: string, position: { x: number; y: number }): FlowDefinition {
	return updateNode(flow, id, (node) => ({ ...node, position: { x: Math.round(position.x), y: Math.round(Math.max(0, position.y)) } }));
}

/** The first outlet of a step that leads nowhere yet, so a new step can be hooked on. */
export function freeOutlet(flow: FlowDefinition, nodeId: string) {
	const node = nodeById(flow, nodeId);
	if (!node) return undefined;

	return flowNodeCatalog[node.type].ports.find((port) => !flow.edges.some((edge) => edge.from === nodeId && edge.port === port.id))?.id;
}

/**
 * Adds a step to a lane. When `after` is given, the new step is connected to its first free outlet; when every outlet
 * of `after` is taken, the new step is inserted between `after` and what its first outlet led to, so adding to a
 * complete chain extends it instead of leaving a loose step. A Script file step replaces every other step of its lane,
 * because it handles the whole lane; the caller confirms that first.
 */
export function addNode(flow: FlowDefinition, type: FlowNodeType, lane: FlowLane, options: { after?: string } = {}): { flow: FlowDefinition; id: string } {
	let next = flow;
	if (type === "script")
		next = removeNodes(
			next,
			next.nodes.filter((node) => node.lane === lane && !flowNodeCatalog[node.type].start).map((node) => node.id),
		);
	const id = newNodeId(next, type);
	const start = next.nodes.find((node) => node.lane === lane && flowNodeCatalog[node.type].start);
	const after = type === "script" ? start?.id : options.after;
	const anchor = nodeById(next, after);
	const position = anchor ? { x: anchor.position.x + horizontalGap, y: anchor.position.y } : nextPosition(next, lane);
	const occupied = next.nodes.some((node) => node.lane === lane && node.position.x === position.x && node.position.y === position.y);
	const node = newNode(type, lane, id, occupied ? { x: position.x, y: position.y + 140 } : position);
	next = { ...next, nodes: [...next.nodes, node] };
	if (anchor) {
		const port = freeOutlet(next, anchor.id);
		if (port) next = connect(next, { from: anchor.id, port, to: id });
		else {
			const taken = flowNodeCatalog[anchor.type].ports[0];
			const followed = taken ? next.edges.find((edge) => edge.from === anchor.id && edge.port === taken.id) : undefined;
			const outlet = flowNodeCatalog[type].ports[0];
			if (followed) {
				next = connect(next, { from: anchor.id, port: followed.port, to: id });
				if (outlet) next = connect(next, { from: id, port: outlet.id, to: followed.to });
			}
		}
	}

	return { flow: next, id };
}

/** Whether adding `type` to `lane` would replace steps that are there already. */
export function wouldReplaceLane(flow: FlowDefinition, type: FlowNodeType, lane: FlowLane) {
	return type === "script" && flow.nodes.some((node) => node.lane === lane && !flowNodeCatalog[node.type].start);
}

/** The steps a request or event passed, read from the `flow.step` trace a generated script logs. */
export type FlowTraceStep = { step: string; outcome: string };

export function traceFromLogs(logs: { message: string; data?: unknown }[]): FlowTraceStep[] {
	const trace: FlowTraceStep[] = [];
	for (const log of logs) {
		if (log.message !== "flow.step") continue;
		const data = log.data as { step?: unknown; outcome?: unknown } | undefined;
		if (typeof data?.step === "string") trace.push({ step: data.step, outcome: typeof data.outcome === "string" ? data.outcome : "" });
	}

	return trace;
}

export const isTraceLog = (log: { message: string }) => log.message === "flow.step";

/** The step a compile diagnostic belongs to, with the line inside that step's own code. */
export type AttributedDiagnostic = {
	diagnostic: CompilationDiagnostic;
	lane: FlowLane;
	nodeId?: string;
	line: number;
};

export function attributeDiagnostics(compiled: FlowCompilation | null, diagnostics: CompilationDiagnostic[]): AttributedDiagnostic[] {
	return diagnostics.map((diagnostic) => {
		const lane: FlowLane = diagnostic.sourceId === "processing" ? "processing" : "ingress";
		const region = compiled ? attributeLine(compiled[lane].regions, diagnostic.line) : undefined;

		return {
			diagnostic,
			lane,
			nodeId: region?.nodeId,
			line: region?.line ?? diagnostic.line,
		};
	});
}

/** "Verify signature, line 3" or "Ingress code, line 12" for a diagnostic. */
export function diagnosticPlace(flow: Pick<FlowDefinition, "nodes">, attributed: AttributedDiagnostic) {
	const node = nodeById(flow, attributed.nodeId);

	return `${node ? nodeTitle(node) : attributed.lane === "ingress" ? "Ingress code" : "Processing code"}, line ${attributed.line}`;
}

/** Secret names the flow reads, by step: Verify steps name theirs; code reads `ctx.secrets.NAME`. */
export function secretsOfFlow(flow: Pick<FlowDefinition, "nodes">): { nodeId: string; lane: FlowLane; name: string }[] {
	const found: { nodeId: string; lane: FlowLane; name: string }[] = [];
	for (const node of flow.nodes) {
		if (node.type === "verify") found.push({ nodeId: node.id, lane: node.lane, name: node.secret });
		if (node.type === "code" || node.type === "script") for (const match of node.body.matchAll(/ctx\.secrets(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\s*\])/g)) found.push({ nodeId: node.id, lane: node.lane, name: match[1] ?? match[2] });
	}

	return found;
}

/** Condition sources a lane offers, for the Condition step's form. */
export function conditionSourcesFor(lane: FlowLane) {
	return (Object.keys(flowConditionSources) as FlowCondition["source"][]).filter((source) => flowConditionSources[source].lanes.includes(lane));
}

/** Short description of a lane's steps for the route overview: "Verify signature · Condition · Respond". */
export function flowOutline(flow: Pick<FlowDefinition, "nodes">, limit = 4) {
	const titles = flow.nodes.filter((node) => !flowNodeCatalog[node.type].start).map((node) => nodeTitle(node));
	if (!titles.length) return "No steps yet";

	return titles.length > limit ? `${titles.slice(0, limit).join(" · ")} +${titles.length - limit}` : titles.join(" · ");
}

/** The smallest zoom of the canvas: a phone still shows both lanes whole. */
export const canvasMinZoom = 0.25;

/** A rectangle on the canvas, in flow coordinates. */
export type CanvasBox = {
	x: number;
	y: number;
	width: number;
	height: number;
};

/** The viewport that shows every lane band in a canvas of `size`, centred, with a margin, at no more than 100 %. */
export function viewportFor(bands: CanvasBox[], size: Pick<CanvasBox, "width" | "height">, margin = 24) {
	const left = Math.min(...bands.map((band) => band.x));
	const top = Math.min(...bands.map((band) => band.y));
	const width = Math.max(...bands.map((band) => band.x + band.width)) - left;
	const height = Math.max(...bands.map((band) => band.y + band.height)) - top;
	const zoom = Math.max(canvasMinZoom, Math.min(1, (size.width - 2 * margin) / width, (size.height - 2 * margin) / height));

	return { x: (size.width - width * zoom) / 2 - left * zoom, y: Math.max(margin, (size.height - height * zoom) / 2) - top * zoom, zoom };
}
