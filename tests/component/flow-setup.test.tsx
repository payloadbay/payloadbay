import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { useState, type ReactNode } from "react";
import { cleanup, render, act } from "../helpers/component.ts";
import { ToastHost } from "@lib/feedback";
import { defaultFlow, type FlowDefinition, type FlowNode } from "@contracts/flow";
import { NodeSetup, pageTitle, ScopeGroups, SetupPageForm, type Connection, type Destination, type FlowEnv, type SetupPage } from "@components/flow/flow-setup";
import { DataGroup, ValueTree } from "@components/flow/flow-data";
import { FieldRegistry, TemplateField, valueDragType, type InsertTarget } from "@components/flow/template-field";
import { exampleRequest, requestScope, type FlowRun, type FlowScope } from "@components/flow/flow-run";

const original = globalThis.fetch;

afterEach(async () => {
	globalThis.fetch = original;
	window.localStorage.clear();
	await cleanup();
});

type Call = {
	method: string;
	path: string;
	body: unknown;
};

/** Answers API calls from the handler and records each call. */
function mockApi(handler: (call: Call) => { status?: number; json?: unknown }) {
	const calls: Call[] = [];
	globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
		const call = {
			method: init.method ?? "GET",
			path: String(input).replace(/^.*\/api\/v1/, ""),
			body: init.body ? JSON.parse(String(init.body)) : undefined,
		};
		calls.push(call);
		const answer = handler(call);

		return new Response(JSON.stringify(answer.json ?? {}), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;

	return calls;
}

const example = exampleRequest();

const scope: FlowScope = requestScope(example.payload!);

const text = () => document.body.textContent ?? "";

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

/** React's handlers of an element, to call the ones happy-dom doesn't turn into React events. */
function reactProps(element: Element) {
	const key = Object.keys(element).find((name) => name.startsWith("__reactProps"));
	assert.ok(key, "No React props on element");

	return (element as unknown as Record<string, Record<string, (event: unknown) => void>>)[key];
}

async function fire(element: Element, handler: string, event: Record<string, unknown> = {}) {
	await act(async () => {
		reactProps(element)[handler]({
			target: element,
			currentTarget: element,
			preventDefault: () => undefined,
			...event,
		});
	});
}

async function type(input: HTMLInputElement, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
		reactProps(input).onChange({ target: input, currentTarget: input });
	});
}

function button(name: string | RegExp) {
	const found = [...document.querySelectorAll("button")].find((item) => (typeof name === "string" ? item.textContent?.trim() === name || item.getAttribute("aria-label") === name : name.test(item.textContent ?? "")));
	assert.ok(found, "No button " + name);

	return found;
}

const press = (element: HTMLElement) => act(async () => element.click());

function input(label: string) {
	const element = [...document.querySelectorAll("label")].find((item) => item.textContent?.trim().startsWith(label));
	const field = element?.htmlFor ? document.getElementById(element.htmlFor) : null;
	assert.ok(field instanceof HTMLInputElement, "No field " + label);

	return field;
}

/** A select by its label: the hidden native select stands in for opening the list and clicking an option. */
function select(label: string) {
	const found = [...document.querySelectorAll("[data-slot=select]")].find((item) => {
		const trigger = item.querySelector("[data-slot=select-trigger]");
		const named = (trigger?.getAttribute("aria-labelledby") ?? "")
			.split(" ")
			.map((id) => document.getElementById(id)?.textContent ?? "")
			.concat(item.getAttribute("aria-label") ?? "", trigger?.getAttribute("aria-label") ?? "", item.querySelector("[data-slot=label]")?.textContent ?? "");

		return named.includes(label);
	});
	assert.ok(found, "No select " + label);

	return found;
}

const shown = (label: string) => select(label).querySelector("[data-slot=select-value]")?.textContent ?? "";

async function choose(label: string, value: string) {
	const native = select(label).querySelector("select");
	assert.ok(native, "No native select for " + label);
	await act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set?.call(native, value);
		// A select's own keys hide React's props in happy-dom, so let React see a real change event.
		native.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
}

const optionsOf = (label: string) => [...select(label).querySelectorAll("option")].map((option) => option.textContent?.trim()).filter(Boolean);

function field(name: string) {
	const element = document.querySelector<HTMLDivElement>(`[data-field="${name}"]`);
	assert.ok(element, "No template field " + name);

	return element;
}

/** Types into a template field: the DOM is the source while typing, then the field reports it. */
async function write(name: string, value: string) {
	const element = field(name);
	await act(async () => {
		element.textContent = value;
		reactProps(element).onInput({});
	});
}

function transfer(data: Record<string, string> = {}) {
	const stored: Record<string, string> = { ...data };

	return {
		get types() {
			return Object.keys(stored);
		},
		getData: (kind: string) => stored[kind] ?? "",
		setData: (kind: string, value: string) => {
			stored[kind] = value;
		},
		setDragImage: () => undefined,
		dropEffect: "none",
		effectAllowed: "all",
		stored,
	};
}

const connections: Connection[] = [
	{
		id: "11111111-1111-4111-8111-111111111111",
		name: "#alerts",
		preset: "discord",
		host: "discord.com",
		canManage: true,
	},
	{
		id: "22222222-2222-4222-8222-222222222222",
		name: "#ops",
		preset: "discord",
		host: null,
		canManage: false,
	},
	{
		id: "33333333-3333-4333-8333-333333333333",
		name: "Team chat",
		preset: "slack",
		host: "hooks.slack.com",
		canManage: true,
	},
];

const destinations: Destination[] = [
	{ id: "group-1", name: "Orders", targets: [{ id: "t-1", name: "primary", deliveryUrl: "https://shop.example.com/hooks" }] },
	{ id: "group-2", name: "Empty", targets: [] },
	{ id: "group-3", name: "Legacy", targets: [{ id: "t-3", name: "not a url", deliveryUrl: null }] },
];

type Recorded = {
	nodes: FlowNode[];
	pages: SetupPage[];
	added: string[];
	chosen: string[];
	apps: { name: string; url: string }[];
	reloads: number;
};

/** The node setup with an env that applies each change to the node, as the flow page does. */
async function renderSetup(initial: FlowNode, options: Partial<FlowEnv> = {}, wrap: (children: ReactNode) => ReactNode = (children) => children) {
	const recorded: Recorded = {
		nodes: [],
		pages: [],
		added: [],
		chosen: [],
		apps: [],
		reloads: 0,
	};

	function Harness() {
		const [node, setNode] = useState(initial);

		const env: FlowEnv = {
			projectId: "project-1",
			endpointId: "route-1",
			flow: defaultFlow(),
			readOnly: false,
			resources: { connections: [], secrets: [], destination: null },
			connections: [],
			destinations: [],
			destination: null,
			request: example,
			loading: false,
			run: {
				requestId: "example",
				runs: { [initial.id]: { scope, groups: [], state: "ok" } },
				order: [],
				edges: [],
				answer: null,
			},
			runToward: () => null,
			address: "https://in.example.com/r/route-1",
			listening: false,
			timedOut: false,
			testing: false,
			can: {
				secrets: true,
				connections: true,
				destinations: true,
				test: true,
			},
			update: (id, update) => {
				assert.equal(id, initial.id);
				setNode((current) => {
					const next = update(current);
					recorded.nodes.push(next);

					return next;
				});
			},
			open: () => undefined,
			listen: () => undefined,
			stop: () => undefined,
			useExample: () => undefined,
			test: async () => undefined,
			reloadResources: async () => {
				recorded.reloads++;
			},
			chooseDestination: async (id) => {
				recorded.chosen.push(id);
			},
			connectApp: async (name, url) => {
				recorded.apps.push({ name, url });
			},
			codeStale: () => false,
			...options,
		};

		return wrap(
			<>
				<ToastHost />
				<NodeSetup node={node} env={env} onPage={(page) => recorded.pages.push(page)} onAddField={(path) => recorded.added.push(path)} />
			</>,
		);
	}

	await render(<Harness />);

	return {
		recorded,
		last: <T extends FlowNode>() => recorded.nodes.at(-1) as T,
	};
}

type Registry = NonNullable<React.ContextType<typeof FieldRegistry>>;

/** A registry like the node dialog's: it remembers fields and inserts into the one focused last. */
function makeRegistry(overrides: Partial<Registry> = {}) {
	const targets = new Map<string, InsertTarget>();
	const state = { focused: [] as string[], dragging: [] as boolean[], teaching: [] as boolean[] };
	const registry: Registry = {
		register: (target) => {
			targets.set(target.key, target);

			return () => targets.delete(target.key);
		},
		focus: (key) => state.focused.push(key),
		insertInto: (key, path) => targets.get(key)?.insert(path),
		target: null,
		targetLabel: null,
		dragging: false,
		setDragging: (dragging) => state.dragging.push(dragging),
		teaching: false,
		setTeaching: (teaching) => state.teaching.push(teaching),
		picker: (onPick) => (
			<button type='button' onClick={() => onPick("body.data.order.id")}>
				Pick order id
			</button>
		),
		...overrides,
	};

	return { registry, state, targets };
}

test("setup page titles name what each page creates", () => {
	assert.equal(pageTitle({ kind: "connect", channel: "slack" }), "Connect Slack");
	assert.equal(pageTitle({ kind: "replace" }), "Replace webhook URL");
	assert.equal(pageTitle({ kind: "secret" }), "Add signing secret");
	assert.equal(pageTitle({ kind: "secret", name: "API_KEY" }), "Add the secret API_KEY");
	assert.equal(pageTitle({ kind: "destination" }), "Connect your app");
});

test("a Respond node switches its status between a fixed code and an expression, and drops the body for 204", async () => {
	const flow: FlowDefinition = { ...defaultFlow(), edges: [{ from: "respond", port: "next", to: "send" }] };
	const { last } = await renderSetup(
		{
			id: "respond",
			type: "respond",
			store: true,
			response: { status: 200, body: "ok", contentType: "text/plain" },
		},
		{ flow },
	);
	assert.equal(shown("Status"), "200 OK");
	assert.ok(optionsOf("Status").includes("429 Too many requests"));
	assert.match(text(), /Nodes in the background need it\./);

	await write("body", '{ "id": "{{ body.id }}" }');
	assert.deepEqual(last<Extract<FlowNode, { type: "respond" }>>().response, { status: 200, body: '{ "id": "{{ body.id }}" }', contentType: "application/json" });
	assert.match(text(), /\{ "id": "evt_example" \}/, "the preview shows the body for this request");

	await choose("Status", "201");
	assert.equal(last<Extract<FlowNode, { type: "respond" }>>().response.status, 201);

	await press(button("Expression"));
	assert.equal(last<Extract<FlowNode, { type: "respond" }>>().response.status, "{{ 201 }}");
	assert.match(text(), /Anything inside \{\{ \}\} is JavaScript\./);

	await write("status", "{{ body.missing.code }}");
	assert.equal(last<Extract<FlowNode, { type: "respond" }>>().response.status, "{{ body.missing.code }}");
	assert.match(text(), /isn't in this request/);

	await write("status", "{{ 202 }}");
	await press(button("Fixed"));
	assert.equal(last<Extract<FlowNode, { type: "respond" }>>().response.status, 202, "a plain code from the expression is kept");

	await choose("Status", "204");
	assert.deepEqual(last<Extract<FlowNode, { type: "respond" }>>().response, { status: 204, body: "", contentType: "application/json" });
	assert.equal(document.querySelector('[data-field="body"]'), null, "204 has no body");
});

test("saving the event of a Respond node can be switched off when nothing runs after it", async () => {
	const { last } = await renderSetup({
		id: "respond",
		type: "respond",
		store: true,
		response: { status: 200, body: "", contentType: "text/plain" },
	});
	const toggle = document.querySelector<HTMLInputElement>("input[type=checkbox]");
	assert.ok(toggle);
	assert.equal(toggle.disabled, false);
	await act(async () => toggle.click());
	assert.equal(last<Extract<FlowNode, { type: "respond" }>>().store, false);
});

test("a Webhook node answers right away with its own status and body, or leaves it to a Respond node", async () => {
	const { last } = await renderSetup({
		id: "webhook",
		type: "webhook",
		methods: ["POST"],
		respond: "node",
	});
	assert.match(text(), /https:\/\/in\.example\.com\/r\/route-1/);
	assert.match(text(), /curl -X POST 'https:\/\/in\.example\.com\/r\/route-1'/);
	assert.equal(shown("Respond"), "With a Respond node");
	assert.equal(shown("Accepted methods"), "POST only", "methods other than any show at once");
	assert.match(text(), /All options are added/);

	await choose("Respond", "immediately");
	assert.equal(last<Extract<FlowNode, { type: "webhook" }>>().respond, "immediately");
	assert.ok(optionsOf("Status").every((option) => /^20/.test(option ?? "")));

	await write("body", "received {{ body.type }}");
	assert.equal(last<Extract<FlowNode, { type: "webhook" }>>().response?.body, "received {{ body.type }}");
	assert.equal(last<Extract<FlowNode, { type: "webhook" }>>().response?.contentType, "text/plain");
	assert.match(text(), /received order\.created/);

	await choose("Status", "204");
	assert.deepEqual(last<Extract<FlowNode, { type: "webhook" }>>().response, { status: 204, body: "", contentType: "text/plain" });

	await choose("Accepted methods", "post_put");
	assert.deepEqual(last<Extract<FlowNode, { type: "webhook" }>>().methods, ["POST", "PUT"]);
	await choose("Accepted methods", "any");
	assert.equal(last<Extract<FlowNode, { type: "webhook" }>>().methods.length > 2, true);
	assert.equal(document.body.textContent?.includes("Accepted methods"), false, "any method needs no field");

	await press(button(/Add option/));
	await settle();
	const item = [...document.querySelectorAll("[role=menuitem]")].find((element) => element.textContent?.includes("Accepted methods"));
	assert.ok(item, "the menu offers the methods");
	await act(async () => (item as HTMLElement).click());
	await settle();
	assert.equal(shown("Accepted methods"), "Any method");
	assert.match(text(), /All options are added/);

	await press(button("Remove Accepted methods"));
	assert.match(text(), /Add option/);
});

test("a Webhook node with an unusual set of methods shows them as they are", async () => {
	await renderSetup(
		{
			id: "webhook",
			type: "webhook",
			methods: ["GET", "DELETE"],
			respond: "node",
		},
		{ readOnly: true },
	);
	assert.equal(shown("Accepted methods"), "GET, DELETE");
	assert.match(text(), /GET DELETE/);
	assert.doesNotMatch(text(), /Add option/, "a read-only flow has no options to add");
});

test("a signature check offers the provider found in the request and asks for a signing secret", async (context) => {
	// The option marked "Found in your request" names itself, so the Provider select keeps its own name.
	const unnamed: string[] = [];
	context.mock.method(console, "warn", (...args: unknown[]) => {
		if (String(args[0]).includes("aria-label")) unnamed.push(String(args[0]));
	});
	const request = { ...example, payload: { ...example.payload!, headers: { ...example.payload!.headers, "stripe-signature": "t=1,v1=abc" } } };
	const { last, recorded } = await renderSetup({ id: "verify", type: "verify", secret: "" }, { request, resources: { connections: [], secrets: ["STRIPE_SIGNING_SECRET", "OTHER"], destination: null } });
	assert.match(text(), /Your request has a Stripe signature\./);
	assert.equal(select("Provider").querySelector("option[value=stripe]")?.textContent?.trim(), "Stripe");

	await press(button("Use Stripe"));
	assert.equal(last<Extract<FlowNode, { type: "verify" }>>().provider, "stripe");
	assert.doesNotMatch(text(), /Your request has a Stripe signature/);

	await choose("Signing secret", "STRIPE_SIGNING_SECRET");
	assert.equal(last<Extract<FlowNode, { type: "verify" }>>().secret, "STRIPE_SIGNING_SECRET");

	await choose("Provider", "hmac");
	assert.equal(last<Extract<FlowNode, { type: "verify" }>>().header, "x-signature");
	await type(input("Signature header"), "x-hub-signature");
	assert.equal(last<Extract<FlowNode, { type: "verify" }>>().header, "x-hub-signature");

	await choose("Signing secret", "\u0000create");
	assert.deepEqual(recorded.pages, [{ kind: "secret" }]);
	assert.deepEqual(unnamed, [], "every select has a name");
});

test("a signature check without secrets offers to add one, or says who can", async () => {
	const { recorded } = await renderSetup(
		{
			id: "verify",
			type: "verify",
			provider: "twitch",
			secret: "GONE",
		},
		{ resources: { connections: [], secrets: [], destination: null } },
	);
	assert.match(text(), /There is no secret named GONE in this project\./);
	await press(button("Add signing secret…"));
	assert.deepEqual(recorded.pages, [{ kind: "secret" }]);
	await cleanup();

	await renderSetup(
		{
			id: "verify",
			type: "verify",
			provider: "twitch",
			secret: "",
		},
		{
			can: {
				secrets: false,
				connections: true,
				destinations: true,
				test: true,
			},
		},
	);
	assert.match(text(), /Ask someone who manages this project's secrets to add one\./);
	assert.equal(button("Add signing secret…").disabled, true);
});

test("an If node compares a value, hides the second value for exists, and says which way the request goes", async () => {
	const node: FlowNode = {
		id: "condition",
		type: "condition",
		value: "{{ body.type }}",
		operator: "equals",
		compare: "order.created",
	};
	const run: FlowRun = {
		requestId: "example",
		runs: {
			condition: {
				scope,
				groups: [],
				state: "ok",
				port: "yes",
			},
		},
		order: [],
		edges: [],
		answer: null,
	};
	const { last } = await renderSetup(node, { run });
	assert.match(text(), /order\.created, so Yes/);

	await write("compare", "order.paid");
	assert.equal(last<Extract<FlowNode, { type: "condition" }>>().compare, "order.paid");
	await write("value", "{{ body.id }}");
	assert.equal(last<Extract<FlowNode, { type: "condition" }>>().value, "{{ body.id }}");

	await choose("Comparison", "exists");
	assert.equal(last<Extract<FlowNode, { type: "condition" }>>().operator, "exists");
	assert.equal(document.querySelector('[data-field="compare"]'), null);
});

test("an If node with a fixed value explains that the value has to come from the request", async () => {
	const node: FlowNode = {
		id: "condition",
		type: "condition",
		value: "fixed",
		operator: "equals",
		compare: "other",
	};
	const run: FlowRun = {
		requestId: "example",
		runs: {
			condition: {
				scope,
				groups: [],
				state: "ok",
				port: "no",
			},
		},
		order: [],
		edges: [],
		answer: null,
	};
	await renderSetup(node, { run });
	// The node isn't set up, so it names the reason instead of a path it would always take.
	assert.match(text(), /Use a value from the request, like \{\{ body\.type \}\}\. A fixed value would take the same path every time\./);
	assert.doesNotMatch(text(), /, so (Yes|No)/);
	await write("value", "{{ body.type }}");
	assert.doesNotMatch(text(), /Use a value from the request/);
});

test("Set fields adds, names, fills and removes rows, and explains names it can't use", async () => {
	const { last } = await renderSetup({ id: "set", type: "set", fields: [] });
	assert.match(text(), /Drag a value from Input/);
	await press(button("Add field"));
	assert.deepEqual(last<Extract<FlowNode, { type: "set" }>>().fields, [{ name: "", value: "" }]);

	const name = document.querySelector<HTMLInputElement>('input[aria-label="Field name"]');
	assert.ok(name);
	await type(name, "order id");
	assert.match(text(), /Use a name without spaces\./);
	await type(name, "");
	await write("value0", "{{ body.id }}");
	assert.match(text(), /Give this field a name\./);
	await type(name, "orderId");
	assert.deepEqual(last<Extract<FlowNode, { type: "set" }>>().fields, [{ name: "orderId", value: "{{ body.id }}" }]);

	await press(button("Add field"));
	const second = document.querySelectorAll<HTMLInputElement>('input[aria-label="Field name"]')[1];
	await type(second, "orderId");
	assert.match(text(), /Another field is already called orderId\./);

	await press(button("Remove orderId"));
	assert.equal(last<Extract<FlowNode, { type: "set" }>>().fields.length, 1);
});

test("Set fields takes a value dropped from Input as a new field", async () => {
	const { registry } = makeRegistry({ dragging: true });
	const { recorded } = await renderSetup({ id: "set", type: "set", fields: [{ name: "a", value: "1" }] }, {}, (children) => <FieldRegistry value={registry}>{children}</FieldRegistry>);
	const zone = button("Add field").parentElement!;
	const carried = transfer({ [valueDragType]: "body.data.order.total" });
	await fire(zone, "onDragOver", { dataTransfer: carried });
	assert.equal(carried.dropEffect, "copy");
	assert.match(text(), /Drop to add the field/);
	await fire(zone, "onDragLeave");
	assert.doesNotMatch(text(), /Drop to add the field/);
	await fire(zone, "onDragOver", { dataTransfer: transfer({ "text/plain": "x" }) });
	assert.doesNotMatch(text(), /Drop to add the field/, "other drags are ignored");
	await fire(zone, "onDrop", { dataTransfer: carried });
	assert.deepEqual(recorded.added, ["body.data.order.total"]);
	await fire(zone, "onDrop", { dataTransfer: transfer() });
	assert.deepEqual(recorded.added, ["body.data.order.total"], "a drop without a value adds nothing");
});

test("Set fields stops at 20 fields", async () => {
	await renderSetup({ id: "set", type: "set", fields: Array.from({ length: 20 }, (_, index) => ({ name: `f${index}`, value: "x" })) });
	assert.match(text(), /20 fields at most/);
});

test("a message node picks or creates a connection of its channel and writes the text", async () => {
	const node: FlowNode = {
		id: "message",
		type: "message",
		channel: "discord",
		connection: "11111111-1111-4111-8111-111111111111",
		text: "",
	};
	const { last, recorded } = await renderSetup(node, { connections, resources: { connections: [], secrets: [], destination: null } });
	assert.deepEqual(optionsOf("Connection"), ["#alerts", "#ops", "New Discord connection…"]);

	await press(button("Replace URL"));
	assert.deepEqual(recorded.pages.at(-1), { kind: "replace" });

	await choose("Connection", "22222222-2222-4222-8222-222222222222");
	assert.equal(last<Extract<FlowNode, { type: "message" }>>().connection, "22222222-2222-4222-8222-222222222222");
	assert.doesNotMatch(text(), /Replace URL/, "a connection this user can't manage can't be replaced");

	await choose("Connection", "\u0000create");
	assert.deepEqual(recorded.pages.at(-1), { kind: "connect", channel: "discord" });

	await write("text", "Paid: {{ body.data.order.total }}");
	assert.equal(last<Extract<FlowNode, { type: "message" }>>().text, "Paid: {{ body.data.order.total }}");
	assert.match(text(), /Paid: 4900/);
});

test("a message node says when its connection was removed or there is none yet", async () => {
	await renderSetup(
		{
			id: "message",
			type: "message",
			channel: "discord",
			connection: "44444444-4444-4444-8444-444444444444",
			text: "",
		},
		{ connections },
	);
	assert.match(text(), /This connection was removed\. Choose another one\./);
	await cleanup();

	const { recorded } = await renderSetup(
		{
			id: "message",
			type: "message",
			channel: "teams",
			connection: null,
			text: "",
		},
		{ connections },
	);
	assert.match(text(), /Not connected\. Nothing is sent\./);
	await press(button("Connect Teams…"));
	assert.deepEqual(recorded.pages, [{ kind: "connect", channel: "teams" }]);
	await cleanup();

	await renderSetup(
		{
			id: "message",
			type: "message",
			channel: "teams",
			connection: null,
			text: "",
		},
		{
			can: {
				secrets: true,
				connections: false,
				destinations: true,
				test: true,
			},
		},
	);
	assert.match(text(), /Ask someone who manages notifications in this project to connect it\./);
});

test("a send node chooses the destination, reports a failed change and can send a new body", async () => {
	let fail = false;
	const chosen: string[] = [];
	const { last, recorded } = await renderSetup(
		{ id: "send", type: "send", body: "event" },
		{
			destinations,
			destination: destinations[1],
			chooseDestination: async (id) => {
				if (fail) throw new Error("The destination is gone.");
				chosen.push(id);
			},
		},
	);
	assert.match(text(), /No app in this destination yet\./);
	assert.deepEqual(optionsOf("Destination"), ["Orders", "Empty", "Legacy", "Connect another app…"]);

	await choose("Destination", "group-1");
	await settle();
	assert.deepEqual(chosen, ["group-1"]);

	fail = true;
	await choose("Destination", "group-3");
	await settle();
	assert.match(text(), /Couldn't change the destination/);
	assert.match(text(), /The destination is gone\./);

	await choose("Destination", "\u0000create");
	assert.deepEqual(recorded.pages, [{ kind: "destination" }]);

	await choose("What to send", "template");
	assert.equal(last<Extract<FlowNode, { type: "send" }>>().body, "template");
	await write("template", '{ "total": {{ body.data.order.total }} }');
	assert.equal(last<Extract<FlowNode, { type: "send" }>>().contentType, "application/json");
});

test("a send node without a destination offers to connect the app", async () => {
	const { recorded } = await renderSetup({ id: "send", type: "send", body: "event" });
	assert.match(text(), /Not connected\. Nothing is delivered\./);
	await press(button("Connect your app…"));
	assert.deepEqual(recorded.pages, [{ kind: "destination" }]);
});

test("retry and drop nodes keep a delay and a reason, and count the reason's length near the limit", async () => {
	const { last } = await renderSetup({
		id: "retry",
		type: "retry",
		reason: "",
		delayMs: 60000,
	});
	assert.equal(shown("Try again after"), "1 minute");
	await choose("Try again after", "1800000");
	assert.equal(last<Extract<FlowNode, { type: "retry" }>>().delayMs, 1800000);
	await type(input("Reason"), "x".repeat(185));
	assert.equal(last<Extract<FlowNode, { type: "retry" }>>().reason.length, 185);
	assert.match(text(), /185\/200/);
	await cleanup();

	const drop = await renderSetup({ id: "drop", type: "drop", reason: "" });
	await type(input("Reason"), "Test events");
	assert.equal(drop.last<Extract<FlowNode, { type: "drop" }>>().reason, "Test events");
});

test("a drop node can delete the event, which then needs no reason", async () => {
	const { last } = await renderSetup({ id: "drop", type: "drop", reason: "" });

	const toggle = () => document.querySelector<HTMLInputElement>("input[role=switch]")!;

	await act(async () => toggle().click());
	assert.equal(last<Extract<FlowNode, { type: "drop" }>>().deleteEvent, true);
	assert.doesNotMatch(text(), /Reason/);
	await act(async () => toggle().click());
	assert.equal(last<Extract<FlowNode, { type: "drop" }>>().deleteEvent, undefined);
	assert.match(text(), /Reason/);
});

test("a signature check recognises a GitHub request", async () => {
	const request = { ...example, payload: { ...example.payload!, headers: { ...example.payload!.headers, "x-hub-signature-256": "sha256=abc" } } };
	const { last } = await renderSetup({ id: "verify", type: "verify", secret: "" }, { request });
	await press(button("Use GitHub"));
	const node = last<Extract<FlowNode, { type: "verify" }>>();
	assert.deepEqual([node.provider, node.header], ["github", undefined]);
});

test("a code node points out a secret it reads that isn't set", async () => {
	const { recorded } = await renderSetup({ id: "code", type: "code", body: "return { key: secrets.API_KEY };" }, { resources: { connections: [], secrets: [], destination: null } });
	assert.match(text(), /which isn't set\./);
	await press(button("Add secret"));
	assert.deepEqual(recorded.pages, [{ kind: "secret", name: "API_KEY" }]);
});

test("a script from before flows says it runs as it is", async () => {
	await renderSetup({
		id: "script",
		type: "script",
		stage: "ingress",
		body: "return input;",
	});
	assert.match(text(), /Code written before this route was a flow\./);
});

test("Input groups show what nodes added, the saved metadata, the body and the headers", async () => {
	const picked: string[] = [];
	const added: FlowNode = { id: "set", type: "set", fields: [] };
	await render(<ScopeGroups scope={{ ...scope, metadata: { tenant: "acme" } }} groups={[{ title: "Fields", node: added, added: { orderId: "ord_1001" } }]} onPick={(path) => picked.push(path)} />);
	assert.match(text(), /Fields1 field/);
	assert.match(text(), /Saved with the event1 field/);
	await press(button(/orderId/));
	assert.deepEqual(picked, ["data.orderId"]);
	await press(button(/^Headers/));
	await press(button(/user-agent/));
	assert.deepEqual(picked, ["data.orderId", "headers.user-agent"]);
	await cleanup();

	await render(<ScopeGroups scope={{ ...scope, body: "plain text" }} groups={[]} onPick={(path) => picked.push(path)} />);
	await press(button("plain text"));
	assert.equal(picked.at(-1), "body");
});

test("a value row is clicked or dragged into a field, and a group folds", async () => {
	const { registry, state } = makeRegistry({ targetLabel: "Message", teaching: true });
	const picked: string[] = [];
	await render(
		<FieldRegistry value={registry}>
			<DataGroup title='Body' count='2 fields'>
				<ValueTree value={{ id: "ord_1", "odd key": 1, list: [1, 2] }} path='body' before={{ id: "old", list: [1, 2] }} onPick={(path) => picked.push(path)} />
			</DataGroup>
		</FieldRegistry>,
	);
	assert.match(text(), /Into Message/);
	assert.match(text(), /old → ord_1/);
	assert.match(text(), /Changed/);
	assert.match(text(), /New/);
	const row = button(/^id/);
	await press(row);
	assert.deepEqual(picked, ["body.id"]);

	const carried = transfer();
	await fire(row, "onDragStart", { dataTransfer: carried });
	assert.deepEqual(carried.stored, { [valueDragType]: "body.id", "text/plain": "{{ body.id }}" });
	assert.equal(carried.effectAllowed, "copy");
	await fire(row, "onDragEnd");
	assert.deepEqual(state.dragging, [true, false]);
	await settle();

	const fold = button(/^Body/);
	assert.equal(fold.getAttribute("aria-expanded"), "true");
	await press(fold);
	assert.equal(fold.getAttribute("aria-expanded"), "false");
	assert.doesNotMatch(text(), /ord_1/);
});

test("a template field shows paths as pills, inserts picked and dropped values and keeps typing plain", async () => {
	const changes: string[] = [];
	const { registry, state } = makeRegistry();
	const executed: string[] = [];
	const execCommand = document.execCommand;
	document.execCommand = ((command: string, _ui?: boolean, value?: string) => {
		executed.push(value === undefined ? command : `${command}:${value}`);

		return true;
	}) as typeof document.execCommand;
	try {
		await render(
			<FieldRegistry value={registry}>
				<TemplateField name='text' label='Message' multiline value='Hi <b> {{ body.data.order.customer.name }} {{ body.missing }} {{ body.id.length > 3 }}' scope={scope} onChange={(value) => changes.push(value)} />
			</FieldRegistry>,
		);
		const element = field("text");
		const pills = [...element.querySelectorAll<HTMLElement>("[data-path]")];
		assert.deepEqual(
			pills.map((pill) => pill.textContent),
			["name", "missing"],
		);
		assert.equal(pills[0].title, "body.data.order.customer.name: Mia");
		assert.equal(pills[1].title, "body.missing: not in this request");
		assert.match(element.textContent ?? "", /Hi <b> .*\{\{ body\.id\.length > 3 \}\}/);

		await fire(element, "onFocus");
		assert.deepEqual(state.focused, ["text"]);
		await fire(element, "onBlur");

		await fire(element, "onKeyDown", { key: "Enter" });
		await fire(element, "onKeyDown", { key: "Enter", metaKey: true });
		await fire(element, "onKeyDown", { key: "a" });
		await fire(element, "onPaste", { clipboardData: { getData: () => "pasted" } });
		assert.deepEqual(executed, ["insertLineBreak", "insertText:pasted"]);

		await press(button("Insert a value into Message"));
		await settle();
		await press(button("Pick order id"));
		await settle();
		assert.match(changes.at(-1) ?? "", /\{\{ body\.data\.order\.id \}\}$/, "a picked value goes to the end");

		const carried = transfer({ [valueDragType]: "body.type" });
		await fire(element, "onDragEnter", { dataTransfer: carried });
		await fire(element, "onDragOver", { dataTransfer: carried });
		assert.equal(carried.dropEffect, "copy");
		await fire(element, "onDragLeave");
		await fire(element, "onDrop", { dataTransfer: carried, clientX: 0, clientY: 0 });
		assert.match(changes.at(-1) ?? "", /\{\{ body\.type \}\}$/);
		assert.equal(window.localStorage.getItem("payloadbay.flow.mapped"), "1", "the tip stops once a value was used");

		await act(async () => {
			element.innerHTML = "<div>one</div><div>two<br></div>";
			reactProps(element).onInput({});
		});
		assert.equal(changes.at(-1), "one\ntwo");
		await act(async () => {
			element.innerHTML = "<br>";
			reactProps(element).onInput({});
		});
		assert.equal(changes.at(-1), "");
		assert.equal(element.innerHTML, "", "an emptied field shows its placeholder again");
	} finally {
		document.execCommand = execCommand;
	}
});

test("an empty template field teaches dragging a value the first time it is focused", async () => {
	const { registry, state } = makeRegistry({ dragging: true });
	await render(
		<FieldRegistry value={registry}>
			<TemplateField name='value' label='Value' value='' scope={scope} onChange={() => undefined} />
		</FieldRegistry>,
	);
	await fire(field("value"), "onFocus");
	assert.match(text(), /Drag a value from Input, or click one\./);
	assert.deepEqual(state.teaching, [true]);
	await fire(field("value"), "onBlur");
	assert.deepEqual(state.teaching, [true, false]);
	await cleanup();

	await render(
		<FieldRegistry value={{ ...registry, picker: null }}>
			<TemplateField name='value' label='Value' value='' scope={null} onChange={() => undefined} />
		</FieldRegistry>,
	);
	await fire(field("value"), "onFocus");
	assert.match(text(), /Listen for a request to use its values here\./);
});

test("a read-only template field ignores drops", async () => {
	const changes: string[] = [];
	await render(<TemplateField name='value' label='Value' value='{{ body.id }}' scope={null} readOnly onChange={(value) => changes.push(value)} />);
	const element = field("value");
	assert.equal(element.getAttribute("contenteditable"), "false");
	assert.equal(element.querySelector<HTMLElement>("[data-path]")?.title, "body.id");
	const carried = transfer({ [valueDragType]: "body.type" });
	await fire(element, "onDragOver", { dataTransfer: carried });
	await fire(element, "onDrop", { dataTransfer: carried });
	assert.deepEqual(changes, []);
});

test("a signing secret page checks the name and value, saves the secret and selects it", async () => {
	const calls = mockApi(() => ({ json: {} }));
	const node: FlowNode = {
		id: "verify",
		type: "verify",
		provider: "stripe",
		secret: "",
	};
	let done = 0;
	const updates: FlowNode[] = [];
	const reloads: number[] = [];
	await render(
		<>
			<ToastHost />
			<SetupPageForm
				node={node}
				page={{ kind: "secret" }}
				env={{
					...baseEnv(),
					resources: { connections: [], secrets: ["STRIPE_SIGNING_SECRET"], destination: null },
					update: (_id, update) => updates.push(update(node)),
					reloadResources: async () => void reloads.push(1),
				}}
				onDone={() => done++}
			/>
		</>,
	);
	assert.match(text(), /1\. In Stripe, add an endpoint with this address/);
	assert.equal(input("Name").value, "STRIPE_SIGNING_SECRET_2");
	const form = document.querySelector("form")!;

	await type(input("Name"), "2bad");
	await act(async () => void form.requestSubmit());
	assert.match(text(), /Use letters, digits and underscores, starting with a letter\./);
	await type(input("Name"), "STRIPE_LIVE");
	await type(input("2. Paste its signing secret"), "nope");
	await act(async () => void form.requestSubmit());
	assert.match(text(), /Paste a Stripe signing secret, starting with whsec_/);
	assert.equal(calls.length, 0);

	await type(input("2. Paste its signing secret"), "whsec_abcdef");
	await act(async () => void form.requestSubmit());
	await settle();
	assert.deepEqual(calls[0], {
		method: "POST",
		path: "/secrets",
		body: {
			scope: { type: "project", id: "project-1" },
			name: "STRIPE_LIVE",
			value: "whsec_abcdef",
			note: "Signing secret for Stripe",
		},
	});
	assert.equal((updates[0] as Extract<FlowNode, { type: "verify" }>).secret, "STRIPE_LIVE");
	assert.equal(reloads.length, 1);
	assert.equal(done, 1);
	assert.match(text(), /STRIPE_LIVE saved/);
});

test("a secret page for code keeps the name the code reads and reports a failed save", async () => {
	mockApi(() => ({ status: 409, json: { error: { code: "conflict", message: "A secret with this name exists.", correlationId: "fixture" } } }));
	const node: FlowNode = { id: "code", type: "code", body: "secrets.API_KEY" };
	await render(<SetupPageForm node={node} page={{ kind: "secret", name: "API_KEY" }} env={baseEnv()} onDone={() => undefined} />);
	assert.equal(input("Name").readOnly, true);
	assert.match(text(), /The code reads it as secrets\.API_KEY\./);
	const form = document.querySelector("form")!;
	await type(input("Value"), "short");
	await act(async () => void form.requestSubmit());
	assert.match(text(), /Paste a secret with at least 8 characters\./);
	await type(input("Value"), "long enough");
	await act(async () => void form.requestSubmit());
	await settle();
	assert.match(text(), /A secret with this name exists\./);
});

test("connecting your app checks the address and hands it to the flow page", async () => {
	const apps: { name: string; url: string }[] = [];
	let done = 0;
	await render(<SetupPageForm node={{ id: "send", type: "send", body: "event" }} page={{ kind: "destination" }} env={{ ...baseEnv(), connectApp: async (name, url) => void apps.push({ name, url }) }} onDone={() => done++} />);
	const form = document.querySelector("form")!;
	await type(input("Address of your app"), "ftp://nope");
	await act(async () => void form.requestSubmit());
	assert.match(text(), /Enter an address that starts with https:\/\//);
	await type(input("Address of your app"), "https://shop.example.com/hooks");
	assert.doesNotMatch(text(), /Enter an address/, "typing clears the error");
	await type(input("Name"), "  ");
	await act(async () => void form.requestSubmit());
	await settle();
	assert.deepEqual(apps, [{ name: "My app", url: "https://shop.example.com/hooks" }]);
	assert.equal(done, 1);
});

test("connecting a chat checks the webhook first and creates the connection", async () => {
	let state = "failed";
	const calls = mockApi((call) => (call.path.endsWith("/check") ? { json: { state, name: state === "ok" ? "Payload Bot" : null, message: null } } : { json: { id: "55555555-5555-4555-8555-555555555555" } }));
	const node: FlowNode = {
		id: "message",
		type: "message",
		channel: "discord",
		connection: null,
		text: "",
	};
	const updates: FlowNode[] = [];
	let done = 0;
	await render(
		<>
			<ToastHost />
			<SetupPageForm node={node} page={{ kind: "connect", channel: "discord" }} env={{ ...baseEnv(), connections, update: (_id, update) => updates.push(update(node)) }} onDone={() => done++} />
		</>,
	);
	assert.equal(input("Name").value, "Discord");
	const form = document.querySelector("form")!;
	await type(input("Webhook URL"), "https://example.com/not-discord");
	await act(async () => void form.requestSubmit());
	assert.equal(calls.length, 0, "a URL of another service isn't checked");
	assert.ok(document.querySelector("[data-slot=textfield][data-invalid]"));

	await type(input("Webhook URL"), "https://discord.com/api/webhooks/1/abc");
	await type(input("Name"), "");
	await act(async () => void form.requestSubmit());
	await settle();
	assert.match(text(), /Discord doesn't know this webhook\. Copy the URL again\./);

	state = "ok";
	await act(async () => void form.requestSubmit());
	await settle();
	assert.deepEqual(calls.at(-1), { method: "POST", path: "/projects/project-1/alert-channels", body: { preset: "discord", name: "Payload Bot", url: "https://discord.com/api/webhooks/1/abc" } });
	assert.equal((updates[0] as Extract<FlowNode, { type: "message" }>).connection, "55555555-5555-4555-8555-555555555555");
	assert.match(text(), /Checked with Discord/);
	assert.match(text(), /It posts as Payload Bot\./);
	assert.equal(done, 1);
});

test("replacing a chat webhook URL renames it when the name changed and says Slack can't be checked", async () => {
	const calls = mockApi((call) => (call.path.endsWith("/check") ? { json: { state: "unchecked", name: null, message: null } } : { json: {} }));
	const node: FlowNode = {
		id: "message",
		type: "message",
		channel: "slack",
		connection: "33333333-3333-4333-8333-333333333333",
		text: "",
	};
	await render(
		<>
			<ToastHost />
			<SetupPageForm node={node} page={{ kind: "replace" }} env={{ ...baseEnv(), connections }} onDone={() => undefined} />
		</>,
	);
	assert.match(text(), /also to other routes that post to Team chat/);
	assert.equal(input("Name").value, "Team chat");
	await type(input("Webhook URL"), "https://hooks.slack.com/services/T/B/x");
	await type(input("Name"), "Team alerts");
	await act(async () => void document.querySelector("form")!.requestSubmit());
	await settle();
	assert.deepEqual(calls.at(-1), { method: "PATCH", path: "/alert-channels/33333333-3333-4333-8333-333333333333", body: { url: "https://hooks.slack.com/services/T/B/x", name: "Team alerts" } });
	assert.match(text(), /Slack saved/);
	assert.match(text(), /Slack can't be checked without posting\./);
});

function baseEnv(): FlowEnv {
	return {
		projectId: "project-1",
		endpointId: "route-1",
		flow: defaultFlow(),
		readOnly: false,
		resources: { connections: [], secrets: [], destination: null },
		connections: [],
		destinations: [],
		destination: null,
		request: example,
		loading: false,
		run: null,
		runToward: () => null,
		address: "https://in.example.com/r/route-1",
		listening: false,
		timedOut: false,
		testing: false,
		can: {
			secrets: true,
			connections: true,
			destinations: true,
			test: true,
		},
		update: () => undefined,
		open: () => undefined,
		listen: () => undefined,
		stop: () => undefined,
		useExample: () => undefined,
		test: async () => undefined,
		reloadResources: async () => undefined,
		chooseDestination: async () => undefined,
		connectApp: async () => undefined,
		codeStale: () => false,
	};
}
