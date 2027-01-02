import { z } from "zod";
import { expressionProblem, expressionReads, templateExpressions, wholeExpression } from "./flow-expression.ts";
import { routingLimits } from "./routing.ts";

/**
 * A route's flow: one chain of nodes from the Webhook that receives a request to the nodes that deliver it. The Webhook
 * answers right away, or a Respond node answers; a path that ends without one gets the Webhook's answer. What comes
 * before the answer runs while the sender waits, what comes after it runs from the queue once the event is stored. The flow is a compile target: it is turned into the code of the route's two stages, so the
 * runtime never sees it. A draft may be unfinished (no connection or secret chosen yet): `flowProblems` lists what is
 * missing, and publishing needs an empty list.
 */
export const flowLimits = {
	maxNodes: 50,
	maxEdges: 100,
	maxLabelLength: 60,
	maxCodeLength: 65536,
	maxScriptLength: 131072,
	maxResponseBodyLength: 65536,
	maxTemplateLength: 4096,
	maxHeaders: 20,
	maxMetadataKeys: 20,
	maxFields: 20,
	maxTargets: 20,
	maxReasonLength: 256,
	maxHops: 64,
} as const;

/** The two stage scripts a flow compiles to. */
export const flowStages = ["ingress", "processing"] as const;

export type FlowStage = (typeof flowStages)[number];

/**
 * Where a node runs: while the sender waits, as the answer (the Respond node; the event is stored here), or after the
 * answer from the queue.
 */
export type FlowZone = "waiting" | "answer" | "after";

export const flowZoneNames: Record<FlowZone, string> = { waiting: "Sender waits", answer: "Answer", after: "Queued" };

export const httpMethods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

export type HttpMethod = (typeof httpMethods)[number];

export const flowNodeId = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/, "Node ids use letters, digits, _ and -");

const headerName = z.string().regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,100}$/, "Use a valid HTTP header name");

const headerValue = z
	.string()
	.max(routingLimits.maxValueLength)
	.refine((value) => !/[\r\n\x00]/.test(value), "Header values can't contain line breaks");

const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/, "Use letters, digits and underscores");

const noLineBreaks = (value: string) => !/[\r\n\x00]/.test(value);

/** What a template may read. `method` exists only before the answer, `metadata` only after it. */
export const templateRoots = ["body", "headers", "method", "contentType", "data", "metadata"] as const;

export type TemplateRoot = (typeof templateRoots)[number];

/** The `{{ }}` expressions of a template, in order. */
export const templatePaths = templateExpressions;

/**
 * Text with `{{ }}` expressions, such as `{{ body.data.id }}` or `{{ data.title }} is live`. A mistake in an expression
 * doesn't stop a draft from being saved; `flowProblems` names it.
 */
const template = (max: number = flowLimits.maxTemplateLength) => z.string().max(max);

export const conditionOperators = ["equals", "not_equals", "contains", "exists", "not_exists"] as const;

export type ConditionOperator = (typeof conditionOperators)[number];

export const conditionOperatorNames: Record<ConditionOperator, string> = {
	equals: "is",
	not_equals: "is not",
	contains: "contains",
	exists: "exists",
	not_exists: "doesn't exist",
};

const base = z.object({
	id: flowNodeId,
	label: z.string().trim().min(1).max(flowLimits.maxLabelLength).optional(),
});

const unique = (values: readonly string[]) => new Set(values).size === values.length;

/** An HTTP answer. The body is a template; `contentType` becomes its content-type header. */
export const flowResponse = z
	.object({
		/** A number, or one `{{ }}` expression that comes out as one when the request arrives. */
		status: z.union([z.number().int().min(200).max(599), z.string().max(flowLimits.maxTemplateLength)]),
		body: template(flowLimits.maxResponseBodyLength),
		contentType: z.string().min(1).max(256).refine(noLineBreaks, "Content types can't contain line breaks"),
		headers: z
			.record(headerName, headerValue)
			.refine((value) => Object.keys(value).length <= flowLimits.maxHeaders, `Use at most ${flowLimits.maxHeaders} headers`)
			.refine((value) => Object.keys(value).every((name) => name.toLowerCase() !== "content-type"), "Set the content type in its own field")
			.optional(),
	})
	.strict();

export type FlowResponse = z.infer<typeof flowResponse>;

/** Why a status text can't be used: it has to be one `{{ }}` expression and nothing else. */
export const statusShape = "Write the status as a number, or as one {{ }} expression with nothing around it";

export const defaultResponse: FlowResponse = { status: 200, body: "ok", contentType: "text/plain" };

export const verifyProviders = ["stripe", "twitch", "github", "hmac"] as const;

export type VerifyProvider = (typeof verifyProviders)[number];

export const verifyProviderNames: Record<VerifyProvider, string> = {
	stripe: "Stripe",
	twitch: "Twitch EventSub",
	github: "GitHub",
	hmac: "HMAC SHA-256 header",
};

export const messageChannels = ["discord", "slack", "teams"] as const;

export type MessageChannel = (typeof messageChannels)[number];

export const messageChannelNames: Record<MessageChannel, string> = { discord: "Discord", slack: "Slack", teams: "Teams" };

const targetName = z.string().trim().min(1).max(100);

const targets = z.array(targetName).min(1).max(flowLimits.maxTargets).refine(unique, "List each target once");

const reason = z.string().trim().max(flowLimits.maxReasonLength);

/** A setting that isn't filled in yet is an empty string. */
const orEmpty = <T extends z.ZodType<string>>(schema: T) => z.union([z.literal(""), schema]);

export const flowNode = z.discriminatedUnion("type", [
	/**
	 * The start: requests with another method get 405. `respond` says who answers: the Webhook right away (the event is
	 * stored and every node runs after the answer) or a Respond node. `response` is the Webhook's answer, also used when
	 * a path ends without a Respond node. Flows saved before this setting have neither; `upgradeFlow` fills them in.
	 */
	base
		.extend({
			type: z.literal("webhook"),
			methods: z.array(z.enum(httpMethods)).min(1).max(httpMethods.length).refine(unique, "List each method once"),
			respond: z.enum(["immediately", "node"]).optional(),
			response: flowResponse.optional(),
		})
		.strict(),
	/** Checks the provider's signature with the project secret named `secret`; Twitch challenges are answered here. */
	base
		.extend({
			type: z.literal("verify"),
			provider: z.enum(verifyProviders).optional(),
			secret: orEmpty(identifier),
			/** HMAC only: the header carrying the hexadecimal signature, with or without `sha256=` in front. */
			header: headerName.optional(),
			/** Only in flows saved before Respond nodes answered failed signatures: `upgradeFlow` turns it into one. */
			failure: z
				.object({ status: z.number().int().min(400).max(599), body: z.string().max(1024) })
				.strict()
				.optional(),
		})
		.strict(),
	/** Compares a value (a template) with `compare`. */
	base
		.extend({
			type: z.literal("condition"),
			value: template(routingLimits.maxValueLength),
			operator: z.enum(conditionOperators),
			compare: template(routingLimits.maxValueLength).optional(),
		})
		.strict(),
	/** Sets fields of `data` for the next nodes, each from a template. */
	base
		.extend({
			type: z.literal("set"),
			fields: z
				.array(z.object({ name: orEmpty(identifier), value: template() }).strict())
				.max(flowLimits.maxFields)
				.refine((fields) => unique(fields.map((field) => field.name).filter(Boolean)), "Use each field name once"),
		})
		.strict(),
	/** An async function body that reads `body`, `headers`, `data` and `secrets` and returns fields to add to `data`. It can't answer or deliver. */
	base.extend({ type: z.literal("code"), body: z.string().max(flowLimits.maxCodeLength) }).strict(),
	/** Answers the sender. With `store` the event is stored and the flow continues after the answer. */
	base
		.extend({
			type: z.literal("respond"),
			response: flowResponse,
			store: z.boolean(),
			/** Stored with the event (store only). Values are templates. */
			metadata: z
				.record(z.string().min(1).max(100), template(routingLimits.maxValueLength))
				.refine((value) => Object.keys(value).length <= flowLimits.maxMetadataKeys, `Use at most ${flowLimits.maxMetadataKeys} metadata fields`)
				.refine((value) => !Object.hasOwn(value, "flow"), "The metadata field flow is reserved")
				.optional(),
		})
		.strict(),
	/** Delivers the event to the route's destination, or only to the named targets, with retries. */
	base
		.extend({
			type: z.literal("send"),
			targets: targets.optional(),
			/** `event` sends the stored event as received; `template` sends `template` with `contentType`. */
			body: z.enum(["event", "template"]),
			template: template(flowLimits.maxResponseBodyLength).optional(),
			contentType: z.string().min(1).max(255).refine(noLineBreaks, "Content types can't contain line breaks").optional(),
		})
		.strict(),
	/** Posts a chat message through one of the project's connections, with retries. `connection` is its id. */
	base
		.extend({
			type: z.literal("message"),
			channel: z.enum(messageChannels),
			connection: z.uuid().nullable(),
			text: template(),
		})
		.strict(),
	/** Ends without sending; the event is kept. Shown as "Stop". */
	base.extend({ type: z.literal("drop"), reason }).strict(),
	/** Ends without sending and deletes the stored event, so nothing of it is kept. */
	base.extend({ type: z.literal("delete") }).strict(),
	base.extend({ type: z.literal("retry"), reason, delayMs: z.number().int().min(0).max(3600000).optional() }).strict(),
	/** A whole stage script, from a route written before flows. It can't be added; the stage it replaces has no other nodes. */
	base.extend({ type: z.literal("script"), stage: z.enum(flowStages), body: z.string().min(1).max(flowLimits.maxScriptLength) }).strict(),
]);

export type FlowNode = z.infer<typeof flowNode>;

export type FlowNodeType = FlowNode["type"];

export type FlowNodeOf<T extends FlowNodeType> = Extract<FlowNode, { type: T }>;

export const flowEdge = z.object({ from: flowNodeId, port: z.string().regex(/^[a-z]{1,20}$/), to: flowNodeId }).strict();

export type FlowEdge = z.infer<typeof flowEdge>;

export const flowDefinition = z
	.object({
		version: z.literal(1),
		nodes: z.array(flowNode).min(1).max(flowLimits.maxNodes),
		edges: z.array(flowEdge).max(flowLimits.maxEdges),
	})
	.strict();

export type FlowDefinition = z.infer<typeof flowDefinition>;

export type FlowPort = { id: string; label: string };

export type FlowNodeGroup = "start" | "logic" | "data" | "answer" | "output" | "legacy";

export type FlowNodeInfo = {
	title: string;
	description: string;
	group: FlowNodeGroup;
	/** Where the node may run. */
	zones: FlowZone[];
	/** False for the Webhook and legacy Script nodes: they can't be added from the node list. */
	addable: boolean;
};

/** What each node is and where it may be used. Its outlets depend on its settings: see `flowPorts`. */
export const flowNodeCatalog: Record<FlowNodeType, FlowNodeInfo> = {
	webhook: {
		title: "Webhook",
		description: "Starts when a request arrives",
		group: "start",
		zones: ["waiting"],
		addable: false,
	},
	verify: {
		title: "Verify signature",
		description: "Let only genuine requests through",
		group: "logic",
		zones: ["waiting"],
		addable: true,
	},
	condition: {
		title: "If",
		description: "Take one of two paths",
		group: "logic",
		zones: ["waiting", "after"],
		addable: true,
	},
	set: {
		title: "Set fields",
		description: "Pick, rename or add values",
		group: "data",
		zones: ["waiting", "after"],
		addable: true,
	},
	code: {
		title: "Code",
		description: "Compute values with TypeScript",
		group: "data",
		zones: ["waiting", "after"],
		addable: true,
	},
	respond: {
		title: "Respond",
		description: "Answer the sender",
		group: "answer",
		zones: ["answer"],
		addable: true,
	},
	send: {
		title: "Send to destination",
		description: "Deliver the event to your app",
		group: "output",
		zones: ["after"],
		addable: true,
	},
	message: {
		title: "Message",
		description: "Post to a channel",
		group: "output",
		zones: ["after"],
		addable: true,
	},
	drop: {
		title: "Stop",
		description: "Keep the event, send nothing",
		group: "output",
		zones: ["after"],
		addable: true,
	},
	delete: {
		title: "Delete event",
		description: "Send nothing and keep nothing",
		group: "output",
		zones: ["after"],
		addable: true,
	},
	retry: {
		title: "Retry later",
		description: "Run this part again after a pause",
		group: "output",
		zones: ["after"],
		addable: true,
	},
	script: {
		title: "Earlier code",
		description: "Code written before this route was a flow",
		group: "legacy",
		zones: ["answer", "after"],
		addable: false,
	},
};

export const flowNodeTypes = Object.keys(flowNodeCatalog) as FlowNodeType[];

/** A node's outlets. Nodes that end the flow have none. */
export function flowPorts(node: FlowNode): FlowPort[] {
	switch (node.type) {
		case "webhook":
		case "set":
		case "code":
			return [{ id: "next", label: "Next" }];
		case "verify":
			return [
				{ id: "verified", label: "Verified" },
				{ id: "failed", label: "Failed" },
			];
		case "condition":
			return [
				{ id: "yes", label: "Yes" },
				{ id: "no", label: "No" },
			];
		case "respond":
			return node.store ? [{ id: "next", label: "Next" }] : [];
		case "script":
			return node.stage === "ingress" ? [{ id: "next", label: "Next" }] : [];
		default:
			return [];
	}
}

/** The Webhook's answer: given right away, or when a path ends before a Respond node answers. */
export function webhookAnswer(webhook: FlowNodeOf<"webhook">): FlowResponse {
	return webhook.response ?? defaultResponse;
}

/** Whether the Webhook answers as soon as a request arrives, so no Respond node is used. */
export function answersRightAway(flow: Pick<FlowDefinition, "nodes">) {
	return flow.nodes.some((node) => node.type === "webhook" && node.respond === "immediately");
}

/** An id that no node of the flow uses yet, from `base`. */
export function freeNodeId(flow: Pick<FlowDefinition, "nodes">, base: string) {
	const taken = new Set(flow.nodes.map((node) => node.id));
	if (!taken.has(base)) return base;
	let index = 2;
	while (taken.has(`${base}${index}`)) index++;

	return `${base}${index}`;
}

/**
 * A flow saved before the Webhook had its answer setting, in today's terms: a Respond node answers, and a failed
 * signature that used to get its answer from the Verify node itself gets it from a Respond node on the Failed path, so
 * the flow behaves exactly as before and shows why. Flows that have the setting come back unchanged.
 */
export function upgradeFlow(flow: FlowDefinition): FlowDefinition {
	const webhook = flow.nodes.find((node): node is FlowNodeOf<"webhook"> => node.type === "webhook");
	if (!webhook || webhook.respond) return flow;
	const next: FlowDefinition = { ...flow, nodes: flow.nodes.map((node) => (node === webhook ? { ...webhook, respond: "node" } : node)), edges: [...flow.edges] };
	for (const verify of flow.nodes) {
		if (verify.type !== "verify") continue;
		const { failure, ...rest } = verify;
		next.nodes = next.nodes.map((node) => (node === verify ? rest : node));
		if (nextOf(flow, verify.id, "failed")) continue;
		const id = freeNodeId(next, `${verify.id}_failed`.slice(0, 40));
		next.nodes.push({
			id,
			type: "respond",
			store: false,
			response: { status: failure?.status ?? 401, body: failure?.body ?? "Invalid signature", contentType: "text/plain" },
		});
		next.edges.push({ from: verify.id, port: "failed", to: id });
	}

	return next;
}

/**
 * The flow as it runs. A Webhook that answers right away gets a Respond node that stores the event in front of the
 * first node on each path that isn't Verify signature (signatures can only be checked while the request is open), so
 * everything else runs after the answer. The added nodes have ids that start with `webhook_answer`.
 */
export function runningFlow(flow: FlowDefinition): FlowDefinition {
	const webhook = flow.nodes.find((node): node is FlowNodeOf<"webhook"> => node.type === "webhook");
	if (!webhook || webhook.respond !== "immediately") return flow;
	const byId = new Map(flow.nodes.map((node) => [node.id, node]));
	// The added nodes answer now, so the result reads like any flow whose Respond nodes answer.
	const nodes = flow.nodes.map((node) => (node === webhook ? { ...webhook, respond: "node" as const } : node));
	const edges: FlowDefinition["edges"] = [];
	const leading = new Set([webhook.id]);
	for (let grew = true; grew;) {
		grew = false;
		for (const edge of flow.edges)
			if (leading.has(edge.from) && byId.get(edge.to)?.type === "verify" && !leading.has(edge.to)) {
				leading.add(edge.to);
				grew = true;
			}
	}

	for (const edge of flow.edges) {
		if (!leading.has(edge.from) || leading.has(edge.to)) {
			edges.push(edge);
			continue;
		}

		const id = freeNodeId({ nodes }, "webhook_answer");
		nodes.push({
			id,
			type: "respond",
			store: true,
			response: webhookAnswer(webhook),
		});
		edges.push({ ...edge, to: id }, { from: id, port: "next", to: edge.to });
	}

	return { ...flow, nodes, edges };
}

/** Whether a node exists only in `runningFlow`, not in the saved flow. */
export const isAddedAnswer = (id: string) => /^webhook_answer\d*$/.test(id);

export type FlowProblem = {
	nodeId?: string;
	port?: string;
	message: string;
	/** Set when the node only misses a setting: what to do, short enough for the canvas, such as "Connect Discord". */
	setup?: string;
};

/** The flow of a new route: the Webhook answers 200 "ok" right away, then the event is delivered as received. */
export function defaultFlow(): FlowDefinition {
	return {
		version: 1,
		nodes: [
			{
				id: "webhook",
				type: "webhook",
				methods: [...httpMethods],
				respond: "immediately",
				response: { ...defaultResponse },
			},
			{ id: "send", type: "send", body: "event" },
		],
		edges: [{ from: "webhook", port: "next", to: "send" }],
	};
}

/** The node a port leads to, if connected. */
export function nextOf(flow: Pick<FlowDefinition, "edges">, nodeId: string, port: string) {
	return flow.edges.find((edge) => edge.from === nodeId && edge.port === port)?.to;
}

/** What kind of node this is, such as "Discord message". */
export function nodeKind(node: Pick<FlowNode, "type"> & { channel?: MessageChannel }) {
	return node.type === "message" && node.channel ? `${messageChannelNames[node.channel]} message` : flowNodeCatalog[node.type].title;
}

export function nodeTitle(node: Pick<FlowNode, "type" | "label"> & { channel?: MessageChannel }) {
	return node.label ?? nodeKind(node);
}

/** What a node still needs before it can run, or undefined when it is set up. */
export function nodeSetup(node: FlowNode): string | undefined {
	switch (node.type) {
		case "verify":
			return !node.provider ? "Choose a provider" : !node.secret ? "Add signing secret" : undefined;
		case "condition":
			// A fixed value takes the same path every time, so the value has to read the request.
			if (node.value.trim() && !templatePaths(node.value).length) return "Use a value from the request";

			return !templatePaths(node.value).length || (node.operator !== "exists" && node.operator !== "not_exists" && !node.compare) ? "Set the condition" : undefined;
		case "set":
			return node.fields.length && node.fields.every((field) => field.name) ? undefined : node.fields.length ? "Name every field" : "Add a field";
		case "send":
			return node.body === "template" && !node.template?.trim() ? "Write the body" : undefined;
		case "message":
			return !node.connection ? `Connect ${messageChannelNames[node.channel]}` : !node.text.trim() ? "Write the message" : undefined;
		default:
			return undefined;
	}
}

/** The names of the secrets a node reads: the signing secret, or every `secrets.NAME` in its code. */
export function nodeSecrets(node: FlowNode): string[] {
	if (node.type === "verify") return node.secret ? [node.secret] : [];
	if (node.type !== "code" && node.type !== "script") return [];

	return [...new Set([...node.body.matchAll(/\bsecrets(?:\.([A-Za-z_][A-Za-z0-9_]{0,99})|\[\s*["']([A-Za-z_][A-Za-z0-9_]{0,99})["']\s*\])/g)].map((match) => match[1] ?? match[2]))];
}

/** The request body each chat service expects. Payload values can't mention everyone. */
export function messagePayload(channel: MessageChannel, text: string) {
	if (channel === "discord") return { content: text, allowed_mentions: { parse: [] } };
	if (channel === "slack") return { text: text.replaceAll("<!", "&lt;!") };

	return {
		type: "message",
		attachments: [
			{
				contentType: "application/vnd.microsoft.card.adaptive",
				contentUrl: null,
				content: {
					$schema: "http://adaptivecards.io/schemas/adaptive-card.json",
					type: "AdaptiveCard",
					version: "1.2",
					body: [{ type: "TextBlock", text, wrap: true }],
				},
			},
		],
	};
}

/** Whether a node is where the sender gets its answer and the event is stored. */
export function isAnswer(node: FlowNode) {
	return (node.type === "respond" && node.store) || (node.type === "script" && node.stage === "ingress");
}

/**
 * Where each reachable node runs, following the connections from the Webhook through the flow as it runs (see
 * `runningFlow`). A node that more than one path reaches in different zones is listed in `conflicts`.
 */
export function flowZones(saved: FlowDefinition) {
	const flow = runningFlow(saved);
	const byId = new Map(flow.nodes.map((node) => [node.id, node]));
	const zones = new Map<string, FlowZone>();
	const conflicts = new Set<string>();
	const start = flow.nodes.find((node) => node.type === "webhook");
	// Each entry is a node and the zone its parent hands down: "waiting" before any answer, "after" once answered.
	const queue: [string, "waiting" | "after"][] = start ? [[start.id, "waiting"]] : [];
	while (queue.length) {
		const [id, handed] = queue.shift()!;
		const node = byId.get(id);
		if (!node) continue;
		const own: FlowZone = handed === "waiting" && (node.type === "respond" || isAnswer(node)) ? "answer" : handed;
		const seen = zones.get(id);
		if (seen) {
			if (seen !== own) conflicts.add(id);
			continue;
		}

		zones.set(id, own);
		for (const edge of flow.edges) if (edge.from === id) queue.push([edge.to, own === "waiting" ? "waiting" : "after"]);
	}

	return { zones, conflicts };
}

/** The template paths a node reads, for checks that depend on where it runs. */
const responseTemplates = (response: FlowResponse) => [response.body, ...(typeof response.status === "string" ? [response.status] : [])];

/** Every text of a node that may hold `{{ }}` expressions. */
export function nodeTemplates(node: FlowNode): string[] {
	switch (node.type) {
		case "condition":
			return [node.value, node.compare ?? ""];
		case "set":
			return node.fields.map((field) => field.value);
		case "webhook":
			return node.respond === "immediately" && node.response ? responseTemplates(node.response) : [];
		case "respond":
			return [...responseTemplates(node.response), ...Object.values(node.metadata ?? {})];
		case "send":
			return node.template ? [node.template] : [];
		case "message":
			return [node.text];
		default:
			return [];
	}
}

const answerNames: Record<FlowZone, string> = { waiting: "before the answer", answer: "in the answer", after: "after the answer" };

/**
 * Everything the schema can't say: one Webhook, connections to existing nodes, nodes reachable without loops and used
 * only where they may run, every path answered when Respond nodes answer, and legacy scripts alone in their stage. After
 * the answer an outlet may stay empty: the path ends there. Each problem names the node it belongs to, so the editor can
 * mark it.
 */
export function flowProblems(flow: FlowDefinition): FlowProblem[] {
	const problems: FlowProblem[] = [];
	const byId = new Map<string, FlowNode>();
	for (const node of flow.nodes) {
		if (byId.has(node.id)) problems.push({ nodeId: node.id, message: `Two nodes share the id ${node.id}` });
		byId.set(node.id, node);
	}

	const starts = flow.nodes.filter((node) => node.type === "webhook");
	if (!starts.length) problems.push({ message: "The flow needs a Webhook node" });
	for (const extra of starts.slice(1)) problems.push({ nodeId: extra.id, message: "Only one Webhook node is allowed" });

	const outlets = new Map<string, string>();
	for (const edge of flow.edges) {
		const from = byId.get(edge.from);
		const to = byId.get(edge.to);
		if (!from || !to) {
			problems.push({ nodeId: from?.id ?? to?.id, message: "A connection points to a node that doesn't exist" });
			continue;
		}

		const port = flowPorts(from).find((candidate) => candidate.id === edge.port);
		if (!port) {
			problems.push({ nodeId: from.id, message: `${nodeTitle(from)} has no ${edge.port} outlet` });
			continue;
		}

		if (to.type === "webhook") {
			problems.push({ nodeId: to.id, message: "Nothing can lead into the Webhook" });
			continue;
		}

		const key = from.id + ":" + port.id;
		if (outlets.has(key)) {
			problems.push({ nodeId: from.id, port: port.id, message: `The ${port.label} outlet of ${nodeTitle(from)} connects twice` });
			continue;
		}

		outlets.set(key, to.id);
	}

	const { zones, conflicts } = flowZones(flow);
	const rightAway = answersRightAway(flow);
	for (const id of conflicts) problems.push({ nodeId: id, message: `${nodeTitle(byId.get(id)!)} is reached both before and after the answer; use a separate node for each` });

	for (const node of flow.nodes) {
		const zone = zones.get(node.id);
		if (!zone) {
			if (node.type !== "webhook") problems.push({ nodeId: node.id, message: `${nodeTitle(node)} isn't connected to the Webhook, so it never runs` });
			continue;
		}

		const info = flowNodeCatalog[node.type];
		if (node.type === "respond" && rightAway) problems.push({ nodeId: node.id, message: "The Webhook answers right away. To answer here, set the Webhook to answer with a Respond node" });
		else if (node.type === "verify" && zone === "after") problems.push({ nodeId: node.id, message: rightAway ? "Verify signature has to come right after the Webhook, while the request is still open" : "Verify signature has to come before the Respond node, while the request is still open" });
		else if (node.type === "respond" && zone === "after") problems.push({ nodeId: node.id, message: "The sender already got its answer, so a Respond node can't run here" });
		else if (node.type === "script" && ((node.stage === "ingress" && zone !== "answer") || (node.stage === "processing" && zone !== "after"))) problems.push({ nodeId: node.id, message: `${nodeTitle(node)} can't run ${answerNames[zone]}` });
		else if (node.type !== "respond" && node.type !== "script" && !info.zones.includes(zone)) problems.push({ nodeId: node.id, message: zone === "after" ? `${info.title} can't run after the answer: the sender already has it` : `Add a Respond node before ${info.title}: it runs once the sender has its answer` });

		const response = node.type === "respond" ? node.response : node.type === "webhook" && node.respond === "immediately" ? node.response : undefined;
		if (typeof response?.status === "string" && wholeExpression(response.status) === undefined) problems.push({ nodeId: node.id, message: statusShape });

		for (const value of nodeTemplates(node))
			for (const expression of templateExpressions(value)) {
				const problem = expressionProblem(expression);
				if (problem) {
					problems.push({ nodeId: node.id, message: problem });
					continue;
				}

				const answered = zone === "after";
				const reads = expressionReads(expression);
				if (reads.includes("method") && answered) problems.push({ nodeId: node.id, message: `{{ ${expression} }}: method isn't available after the answer; copy it into data with Set fields before the answer` });
				if (reads.includes("metadata") && !answered) problems.push({ nodeId: node.id, message: `{{ ${expression} }}: metadata is only available after the answer` });
			}

		const setup = nodeSetup(node);
		if (setup) problems.push({ nodeId: node.id, message: `${nodeTitle(node)}: ${setup.toLowerCase().replace(/discord|slack|teams/, (name) => name[0].toUpperCase() + name.slice(1))}`, setup });

		if (node.type === "verify" && node.provider !== "hmac" && node.header !== undefined) problems.push({ nodeId: node.id, message: "Only the HMAC provider takes a header name" });
	}

	// With Respond nodes, every path has to answer the sender: one that ends before an answer is a missing case, like a
	// function that doesn't return. The draft can still be saved and tested; a test answers 500 there.
	if (!rightAway)
		for (const node of flow.nodes) {
			if (zones.get(node.id) !== "waiting") continue;
			const ports = flowPorts(node);
			for (const port of ports) {
				if (outlets.has(node.id + ":" + port.id)) continue;
				const where = ports.length > 1 ? port.label : "this path";
				problems.push({
					nodeId: node.id,
					port: port.id,
					message: `Nothing answers the sender after ${nodeTitle(node)}${ports.length > 1 ? ` on ${port.label}` : ""}`,
					setup: `Add a Respond node on ${where}`,
				});
			}
		}

	for (const script of flow.nodes.filter((node): node is FlowNodeOf<"script"> => node.type === "script")) {
		const others = flow.nodes.filter((node) => node.id !== script.id && zones.get(node.id) !== undefined && (script.stage === "ingress" ? zones.get(node.id) !== "after" && node.type !== "webhook" : zones.get(node.id) === "after"));
		if (others.length) problems.push({ nodeId: script.id, message: `${nodeTitle(script)} replaces every node ${script.stage === "ingress" ? "before the answer" : "after the answer"}; remove the others or replace the script with nodes` });
	}

	const visit = (id: string, path: Set<string>) => {
		if (path.has(id)) {
			problems.push({ nodeId: id, message: `${nodeTitle(byId.get(id)!)} leads back to itself` });

			return true;
		}

		path.add(id);
		for (const edge of flow.edges) if (edge.from === id && byId.has(edge.to) && visit(edge.to, path)) return true;
		path.delete(id);

		return false;
	};

	if (starts[0]) visit(starts[0].id, new Set());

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

	const flow = upgradeFlow(parsed.data);

	return { flow, problems: flowProblems(flow) };
}
