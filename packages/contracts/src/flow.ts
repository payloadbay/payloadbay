import { z } from "zod";
import { parseBodyPath, routingLimits } from "./routing.ts";

/**
 * A route's flow: the steps a request passes while the sender waits (the ingress lane) and the steps an accepted event
 * passes afterwards (the processing lane), as nodes and the connections between their outlets. The flow is a compile
 * target: it is turned into the route's two stage scripts, so the runtime never sees it.
 */
export const flowLimits = {
	maxNodes: 50,
	maxEdges: 100,
	maxLabelLength: 60,
	maxCodeLength: 65536,
	maxScriptLength: 131072,
	maxResponseBodyLength: 65536,
	maxHeaders: 20,
	maxMetadataKeys: 20,
	maxTargets: 20,
	maxReasonLength: 256,
	maxHops: 64,
} as const;

export const flowLanes = ["ingress", "processing"] as const;

export type FlowLane = (typeof flowLanes)[number];

export const flowLaneNames: Record<FlowLane, string> = { ingress: "While the sender waits", processing: "After acknowledging" };

export const httpMethods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

export type HttpMethod = (typeof httpMethods)[number];

export const flowNodeId = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/, "Step ids use letters, digits, _ and -");

const headerName = z.string().regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,100}$/, "Use a valid HTTP header name");

const headerValue = z
	.string()
	.max(routingLimits.maxValueLength)
	.refine((value) => !/[\r\n\x00]/.test(value), "Header values can't contain line breaks");

const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/, "Use letters, digits and underscores");

const comparison = z.string().min(1).max(routingLimits.maxValueLength);

const valueOperator = z.enum(["equals", "not_equals", "contains"]);

const fieldOperator = z.union([valueOperator, z.literal("exists")]);

const fieldPath = z.string().refine((path) => parseBodyPath(path) !== undefined, `Use a path such as type or items[0].id (up to ${routingLimits.maxPathLength} characters and ${routingLimits.maxPathSegments} parts)`);

const noLineBreaks = (value: string) => !/[\r\n\x00]/.test(value);

/**
 * What a Condition step looks at. Headers and the method exist only while the sender waits; metadata exists only after
 * the event was accepted. `exists` takes no value, the other operators need one.
 */
export const flowCondition = z
	.discriminatedUnion("source", [
		z
			.object({
				source: z.literal("header"),
				field: headerName,
				operator: fieldOperator,
				value: comparison.optional(),
			})
			.strict(),
		z.object({ source: z.literal("method"), operator: z.enum(["equals", "not_equals"]), value: z.enum(httpMethods) }).strict(),
		z.object({ source: z.literal("content_type"), operator: valueOperator, value: comparison }).strict(),
		z
			.object({
				source: z.literal("body"),
				field: fieldPath,
				operator: fieldOperator,
				value: comparison.optional(),
			})
			.strict(),
		z
			.object({
				source: z.literal("metadata"),
				field: fieldPath,
				operator: fieldOperator,
				value: comparison.optional(),
			})
			.strict(),
	])
	.superRefine((condition, context) => {
		if (condition.source === "method" || condition.source === "content_type") return;
		if (condition.operator === "exists" && condition.value !== undefined) context.addIssue({ code: "custom", path: ["value"], message: "The exists operator takes no value" });
		if (condition.operator !== "exists" && condition.value === undefined) context.addIssue({ code: "custom", path: ["value"], message: "Provide a value to compare with" });
	});

export type FlowCondition = z.infer<typeof flowCondition>;

export const flowConditionSources: Record<FlowCondition["source"], { label: string; lanes: FlowLane[] }> = {
	header: { label: "Request header", lanes: ["ingress"] },
	method: { label: "HTTP method", lanes: ["ingress"] },
	content_type: { label: "Content type", lanes: ["ingress", "processing"] },
	body: { label: "Body field", lanes: ["ingress", "processing"] },
	metadata: { label: "Metadata field", lanes: ["processing"] },
};

const position = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();

const base = z.object({
	id: flowNodeId,
	lane: z.enum(flowLanes),
	label: z.string().trim().min(1).max(flowLimits.maxLabelLength).optional(),
	position,
});

const unique = (values: readonly string[]) => new Set(values).size === values.length;

/** The HTTP answer a Respond step sends; `contentType` becomes its content-type header. */
export const flowResponse = z
	.object({
		status: z.number().int().min(200).max(599),
		body: z.string().max(flowLimits.maxResponseBodyLength),
		contentType: z.string().min(1).max(256).refine(noLineBreaks, "Content types can't contain line breaks"),
		headers: z
			.record(headerName, headerValue)
			.refine((value) => Object.keys(value).length <= flowLimits.maxHeaders, `Use at most ${flowLimits.maxHeaders} headers`)
			.refine((value) => Object.keys(value).every((name) => name.toLowerCase() !== "content-type"), "Set the content type in its own field")
			.optional(),
	})
	.strict();

export type FlowResponse = z.infer<typeof flowResponse>;

export const verifyProviders = ["stripe", "twitch", "hmac"] as const;

export type VerifyProvider = (typeof verifyProviders)[number];

export const verifyProviderNames: Record<VerifyProvider, string> = { stripe: "Stripe", twitch: "Twitch EventSub", hmac: "HMAC SHA-256 header" };

const targetName = z.string().trim().min(1).max(100);

const reason = z.string().trim().min(1).max(flowLimits.maxReasonLength);

export const flowNode = z.discriminatedUnion("type", [
	/** The fixed start of the ingress lane; requests with another method get 405. */
	base.extend({ type: z.literal("webhook"), methods: z.array(z.enum(httpMethods)).min(1).max(httpMethods.length).refine(unique, "List each method once") }).strict(),
	/** The fixed start of the processing lane. */
	base.extend({ type: z.literal("event") }).strict(),
	/** Checks the provider's signature with the secret bound under `secret`; Twitch challenges are answered here. */
	base
		.extend({
			type: z.literal("verify"),
			provider: z.enum(verifyProviders),
			secret: identifier,
			/** HMAC only: the header carrying the hexadecimal signature. */
			header: headerName.optional(),
			/** The answer when the signature doesn't verify and the failed outlet isn't connected. */
			failure: z
				.object({ status: z.number().int().min(400).max(599), body: z.string().max(1024) })
				.strict()
				.optional(),
		})
		.strict(),
	base.extend({ type: z.literal("condition"), when: flowCondition }).strict(),
	/** A function body with the middleware contract of its lane: `ctx.continue()` follows the outlet, any other decision ends the lane. */
	base.extend({ type: z.literal("code"), body: z.string().max(flowLimits.maxCodeLength) }).strict(),
	/** A whole stage script as on the former Scripts page; it is the only step after the start of its lane. */
	base.extend({ type: z.literal("script"), body: z.string().min(1).max(flowLimits.maxScriptLength) }).strict(),
	base
		.extend({
			type: z.literal("respond"),
			action: z.enum(["accept", "reject", "respondOnly"]),
			response: flowResponse,
			/** Stored with the accepted event (accept only). */
			metadata: z
				.record(z.string().min(1).max(100), z.string().max(routingLimits.maxValueLength))
				.refine((value) => Object.keys(value).length <= flowLimits.maxMetadataKeys, `Use at most ${flowLimits.maxMetadataKeys} metadata fields`)
				.optional(),
		})
		.strict(),
	/** Hands the event to delivery, optionally only to the named targets of the route's group. */
	base.extend({ type: z.literal("deliver"), targets: z.array(targetName).min(1).max(flowLimits.maxTargets).refine(unique, "List each target once").optional() }).strict(),
	base.extend({ type: z.literal("drop"), reason }).strict(),
	base.extend({ type: z.literal("retry"), reason, delayMs: z.number().int().min(0).max(3600000).optional() }).strict(),
]);

export type FlowNode = z.infer<typeof flowNode>;

export type FlowNodeType = FlowNode["type"];

export type FlowNodeOf<T extends FlowNodeType> = Extract<FlowNode, { type: T }>;

export const flowEdge = z.object({ from: flowNodeId, port: z.string().regex(/^[a-z]{1,20}$/), to: flowNodeId }).strict();

export type FlowEdge = z.infer<typeof flowEdge>;

export const flowDefinition = z
	.object({
		version: z.literal(1),
		nodes: z.array(flowNode).min(2).max(flowLimits.maxNodes),
		edges: z.array(flowEdge).max(flowLimits.maxEdges),
	})
	.strict();

export type FlowDefinition = z.infer<typeof flowDefinition>;

export type FlowPort = { id: string; label: string; required: boolean };

export type FlowNodeInfo = {
	title: string;
	description: string;
	lanes: FlowLane[];
	/** A lane's start node: fixed, one per lane, nothing leads into it. */
	start: boolean;
	ports: FlowPort[];
};

/** What each step is, where it may be used and which outlets it has. Terminal steps have no outlets. */
export const flowNodeCatalog: Record<FlowNodeType, FlowNodeInfo> = {
	webhook: {
		title: "Webhook received",
		description: "A request arrived on this route.",
		lanes: ["ingress"],
		start: true,
		ports: [{ id: "next", label: "Next", required: true }],
	},
	event: {
		title: "Event accepted",
		description: "The stored event is ready for delivery.",
		lanes: ["processing"],
		start: true,
		ports: [{ id: "next", label: "Next", required: true }],
	},
	verify: {
		title: "Verify signature",
		description: "Checks that the request was signed by the provider.",
		lanes: ["ingress"],
		start: false,
		ports: [
			{ id: "verified", label: "Verified", required: true },
			{ id: "failed", label: "Failed", required: false },
		],
	},
	condition: {
		title: "Condition",
		description: "Takes one of two paths depending on the request or event.",
		lanes: ["ingress", "processing"],
		start: false,
		ports: [
			{ id: "yes", label: "Yes", required: true },
			{ id: "no", label: "No", required: true },
		],
	},
	code: {
		title: "Code",
		description: "Runs your TypeScript. Continue to follow the outlet, or decide right here.",
		lanes: ["ingress", "processing"],
		start: false,
		ports: [{ id: "next", label: "Next", required: false }],
	},
	script: {
		title: "Script file",
		description: "Handles the whole lane in one script file.",
		lanes: ["ingress", "processing"],
		start: false,
		ports: [],
	},
	respond: {
		title: "Respond",
		description: "Answers the sender and accepts or rejects the request.",
		lanes: ["ingress"],
		start: false,
		ports: [],
	},
	deliver: {
		title: "Deliver",
		description: "Hands the event to the route's destination.",
		lanes: ["processing"],
		start: false,
		ports: [],
	},
	drop: {
		title: "Drop",
		description: "Ends the event without delivering it.",
		lanes: ["processing"],
		start: false,
		ports: [],
	},
	retry: {
		title: "Retry later",
		description: "Runs this lane again after a pause.",
		lanes: ["processing"],
		start: false,
		ports: [],
	},
};

export const flowNodeTypes = Object.keys(flowNodeCatalog) as FlowNodeType[];

export type FlowProblem = { nodeId?: string; port?: string; message: string };

const nativeIngressResponse: FlowResponse = { status: 200, body: "ok", contentType: "text/plain" };

/** The flow of a route without scripts: accept every request with 200 "ok", then deliver the event as received. */
export function defaultFlow(): FlowDefinition {
	return {
		version: 1,
		nodes: [
			{
				id: "webhook",
				type: "webhook",
				lane: "ingress",
				position: { x: 0, y: 0 },
				methods: [...httpMethods],
			},
			{
				id: "respond",
				type: "respond",
				lane: "ingress",
				position: { x: 320, y: 0 },
				action: "accept",
				response: { ...nativeIngressResponse },
			},
			{
				id: "event",
				type: "event",
				lane: "processing",
				position: { x: 0, y: 0 },
			},
			{
				id: "deliver",
				type: "deliver",
				lane: "processing",
				position: { x: 320, y: 0 },
			},
		],
		edges: [
			{ from: "webhook", port: "next", to: "respond" },
			{ from: "event", port: "next", to: "deliver" },
		],
	};
}

/** A lane's nodes and edges. */
export function laneOf(flow: FlowDefinition, lane: FlowLane) {
	const nodes = flow.nodes.filter((node) => node.lane === lane);
	const ids = new Set(nodes.map((node) => node.id));

	return { nodes, edges: flow.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to)) };
}

/** The node a port leads to, if connected. */
export function nextOf(flow: Pick<FlowDefinition, "edges">, nodeId: string, port: string) {
	return flow.edges.find((edge) => edge.from === nodeId && edge.port === port)?.to;
}

export function nodeTitle(node: Pick<FlowNode, "type" | "label">) {
	return node.label ?? flowNodeCatalog[node.type].title;
}

/**
 * Whether a lane is the built-in behavior of a route without scripts, so publishing it needs no executor: the ingress
 * lane accepts every method with 200 "ok" and nothing else; the processing lane delivers the event as received.
 */
export function laneIsNative(flow: FlowDefinition, lane: FlowLane) {
	const { nodes, edges } = laneOf(flow, lane);
	if (nodes.length !== 2 || edges.length !== 1) return false;
	const start = nodes.find((node) => flowNodeCatalog[node.type].start);
	const end = nodes.find((node) => !flowNodeCatalog[node.type].start);
	if (!start || !end || edges[0].from !== start.id || edges[0].to !== end.id) return false;
	if (lane === "ingress") {
		if (start.type !== "webhook" || start.methods.length !== httpMethods.length || end.type !== "respond") return false;

		return end.action === "accept" && end.metadata === undefined && end.response.status === 200 && end.response.body === "ok" && end.response.contentType === "text/plain" && !Object.keys(end.response.headers ?? {}).length;
	}

	return end.type === "deliver" && end.targets === undefined;
}

/**
 * Everything the schema can't say: one start per lane, outlets connected where required and never twice, connections
 * within a lane and to existing steps, steps reachable without loops, and steps used only where their lane allows.
 * Each problem names the step it belongs to, so the editor can mark it.
 */
export function flowProblems(flow: FlowDefinition): FlowProblem[] {
	const problems: FlowProblem[] = [];
	const byId = new Map<string, FlowNode>();
	for (const node of flow.nodes) {
		if (byId.has(node.id)) problems.push({ nodeId: node.id, message: `Two steps share the id ${node.id}` });
		byId.set(node.id, node);
	}

	for (const lane of flowLanes) {
		const starts = flow.nodes.filter((node) => flowNodeCatalog[node.type].start && flowNodeCatalog[node.type].lanes.includes(lane));
		const expected = lane === "ingress" ? flowNodeCatalog.webhook.title : flowNodeCatalog.event.title;
		if (!starts.length) problems.push({ message: `The flow needs a ${expected} step` });
		for (const extra of starts.slice(1)) problems.push({ nodeId: extra.id, message: `Only one ${expected} step is allowed` });
	}

	for (const node of flow.nodes) {
		const info = flowNodeCatalog[node.type];
		if (!info.lanes.includes(node.lane)) problems.push({ nodeId: node.id, message: `${info.title} can't be used ${flowLaneNames[node.lane].toLowerCase()}` });
		if (node.type === "condition" && !flowConditionSources[node.when.source].lanes.includes(node.lane)) problems.push({ nodeId: node.id, message: `${flowConditionSources[node.when.source].label} isn't available ${flowLaneNames[node.lane].toLowerCase()}` });
		if (node.type === "verify" && node.provider !== "hmac" && node.header !== undefined) problems.push({ nodeId: node.id, message: "Only the HMAC provider takes a header name" });
		if (node.type === "script") {
			const others = flow.nodes.filter((other) => other.lane === node.lane && other.id !== node.id && !flowNodeCatalog[other.type].start);
			if (others.length) problems.push({ nodeId: node.id, message: `${nodeTitle(node)} must be the only step after the start of its lane` });
		}
	}

	const outlets = new Map<string, string>();
	for (const edge of flow.edges) {
		const from = byId.get(edge.from);
		const to = byId.get(edge.to);
		if (!from || !to) {
			problems.push({ nodeId: from?.id ?? to?.id, message: "A connection points to a step that doesn't exist" });
			continue;
		}

		const port = flowNodeCatalog[from.type].ports.find((candidate) => candidate.id === edge.port);
		if (!port) {
			problems.push({ nodeId: from.id, message: `${nodeTitle(from)} has no ${edge.port} outlet` });
			continue;
		}

		if (from.lane !== to.lane) problems.push({ nodeId: from.id, port: port.id, message: `${nodeTitle(from)} can't connect to a step of the other lane` });
		if (flowNodeCatalog[to.type].start) {
			problems.push({ nodeId: to.id, message: `Nothing can lead into ${nodeTitle(to)}` });
			continue;
		}

		const key = from.id + ":" + port.id;
		if (outlets.has(key)) {
			problems.push({ nodeId: from.id, port: port.id, message: `The ${port.label} outlet of ${nodeTitle(from)} connects twice` });
			continue;
		}

		outlets.set(key, to.id);
	}

	for (const node of flow.nodes) for (const port of flowNodeCatalog[node.type].ports) if (port.required && !outlets.has(node.id + ":" + port.id)) problems.push({ nodeId: node.id, port: port.id, message: `Connect the ${port.label} outlet of ${nodeTitle(node)}` });

	const reached = new Set<string>();

	const visit = (id: string, path: Set<string>) => {
		const node = byId.get(id);
		if (!node) return;
		if (path.has(id)) {
			problems.push({ nodeId: id, message: `${nodeTitle(node)} leads back to itself` });

			return;
		}

		if (reached.has(id)) return;
		reached.add(id);
		path.add(id);
		for (const port of flowNodeCatalog[node.type].ports) {
			const next = outlets.get(id + ":" + port.id);
			if (next) visit(next, path);
		}

		path.delete(id);
	};

	for (const node of flow.nodes) if (flowNodeCatalog[node.type].start && flowNodeCatalog[node.type].lanes.includes(node.lane)) visit(node.id, new Set());
	for (const node of flow.nodes) if (!reached.has(node.id) && !flowNodeCatalog[node.type].start) problems.push({ nodeId: node.id, message: `${nodeTitle(node)} isn't connected to the flow` });

	return problems;
}

/** Validates a flow document end to end: the schema first, then the graph. */
export function parseFlow(value: unknown): { flow: FlowDefinition; problems: FlowProblem[] } | { flow: undefined; problems: FlowProblem[] } {
	const parsed = flowDefinition.safeParse(value);
	if (!parsed.success) {
		const nodes = Array.isArray((value as { nodes?: unknown })?.nodes) ? ((value as { nodes: unknown[] }).nodes as { id?: unknown }[]) : [];

		return {
			flow: undefined,
			problems: parsed.error.issues.map((issue) => {
				const index = issue.path[0] === "nodes" && typeof issue.path[1] === "number" ? issue.path[1] : undefined;
				const id = index === undefined ? undefined : nodes[index]?.id;

				return { nodeId: typeof id === "string" ? id : undefined, message: issue.path.length > 2 ? `${String(issue.path.slice(2).join("."))}: ${issue.message}` : issue.message };
			}),
		};
	}

	return { flow: parsed.data, problems: flowProblems(parsed.data) };
}
