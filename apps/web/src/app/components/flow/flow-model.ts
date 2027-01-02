import { answersRightAway, conditionOperatorNames, defaultResponse, flowNodeCatalog, flowPorts, flowProblems, flowZones, httpMethods, messageChannelNames, nextOf, nodeSecrets, nodeSetup, nodeTitle, templatePaths, verifyProviderNames, type FlowDefinition, type FlowNode, type FlowNodeType, type MessageChannel } from "@contracts/flow";

/** What can be added at a plus: a node type, with each chat service on its own. */
export type AddableKind = Exclude<FlowNodeType, "webhook" | "message" | "script"> | MessageChannel;

export const isChannel = (kind: string): kind is MessageChannel => kind in messageChannelNames;

/** What the editor knows about the project besides the flow: which connections and secrets exist and where the app is. */
export type FlowResources = {
	/** Null while loading: nothing is called missing before the answer is there. */
	connections: { id: string; name: string; preset: string }[] | null;
	secrets: string[] | null;
	/** The route's destination. */
	destination: { name: string; targets: string[] } | null;
};

export const nodeById = (flow: Pick<FlowDefinition, "nodes">, id: string | null | undefined) => (id ? flow.nodes.find((node) => node.id === id) : undefined);

export const webhookOf = (flow: Pick<FlowDefinition, "nodes">) => flow.nodes.find((node) => node.type === "webhook")!;

export const edgeInto = (flow: Pick<FlowDefinition, "edges">, id: string) => flow.edges.find((edge) => edge.to === id);

export const edgeKey = (from: string, port: string) => `${from}|${port}`;

/** Whether a node runs after the sender has its answer. */
export function inBackground(flow: FlowDefinition, id: string) {
	return flowZones(flow).zones.get(id) === "after";
}

function freeId(flow: FlowDefinition, type: string) {
	const taken = new Set(flow.nodes.map((node) => node.id));
	if (!taken.has(type)) return type;
	for (let index = 2; ; index++) if (!taken.has(`${type}_${index}`)) return `${type}_${index}`;
}

/** The label of a new or copied node: its own name, numbered when another node has it already. */
function freeLabel(flow: FlowDefinition, title: string) {
	const taken = new Set(flow.nodes.map((node) => nodeTitle(node)));
	if (!taken.has(title)) return title;
	for (let index = 2; ; index++) if (!taken.has(`${title} ${index}`)) return `${title} ${index}`;
}

/** A node as it looks right after it was added: nothing chosen for the user that they'd have to undo. */
function newNode(kind: AddableKind, id: string): FlowNode {
	if (isChannel(kind))
		return {
			id,
			type: "message",
			channel: kind,
			connection: null,
			text: "",
		};
	switch (kind) {
		case "verify":
			return { id, type: kind, secret: "" };
		case "condition":
			return {
				id,
				type: kind,
				value: "",
				operator: "equals",
				compare: "",
			};
		case "set":
			return { id, type: kind, fields: [] };
		case "code":
			return { id, type: kind, body: "return {\n\t\n};\n" };
		case "respond":
			return {
				id,
				type: kind,
				response: { ...defaultResponse },
				store: false,
			};
		case "send":
			return { id, type: kind, body: "event" };
		case "drop":
			return { id, type: kind, reason: "" };
		case "retry":
			return {
				id,
				type: kind,
				reason: "",
				delayMs: 300000,
			};
	}
}

/** Adds a node at an outlet. When the outlet already leads somewhere, the new node goes in between. */
export function insertNode(flow: FlowDefinition, kind: AddableKind, at: { from: string; port: string }) {
	const id = freeId(flow, kind);
	const node = newNode(kind, id);
	const title = freeLabel(flow, nodeTitle(node));
	if (title !== nodeTitle(node)) node.label = title;
	const followed = nextOf(flow, at.from, at.port);
	const [first] = flowPorts(node);

	const edges = flow.edges.filter((edge) => !(edge.from === at.from && edge.port === at.port));
	edges.push({ ...at, to: id });
	if (followed && first) edges.push({ from: id, port: first.id, to: followed });
	const nodes = [...flow.nodes, node];
	// A new signature check comes with what a failed one answers, as a node of its own that can be changed or removed.
	if (node.type === "verify" && !answersRightAway(flow)) {
		const refusal: FlowNode = {
			id: freeId({ ...flow, nodes }, "respond"),
			type: "respond",
			store: false,
			response: { status: 401, body: "Invalid signature", contentType: "text/plain" },
		};
		const refusalTitle = freeLabel({ ...flow, nodes }, nodeTitle(refusal));
		if (refusalTitle !== nodeTitle(refusal)) refusal.label = refusalTitle;
		nodes.push(refusal);
		edges.push({ from: id, port: "failed", to: refusal.id });
	}

	return { id, flow: { ...flow, nodes, edges } };
}

/** Every node after `id`, itself included. */
function downstream(flow: FlowDefinition, id: string) {
	const found = new Set<string>();
	const queue = [id];
	while (queue.length) {
		const next = queue.pop()!;
		if (found.has(next)) continue;
		found.add(next);
		for (const edge of flow.edges) if (edge.from === next) queue.push(edge.to);
	}

	return found;
}

/** The nodes that go with `id` when it is deleted: what hangs on its second outlet. The first outlet's path closes the gap. */
export function deletedWith(flow: FlowDefinition, id: string): FlowNode[] {
	const node = nodeById(flow, id);
	if (!node) return [];
	const gone = new Set<string>();
	for (const port of flowPorts(node).slice(1)) {
		const next = nextOf(flow, id, port.id);
		if (next) for (const found of downstream(flow, next)) gone.add(found);
	}

	return flow.nodes.filter((item) => gone.has(item.id));
}

/** Whether the node may be deleted: everything but the Webhook. */
export function deletable(_flow: FlowDefinition, node: FlowNode) {
	return node.type !== "webhook";
}

export function deleteNode(flow: FlowDefinition, id: string): FlowDefinition {
	const node = nodeById(flow, id);
	if (!node) return flow;
	const gone = new Set([id, ...deletedWith(flow, id).map((item) => item.id)]);
	const parent = edgeInto(flow, id);
	const [first] = flowPorts(node);
	const next = first && nextOf(flow, id, first.id);

	const edges = flow.edges.filter((edge) => !gone.has(edge.from) && !gone.has(edge.to));
	if (parent && next) edges.push({ from: parent.from, port: parent.port, to: next });

	return { ...flow, nodes: flow.nodes.filter((item) => !gone.has(item.id)), edges };
}

/** A copy makes sense where it can follow the original: nodes with one way out that aren't the answer. */
export function duplicable(node: FlowNode) {
	return node.type === "set" || node.type === "code";
}

export function duplicateNode(flow: FlowDefinition, id: string) {
	const node = nodeById(flow, id)!;
	const copy = { ...structuredClone(node), id: freeId(flow, node.type), label: freeLabel(flow, nodeTitle(node)) };
	const [port] = flowPorts(node);
	const next = nextOf(flow, id, port.id);

	const edges = flow.edges.filter((edge) => !(edge.from === id && edge.port === port.id));
	edges.push({ from: id, port: port.id, to: copy.id });
	if (next) edges.push({ from: copy.id, port: port.id, to: next });

	return { id: copy.id, flow: { ...flow, nodes: [...flow.nodes, copy], edges } };
}

/** Changes one node and drops connections from outlets it no longer has, with everything that hung on them. */
export function updateNode(flow: FlowDefinition, id: string, update: (node: FlowNode) => FlowNode): FlowDefinition {
	const nodes = flow.nodes.map((node) => (node.id === id ? update(node) : node));
	const ports = new Set(flowPorts(nodes.find((node) => node.id === id)!).map((port) => port.id));
	const cut = flow.edges.filter((edge) => edge.from === id && !ports.has(edge.port));
	if (!cut.length) return { ...flow, nodes };
	const gone = new Set(cut.flatMap((edge) => [...downstream(flow, edge.to)]));

	return { ...flow, nodes: nodes.filter((node) => !gone.has(node.id)), edges: flow.edges.filter((edge) => !gone.has(edge.from) && !gone.has(edge.to) && !cut.includes(edge)) };
}

/** What the node still needs, short enough for the canvas: its own settings first, then what it points to. */
export function needOf(node: FlowNode, resources: FlowResources): string | undefined {
	const setup = nodeSetup(node);
	if (setup) return setup;
	if (node.type === "send" && !resources.destination) return "Connect your app";
	if (node.type === "message" && resources.connections && !resources.connections.some((item) => item.id === node.connection && item.preset === node.channel)) return `Connect ${messageChannelNames[node.channel]}`;
	const missing = resources.secrets && nodeSecrets(node).find((name) => !resources.secrets!.includes(name));
	if (missing) return node.type === "verify" ? "Add signing secret" : `Add the secret ${missing}`;

	return undefined;
}

export type SetupTask = { node: FlowNode; text: string; port?: string };

/** Everything left to do before the flow can be published, in the order of the flow. */
export function setupTasks(flow: FlowDefinition, resources: FlowResources): SetupTask[] {
	const problems = flowProblems(flow);

	return flow.nodes.flatMap((node) => {
		const tasks: SetupTask[] = [];
		const need = needOf(node, resources);
		if (need) tasks.push({ node, text: need });
		for (const problem of problems) {
			if (problem.nodeId !== node.id) continue;
			if (problem.port) tasks.push({ node, text: problem.setup ?? problem.message, port: problem.port });
			else if (!problem.setup) tasks.push({ node, text: problem.message });
		}

		return tasks;
	});
}

const plainPaths = (template: string) => template.replace(/\{\{\s*(?:[^{}]*[.[])?([^{}.[\]]+)\]?\s*\}\}/g, "$1");

export function formatDelay(ms: number) {
	if (ms < 60000) return `${Math.round(ms / 1000)} seconds`;
	if (ms < 3600000) return ms < 120000 ? "1 minute" : `${Math.round(ms / 60000)} minutes`;

	return "1 hour";
}

/** The line under a node's name that says what it is set to. */
export function summaryOf(node: FlowNode, resources: FlowResources): string {
	switch (node.type) {
		case "webhook":
			return node.methods.length === httpMethods.length ? "Any method" : node.methods.join(", ");
		case "verify":
			return node.provider ? verifyProviderNames[node.provider] : "";
		case "condition":
			return `${plainPaths(node.value)} ${conditionOperatorNames[node.operator]}${node.operator === "exists" || node.operator === "not_exists" ? "" : ` ${plainPaths(node.compare ?? "")}`}`;
		case "set":
			return node.fields.map((field) => field.name).join(", ");
		case "respond": {
			// A status worked out per request is named as such, not shown as code.
			const status = typeof node.response.status === "number" ? String(node.response.status) : "Status per request";

			return node.response.body ? `${status} · ${plainPaths(node.response.body)}` : status;
		}

		case "send":
			return resources.destination?.name ?? "";
		case "message":
			return resources.connections?.find((item) => item.id === node.connection)?.name ?? "";
		case "retry":
			return node.delayMs === undefined ? "After a pause" : `After ${formatDelay(node.delayMs)}`;
		case "drop":
			return node.deleteEvent ? "Deletes the event" : node.reason;
		default:
			return "";
	}
}

export type FlowChange = { node: FlowNode; kind: "Added" | "Changed" | "Removed"; details: string[] };

const settingNames: Record<string, string> = {
	label: "Name",
	methods: "Accepted methods",
	provider: "Provider",
	secret: "Signing secret",
	header: "Signature header",
	failure: "Answer when it fails",
	value: "Value",
	operator: "Comparison",
	compare: "Compared value",
	fields: "Fields",
	body: "Code",
	response: "Answer",
	store: "Save the event",
	metadata: "Saved values",
	targets: "Targets",
	template: "Body",
	contentType: "Content type",
	connection: "Connection",
	text: "Message",
	reason: "Reason",
	deleteEvent: "Delete the event",
	delayMs: "Wait",
};

const sortKeys = (_key: string, value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1))) : value);

/** A value as text that doesn't depend on the order of its fields, which the database doesn't keep. */
export const fingerprint = (value: unknown) => JSON.stringify(value, sortKeys) ?? "";

/** Whether two flows or settings are the same, whatever the order of their fields. */
export const same = (left: unknown, right: unknown) => fingerprint(left) === fingerprint(right);

function changedSettings(before: FlowNode, after: FlowNode) {
	const left = before as unknown as Record<string, unknown>;
	const right = after as unknown as Record<string, unknown>;

	return [...new Set([...Object.keys(left), ...Object.keys(right)])]
		.filter((key) => !same(left[key], right[key]))
		.map((key) => {
			if (key === "label") return `Name: ${nodeTitle(before)} → ${nodeTitle(after)}`;
			if (key === "response" && before.type === "respond" && after.type === "respond" && before.response.status !== after.response.status) return `Status: ${before.response.status} → ${after.response.status}`;
			if (key === "operator" && before.type === "condition" && after.type === "condition") return `Comparison: ${conditionOperatorNames[before.operator]} → ${conditionOperatorNames[after.operator]}`;

			return `${key === "body" && after.type === "send" ? "What to send" : (settingNames[key] ?? key)} changed`;
		});
}

/** Where a node hangs: moving it to another outlet is a change even when its settings stay. */
const placeOf = (flow: FlowDefinition, id: string) => {
	const edge = edgeInto(flow, id);

	return edge ? edgeKey(edge.from, edge.port) : "";
};

/** What differs between two flows, node by node. */
export function flowChanges(before: FlowDefinition | null, after: FlowDefinition): FlowChange[] {
	if (!before) return after.nodes.map((node) => ({ node, kind: "Added", details: [] }));

	const known = new Set(before.nodes.map((node) => node.id));
	const kept = new Set(after.nodes.map((node) => node.id));
	const changes: FlowChange[] = [];
	for (const node of after.nodes) {
		const old = nodeById(before, node.id);
		if (!old || old.type !== node.type) {
			changes.push({ node, kind: "Added", details: [] });
			continue;
		}

		const details = changedSettings(old, node);
		const [from] = placeOf(before, node.id).split("|");
		const [parent] = placeOf(after, node.id).split("|");
		// A node that only moved because its neighbour was added or removed is already explained by that neighbour.
		if (placeOf(before, node.id) !== placeOf(after, node.id) && kept.has(from) && known.has(parent)) details.push("Moved");
		if (details.length) changes.push({ node, kind: "Changed", details });
	}

	for (const node of before.nodes) if (!kept.has(node.id)) changes.push({ node, kind: "Removed", details: [] });

	return changes;
}

/** A version's name when its author wrote no note. */
export function changeNote(changes: FlowChange[], first: boolean) {
	if (first) return "First version";
	const shown = changes.slice(0, 2).map((change) => `${nodeTitle(change.node)} ${change.kind.toLowerCase()}`);

	return shown.join(", ") + (changes.length > 2 ? ` and ${changes.length - 2} more` : "");
}

export const tileSize = 96;

const rowHeight = 208;

export type FlowLayout = {
	positions: Record<string, { x: number; y: number }>;
	width: number;
	height: number;
};

/** Places every node: one column per step, one row per path. The first outlet goes on in the same row, the second takes the next free row below. */
export function layoutFlow(flow: FlowDefinition): FlowLayout {
	const column = new Map<string, number>();
	const row = new Map<string, number>();

	const place = (id: string, at: number, line: number): number => {
		const node = nodeById(flow, id);
		if (!node || column.has(id)) return line;
		column.set(id, at);
		row.set(id, line);
		let last = line;
		flowPorts(node).forEach((port, index) => {
			const next = nextOf(flow, id, port.id);
			if (next) last = Math.max(last, place(next, at + 1, index ? last + 1 : line));
		});

		return last;
	};

	const rows = place(webhookOf(flow).id, 0, 0);
	const columns = Math.max(0, ...column.values());
	const left = [0];
	for (let at = 1; at <= columns; at++) {
		const branches = flow.nodes.some((node) => column.get(node.id) === at - 1 && flowPorts(node).length === 2);
		left[at] = left[at - 1] + (branches ? 272 : 224);
	}

	const positions: FlowLayout["positions"] = {};
	for (const [id, at] of column) positions[id] = { x: left[at], y: row.get(id)! * rowHeight };

	return { positions, width: left[columns] + tileSize, height: rows * rowHeight + 188 };
}

export type FlowWire = {
	key: string;
	node: FlowNode;
	port: string;
	label: string | null;
	/** The second outlet of a node with two ways out. */
	second: boolean;
	to: string | null;
	from: { x: number; y: number };
	end: { x: number; y: number };
	path: string;
};

/** The lines between the nodes, and the short stubs of outlets that lead nowhere yet. */
export function flowWires(flow: FlowDefinition, layout: FlowLayout): FlowWire[] {
	return flow.nodes.flatMap((node) => {
		const at = layout.positions[node.id];
		if (!at) return [];
		const ports = flowPorts(node);

		return ports.map((port, index) => {
			const to = nextOf(flow, node.id, port.id);
			const target = to ? layout.positions[to] : undefined;
			const x = at.x + tileSize;
			const y = at.y + (index ? 76 : 48);
			const goal = target;
			let end = goal ? { x: goal.x, y: goal.y + 48 } : { x: x + 64, y };
			let path = `M${x + 6} ${y}H${end.x - (goal ? 9 : 0)}`;
			if (goal && Math.abs(end.y - y) >= 1) path = `M${x + 6} ${y}C${x + 78} ${y} ${end.x - 81} ${end.y} ${end.x - 9} ${end.y}`;
			if (!goal && index) {
				end = { x: x + 88, y: y + 34 };
				path = `M${x + 6} ${y}C${x + 60} ${y} ${end.x} ${y} ${end.x} ${end.y}`;
			}

			return {
				key: edgeKey(node.id, port.id),
				node,
				port: port.id,
				label: ports.length > 1 ? port.label : null,
				second: index > 0,
				to: target ? to! : null,
				from: { x, y },
				end,
				path,
			};
		});
	});
}

/** Short description of a flow's nodes for the route overview: "Verify signature · Respond · Send to destination". */
export function flowOutline(flow: Pick<FlowDefinition, "nodes">, limit = 4) {
	const titles = flow.nodes.filter((node) => node.type !== "webhook").map((node) => nodeTitle(node));
	if (!titles.length) return "No nodes yet";

	return titles.length > limit ? `${titles.slice(0, limit).join(" · ")} +${titles.length - limit}` : titles.join(" · ");
}

/** Whether a node's settings can take values from the request. */
export function readsValues(node: FlowNode) {
	return node.type === "condition" || node.type === "set" || node.type === "code" || node.type === "message" || node.type === "respond" || (node.type === "send" && node.body === "template");
}

export const hasValues = (template: string) => templatePaths(template).length > 0;

/** "What happens if yes?": the picker's title for an outlet. */
export function pickerTitle(port: string, between: boolean) {
	const titles: Record<string, string> = {
		yes: "What happens if yes?",
		no: "What happens if no?",
		failed: "What happens if it fails?",
		verified: "What happens once verified?",
	};

	return titles[port] ?? (between ? "Add in between" : "What happens next?");
}

export const kindInfo = (kind: AddableKind) => (isChannel(kind) ? { title: `${messageChannelNames[kind]} message`, description: "Post to a channel" } : { title: flowNodeCatalog[kind].title, description: flowNodeCatalog[kind].description });
