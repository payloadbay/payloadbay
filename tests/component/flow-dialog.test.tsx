import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { useState } from "react";
import { cleanup, render, act } from "../helpers/component.ts";
import { ToastHost } from "@lib/feedback";
import type { FlowDefinition, FlowNode } from "@contracts/flow";
import { FlowDialog } from "@components/flow/flow-dialog";
import { RunPanel } from "@components/flow/flow-run-panel";
import { PublishDialog, VersionsPanel, type PublishProblem } from "@components/flow/flow-versions";
import { exampleRequest, runFlow, type FlowRequest, type FlowRun, type StepResult } from "@components/flow/flow-run";
import type { FlowEnv, Connection, Destination, SetupPage } from "@components/flow/flow-setup";
import type { FlowResources } from "@components/flow/flow-model";
import type { RowMenuItem } from "@components/ui/row-menu";

const original = globalThis.fetch;

afterEach(async () => {
	globalThis.fetch = original;
	await cleanup();
});

type Call = { method: string; path: string; body: unknown };

/** Answers API calls from the handler and records each call. Nothing leaves the test. */
function mockApi(handler: (call: Call) => { status?: number; json?: unknown }) {
	const calls: Call[] = [];
	globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
		const call = { method: init.method ?? "GET", path: String(input).replace(/^.*\/api\/v1/, ""), body: init.body ? JSON.parse(String(init.body)) : undefined };
		calls.push(call);
		const answer = handler(call);

		return new Response(JSON.stringify(answer.json ?? {}), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;

	return calls;
}

const failure = (code: string, message: string) => ({ error: { code, message, correlationId: "fixture" } });

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

const text = () => document.body.textContent ?? "";

function button(name: string | RegExp, root: ParentNode = document) {
	const found = [...root.querySelectorAll("button")].find((item) => (typeof name === "string" ? item.textContent?.trim() === name || item.getAttribute("aria-label") === name : name.test(item.textContent ?? "")));
	assert.ok(found, "No button " + name);

	return found;
}

const press = (element: HTMLElement) => act(async () => element.click());

function column(name: string) {
	const found = document.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
	assert.ok(found, "No column " + name);

	return found;
}

/** A value row in a data tree, by its path. */
function value(path: string, root: ParentNode = document) {
	const found = [...root.querySelectorAll<HTMLButtonElement>("button[title]")].find((item) => item.title.startsWith(path + ":"));
	assert.ok(found, "No value " + path);

	return found;
}

/** happy-dom does not turn a dispatched input event into a React change, so call the field's handler. */
async function reactProp(element: Element, name: string, event: Record<string, unknown>) {
	await act(async () => {
		const props = (element as unknown as Record<string, Record<string, (event: unknown) => void>>)[Object.keys(element).find((key) => key.startsWith("__reactProps"))!];
		props[name]({
			target: element,
			currentTarget: element,
			preventDefault() {},
			stopPropagation() {},
			...event,
		});
	});
}

const connectionId = "00000000-0000-4000-8000-000000000001";

const connection: Connection = {
	id: connectionId,
	name: "#alerts",
	preset: "discord",
	host: null,
	canManage: true,
};

const destination: Destination = { id: "group-1", name: "Orders app", targets: [{ id: "target-1", name: "Primary", deliveryUrl: "https://orders.example.test/hook" }] };

const example = exampleRequest();

const received: FlowRequest = {
	...example,
	id: "evt-1",
	kind: "event",
	receivedAt: "2026-12-18T09:30:00.000Z",
	status: 200,
};

function flowOf(...nodes: FlowNode[]): FlowDefinition {
	const all: FlowNode[] = [
		{
			id: "webhook",
			type: "webhook",
			methods: ["POST"],
			respond: "node",
		},
		...nodes,
	];

	return { version: 1, nodes: all, edges: all.slice(1).map((node, index) => ({ from: all[index].id, port: all[index].type === "condition" ? "yes" : "next", to: node.id })) };
}

type Log = {
	updates: FlowDefinition[];
	opened: string[];
	listen: number;
	stop: number;
	examples: number;
	tests: number;
	closed: number;
};

type Setup = {
	flow: FlowDefinition;
	nodeId: string;
	request?: FlowRequest | null;
	steps?: Record<string, StepResult>;
	/** Replaces the run worked out from the flow. */
	run?: FlowRun | null;
	runToward?: (id: string) => FlowRun | null;
	env?: Partial<FlowEnv>;
	actions?: (node: FlowNode) => RowMenuItem[];
	page?: SetupPage | null;
	fresh?: boolean;
};

function runOf(flow: FlowDefinition, request: FlowRequest, resources: FlowResources, steps: Record<string, StepResult> = {}, extra: { toward?: string } = {}) {
	return runFlow(flow, {
		request: { id: request.id, kind: request.kind, payload: request.payload! },
		resources,
		stepOf: (node) => steps[node.id],
		...extra,
	});
}

/** Opens one node of a flow that keeps the edits made in the dialog, like the flow page does. */
async function openDialog(setup: Setup) {
	const log: Log = {
		updates: [],
		opened: [],
		listen: 0,
		stop: 0,
		examples: 0,
		tests: 0,
		closed: 0,
	};
	const resources: FlowResources = setup.env?.resources ?? { connections: [connection], secrets: [], destination: { name: destination.name, targets: ["Primary"] } };

	function Page() {
		const [flow, setFlow] = useState(setup.flow);

		const request = setup.request === undefined ? example : setup.request;
		const run = setup.run !== undefined ? setup.run : request?.payload ? runOf(flow, request, resources, setup.steps) : null;
		const env: FlowEnv = {
			projectId: "project-1",
			endpointId: "route-1",
			flow,
			readOnly: false,
			resources,
			connections: [connection],
			destinations: [destination],
			destination,
			request,
			loading: false,
			run,
			runToward: setup.runToward ?? (() => null),
			address: "https://in.example.test/route-1",
			listening: false,
			timedOut: false,
			testing: false,
			can: {
				secrets: true,
				connections: true,
				destinations: true,
				test: true,
			},
			update: (id, update) =>
				setFlow((current) => {
					const next = { ...current, nodes: current.nodes.map((node) => (node.id === id ? update(node) : node)) };
					log.updates.push(next);

					return next;
				}),
			open: (id) => void log.opened.push(id),
			listen: () => void log.listen++,
			stop: () => void log.stop++,
			useExample: () => void log.examples++,
			test: async () => void log.tests++,
			reloadResources: async () => undefined,
			chooseDestination: async () => undefined,
			connectApp: async () => undefined,
			codeStale: () => false,
			...setup.env,
		};

		return (
			<>
				<ToastHost />
				<FlowDialog nodeId={setup.nodeId} env={env} nodeActions={setup.actions ?? (() => [])} page={setup.page} fresh={setup.fresh} onClose={() => void log.closed++} />
			</>
		);
	}

	await render(<Page />);

	return log;
}

const nodeOf = (flow: FlowDefinition, id: string) => flow.nodes.find((node) => node.id === id);

test("clicking an input value in Set fields adds it as a new field named after the value", async () => {
	const flow = flowOf({ id: "first", type: "set", fields: [{ name: "kind", value: "{{ body.type }}" }] }, { id: "fields", type: "set", fields: [] });
	const log = await openDialog({ flow, nodeId: "fields" });

	const input = column("Input");
	assert.match(input.textContent ?? "", /Set fields|first/i, "the fields the node before added are a group of their own");
	assert.match(input.textContent ?? "", /a new field|Tap a value to add it as a field/);

	await press(value("body.data.order.total", input));
	const added = nodeOf(log.updates.at(-1)!, "fields");
	assert.deepEqual(added?.type === "set" && added.fields, [{ name: "total", value: "{{ body.data.order.total }}" }]);
});

test("a field used last takes the next clicked value, and the value picker inserts into its own field", async () => {
	const flow = flowOf({ id: "fields", type: "set", fields: [{ name: "kind", value: "" }] });
	const log = await openDialog({ flow, nodeId: "fields" });

	const field = document.querySelector<HTMLElement>('[role="textbox"][data-field]');
	assert.ok(field, "the field's value is a template field");
	await reactProp(field, "onFocus", {});
	await press(value("body.type", column("Input")));
	await settle();
	const set = nodeOf(log.updates.at(-1) ?? flow, "fields");
	assert.ok(set?.type === "set" && set.fields.length === 1, "the value goes into the chosen field, not into a new one");
	assert.match(set.fields[0].value, /body\.type/);

	const before = log.updates.length;
	await press(button("Insert a value into " + field.getAttribute("aria-label")));
	const picker = document.querySelector<HTMLElement>(`[aria-label="Values for ${field.getAttribute("aria-label")}"]`);
	assert.ok(picker, "the picker lists the values that reach the node");
	await press(value("body.id", picker));
	await settle();
	assert.ok(log.updates.length > before, "the picked value is inserted into the field");
	const picked = nodeOf(log.updates.at(-1)!, "fields");
	assert.ok(picked?.type === "set" && picked.fields.length === 1 && /body\.id/.test(picked.fields[0].value));
});

test("the node name saves as it is typed, an empty name goes back to the kind, and Enter leaves the field", async () => {
	const flow = flowOf({ id: "fields", type: "set", fields: [{ name: "kind", value: "{{ body.type }}" }] });
	const deleted: string[] = [];
	const log = await openDialog({
		flow,
		nodeId: "fields",
		actions: (node) => [
			{
				id: "delete",
				label: "Delete",
				danger: true,
				onAction: () => void deleted.push(node.id),
			},
		],
	});

	const name = document.querySelector<HTMLInputElement>('input[aria-label="Node name"]');
	assert.ok(name);
	await reactProp(name, "onChange", { target: { value: "Order kind" } });
	assert.equal(nodeOf(log.updates.at(-1)!, "fields")?.label, "Order kind");
	assert.equal(name.value, "Order kind");

	await reactProp(name, "onBlur", { target: { value: "  " } });
	assert.equal(nodeOf(log.updates.at(-1)!, "fields")?.label, undefined);

	let stopped = false;
	await reactProp(name, "onKeyDown", { key: "Enter", stopPropagation: () => (stopped = true), currentTarget: name });
	assert.ok(stopped, "Enter and Escape stay in the name");
	stopped = false;
	await reactProp(name, "onKeyDown", { key: "a", stopPropagation: () => (stopped = true), currentTarget: name });
	assert.ok(!stopped);

	await press(button("More actions for Set fields"));
	const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) => entry.textContent?.includes("Delete"));
	assert.ok(item, "the node's actions are in its menu");
	await press(item);
	assert.deepEqual(deleted, ["fields"]);

	await press(button("Open Webhook"));
	assert.deepEqual(log.opened, ["webhook"], "the step before opens from the Input column");

	await press(button("Close"));
	assert.equal(log.closed, 1);
});

test("on narrow screens the columns are tabs, and Escape closes the dialog", async () => {
	const flow = flowOf({ id: "fields", type: "set", fields: [{ name: "kind", value: "{{ body.type }}" }] });
	const log = await openDialog({ flow, nodeId: "fields" });

	const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
	assert.deepEqual(
		tabs.map((tab) => tab.textContent),
		["Input", "Setup", "Output"],
	);
	await press(tabs[0]);
	assert.equal(tabs[0].getAttribute("aria-selected"), "true");
	assert.equal(column("Setup").className.includes("max-lg:hidden"), true);
	await press(tabs[2]);
	assert.equal(tabs[2].getAttribute("aria-selected"), "true");
	assert.match(column("Output").textContent ?? "", /1 field added/);

	const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
	assert.ok(dialog);
	await act(async () => void dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
	await settle();
	assert.equal(log.closed, 1);
});

test("a chat node sends one test message for real and shows what came back", async () => {
	const flow = flowOf({
		id: "tell",
		type: "message",
		channel: "discord",
		connection: connectionId,
		text: "New {{ body.type }}",
	});
	let answer: { status?: number; json?: unknown } = { json: { sent: true, status: 204, message: null } };
	const calls = mockApi(() => answer);
	await openDialog({ flow, nodeId: "tell" });

	assert.match(column("Output").textContent ?? "", /New order\.created/);
	assert.match(column("Output").textContent ?? "", /Mocked/);
	await press(button("Send test message"));
	await settle();
	assert.deepEqual(calls.at(-1), { method: "POST", path: "/endpoints/route-1/flow/message-test", body: { connection: connectionId, text: "New order.created" } });
	assert.match(column("Output").textContent ?? "", /Sent at .*Check the channel\./);

	answer = { json: { sent: false, status: 404, message: null } };
	const dialog = document.querySelector<HTMLElement>('[role="dialog"] div');
	assert.ok(dialog);
	await act(async () => void dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })));
	await settle();
	assert.equal(calls.length, 2, "Ctrl+Enter runs the node's action");
	assert.match(column("Output").textContent ?? "", /The service answered 404\./);
	assert.match(column("Output").textContent ?? "", /Failed/);

	answer = { status: 502, json: failure("bad_gateway", "Discord is down") };
	await press(button("Send test message"));
	await settle();
	assert.match(text(), /Couldn't run the test/);
	assert.match(text(), /Discord is down/);
});

test("a chat node that isn't connected or has no text explains why it can't send", async () => {
	await openDialog({
		flow: flowOf({
			id: "tell",
			type: "message",
			channel: "slack",
			connection: null,
			text: "Hi",
		}),
		nodeId: "tell",
	});
	assert.match(column("Output").textContent ?? "", /Not connected yet/);
	assert.match(column("Output").textContent ?? "", /Connect Slack to see what will be sent\./);
	assert.equal(button("Send test message").hasAttribute("disabled") || button("Send test message").getAttribute("data-disabled") === "true", true);
	await cleanup();

	await openDialog({
		flow: flowOf({
			id: "tell",
			type: "message",
			channel: "discord",
			connection: connectionId,
			text: "",
		}),
		nodeId: "tell",
	});
	assert.match(column("Output").textContent ?? "", /Write the message to see it here\./);
});

test("a Send node posts its request once to the destination's first app", async () => {
	const flow = flowOf({
		id: "deliver",
		type: "send",
		body: "template",
		template: '{"order":"{{ body.data.order.id }}"}',
		contentType: "application/json",
	});
	let answer: { status?: number; json?: unknown } = { json: { delivered: true, status: 202 } };
	const calls = mockApi(() => answer);
	await openDialog({ flow, nodeId: "deliver" });

	assert.match(column("Output").textContent ?? "", /POST https:\/\/orders\.example\.test\/hook/);
	await press(button("Send test request"));
	await settle();
	assert.deepEqual(calls.at(-1), { method: "POST", path: "/targets/target-1/test", body: { body: '{"order":"ord_1001"}', contentType: "application/json" } });
	assert.match(column("Output").textContent ?? "", /Sent for real\. Primary answered 202\./);

	answer = { json: { delivered: false, status: null } };
	await press(button("Send test request"));
	await settle();
	assert.match(column("Output").textContent ?? "", /Primary didn't answer\./);
});

test("a Send node without a destination asks to connect the app", async () => {
	await openDialog({ flow: flowOf({ id: "deliver", type: "send", body: "event" }), nodeId: "deliver", env: { destination: null } });
	assert.match(column("Output").textContent ?? "", /Connect your app to see what will be sent\./);
});

test("Code runs from the dialog and shows what it added, its logs and where it stopped", async () => {
	const flow = flowOf({ id: "code", type: "code", body: "return { total: body.data.order.total / 100 };" });
	let log = await openDialog({ flow, nodeId: "code" });
	assert.match(column("Output").textContent ?? "", /Not run yet/);
	await press(button("Run code", column("Output")));
	assert.equal(log.tests, 1);
	await press(button("Run code", column("Setup")));
	await settle();
	assert.equal(log.tests, 2, "the action in the header runs the code too");
	await cleanup();

	log = await openDialog({
		flow,
		nodeId: "code",
		steps: {
			code: {
				outcome: "error",
				message: "total is not defined",
				line: 2,
				logs: [
					{ level: "warn", message: "careful" },
					{ level: "error", message: "boom" },
					{ level: "info", message: "hello" },
				],
			},
		},
	});
	const output = column("Output").textContent ?? "";
	assert.match(output, /total is not defined/);
	assert.match(output, /The code stopped at line 2\./);
	assert.match(output, /careful.*boom.*hello/);
	await cleanup();

	await openDialog({
		flow,
		nodeId: "code",
		steps: { code: { outcome: "next", data: { total: 49, type: "changed" }, logs: [{ level: "info", message: "done" }] } },
		env: { codeStale: () => true },
	});
	assert.match(column("Output").textContent ?? "", /Changed since the last run/);
	assert.match(column("Output").textContent ?? "", /Unchanged/);
	await cleanup();

	await openDialog({ flow, nodeId: "code", steps: { code: { outcome: "next", data: {} } } });
	assert.match(column("Output").textContent ?? "", /No new fields/);
	await cleanup();

	await openDialog({ flow, nodeId: "code", steps: { code: { outcome: "next", data: { total: 49 }, large: true } } });
	assert.match(column("Output").textContent ?? "", /1 field added, too large to show in full/);
});

test("Code that the request doesn't reach can't run, and without a request it asks for one", async () => {
	const flow = flowOf({ id: "code", type: "code", body: "return {};" });
	const toward = runOf(flow, example, { connections: [], secrets: [], destination: null });
	const log = await openDialog({
		flow,
		nodeId: "code",
		run: { ...toward, runs: { webhook: toward.runs.webhook }, order: ["webhook"] },
		runToward: () => toward,
	});
	assert.match(column("Input").textContent ?? "", /This request took the other path\. You can still use its values here\./);
	assert.match(column("Output").textContent ?? "", /This request took the other path/);
	await press(button("Run code", column("Setup")));
	assert.equal(log.tests, 0);
	await cleanup();

	const quiet = await openDialog({ flow, nodeId: "code", request: null });
	assert.match(column("Input").textContent ?? "", /No input yet/);
	assert.match(column("Output").textContent ?? "", /No output yet/);
	await press(button("Listen for a request", column("Input")));
	assert.equal(quiet.listen, 1);
});

test("a node after one that stopped says why and opens the node to fix", async () => {
	const flow = flowOf(
		{ id: "code", type: "code", body: "throw 1" },
		{
			id: "answer",
			type: "respond",
			store: false,
			response: { status: 200, body: "ok", contentType: "text/plain" },
		},
	);
	let log = await openDialog({ flow, nodeId: "answer", steps: { code: { outcome: "error", message: "It threw" } } });
	assert.match(column("Input").textContent ?? "", /Code broke/);
	assert.match(column("Input").textContent ?? "", /It threw/);
	await press(button("Open Code", column("Input")));
	assert.deepEqual(log.opened, ["code"]);
	await cleanup();

	log = await openDialog({ flow, nodeId: "answer", steps: { code: { outcome: "setup" } } });
	assert.match(column("Input").textContent ?? "", /Code isn't set up/);
	await press(button("Open Code", column("Input")));
	assert.deepEqual(log.opened, ["code"]);
	await cleanup();

	const unknown = runOf(flow, example, { connections: [], secrets: [], destination: null });
	log = await openDialog({ flow, nodeId: "answer", run: { ...unknown, runs: { webhook: unknown.runs.webhook, code: unknown.runs.code }, order: ["webhook", "code"] } });
	assert.match(column("Input").textContent ?? "", /Code hasn't run yet/);
	await press(button("Test flow", column("Input")));
	assert.equal(log.tests, 1);
	await cleanup();

	await openDialog({ flow, nodeId: "answer", env: { loading: true } });
	assert.match(column("Input").textContent ?? "", /Loading the request/);
});

test("an If node shows the path this request takes and opens the next node", async () => {
	const flow = flowOf(
		{
			id: "check",
			type: "condition",
			value: "{{ body.type }}",
			operator: "equals",
			compare: "order.created",
		},
		{
			id: "answer",
			type: "respond",
			store: false,
			response: { status: 200, body: '{"ok":true}', contentType: "application/json" },
		},
	);
	const log = await openDialog({ flow, nodeId: "check" });
	const output = column("Output");
	assert.match(output.textContent ?? "", /Yes Respond/);
	assert.match(output.textContent ?? "", /This request/);
	assert.match(output.textContent ?? "", /No Nothing, the path ends/);
	await press(button(/^Yes/, output));
	assert.deepEqual(log.opened, ["answer"]);
	await cleanup();

	await openDialog({ flow, nodeId: "answer" });
	assert.match(column("Output").textContent ?? "", /The sender gets/);
	assert.match(column("Output").textContent ?? "", /\{\n {2}"ok": true\n\}/);
	await cleanup();

	// An If node isn't set up until its value reads the request; each case names what is missing.
	for (const [value, hint] of [
		["fixed", /Not set up yetUse a value from the request to see which path this request takes\./],
		["", /Not set up yetSet the condition to see which path this request takes\./],
	] as const) {
		const flow = flowOf({
			id: "check",
			type: "condition",
			value,
			operator: "equals",
			compare: "order.created",
		});
		await openDialog({ flow, nodeId: "check" });
		assert.match(column("Output").textContent ?? "", hint);
		await cleanup();
	}
});

test("the Webhook shows the request that arrived, or offers to listen or use an example", async () => {
	const flow = flowOf({
		id: "answer",
		type: "respond",
		store: false,
		response: { status: 200, body: "ok", contentType: "text/plain" },
	});
	let log = await openDialog({ flow, nodeId: "webhook", request: received });
	assert.equal(document.querySelector('section[aria-label="Input"]'), null, "the Webhook has no input column");
	assert.match(column("Output").textContent ?? "", /Received .* · POST/);
	assert.match(column("Output").textContent ?? "", /Signature not checked yet/);
	await press(button("Listen again"));
	assert.equal(log.listen, 1);
	await cleanup();

	log = await openDialog({ flow, nodeId: "webhook", request: { ...received, payload: { ...received.payload!, body: "plain text", text: "plain text" } } });
	assert.match(column("Output").textContent ?? "", /plain text/);
	await cleanup();

	log = await openDialog({
		flow,
		nodeId: "webhook",
		request: null,
		env: { listening: true },
	});
	assert.match(column("Output").textContent ?? "", /Waiting for a request/);
	await press(button("Use an example instead"));
	assert.equal(log.examples, 1);
	await press(button("Stop listening"));
	assert.equal(log.stop, 1);
	await cleanup();

	log = await openDialog({
		flow,
		nodeId: "webhook",
		request: null,
		env: { timedOut: true },
	});
	assert.match(column("Output").textContent ?? "", /No request arrived/);
	await press(button("Use an example"));
	assert.equal(log.examples, 1);
	await press(button("Listen for a request", column("Setup")));
	assert.equal(log.listen, 1);
	await cleanup();

	await openDialog({ flow, nodeId: "webhook", env: { loading: true } });
	assert.match(column("Output").textContent ?? "", /Loading the request/);
});

test("a setup page opened with the dialog goes back to the settings on Escape or Back", async () => {
	const flow = flowOf({ id: "deliver", type: "send", body: "event" });
	await openDialog({
		flow,
		nodeId: "deliver",
		page: { kind: "destination" },
		env: { destination: null },
	});
	assert.ok(column("Connect your app"), "the page replaces the settings");
	const content = document.querySelector<HTMLElement>('[role="dialog"] div');
	assert.ok(content);
	await act(async () => void content.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
	await settle();
	assert.ok(column("Setup"));

	await cleanup();
	await openDialog({
		flow,
		nodeId: "deliver",
		page: { kind: "destination" },
		env: { destination: null },
	});
	await press(button("Back to setup"));
	await settle();
	assert.ok(column("Setup"));
});

test("a Respond node shows the answer as the sender gets it, and an ending path says so", async () => {
	const flow = flowOf(
		{
			id: "answer",
			type: "respond",
			store: true,
			response: { status: 404, body: "{not json", contentType: "application/json" },
		},
		{
			id: "stop",
			type: "retry",
			reason: "later",
			delayMs: 60000,
		},
	);
	await openDialog({ flow, nodeId: "answer" });
	assert.match(column("Output").textContent ?? "", /\{not json/);
	assert.match(column("Output").textContent ?? "", /Then the event is saved and the flow goes on\./);
	await cleanup();

	await openDialog({ flow, nodeId: "stop" });
	assert.match(column("Output").textContent ?? "", /run again after 1 minute/);
});

test("a Verify node says whether the signature matches", async () => {
	const flow = flowOf({
		id: "verify",
		type: "verify",
		provider: "stripe",
		secret: "STRIPE_SIGNING_SECRET",
	});
	await openDialog({
		flow,
		nodeId: "verify",
		request: received,
		env: { resources: { connections: [connection], secrets: ["STRIPE_SIGNING_SECRET"], destination: null } },
		steps: { verify: { outcome: "failed" } },
	});
	assert.match(column("Output").textContent ?? "", /doesn.t match/);
});

const panelFlow = flowOf({ id: "code", type: "code", body: "log('hi'); return {};" }, { id: "deliver", type: "send", body: "event" });

function renderPanel(steps: Record<string, StepResult>, extra: Partial<Parameters<typeof RunPanel>[0]> = {}) {
	const resources: FlowResources = { connections: [], secrets: [], destination: { name: destination.name, targets: ["Primary"] } };
	const run = runOf(panelFlow, received, resources, steps);
	const log = {
		opened: [] as string[],
		selected: [] as string[],
		hovered: [] as (string | null)[],
		tests: 0,
		closed: 0,
	};

	return {
		log,
		view: render(
			<>
				<ToastHost />
				<RunPanel flow={panelFlow} run={run} request={received} durationMs={12} stale endpointId='route-1' connections={[]} destination={destination} canSend active={null} testing={false} onHover={(id) => void log.hovered.push(id)} onSelect={(id) => void log.selected.push(id)} onOpen={(id) => void log.opened.push(id)} onTest={() => void log.tests++} onClose={() => void log.closed++} {...extra} />
			</>,
		),
	};
}

test("the test run sends a Send node for real, offers to try again after a failure and opens the node", async () => {
	let answer: { status?: number; json?: unknown } = { status: 503, json: failure("unavailable", "The app is down") };
	const calls = mockApi(() => answer);
	const { log, view } = renderPanel({
		code: {
			outcome: "next",
			data: {},
			logs: [
				{ level: "warn", message: "slow" },
				{ level: "error", message: "bad" },
				{ level: "info", message: "hi" },
			],
		},
	});
	await view;
	assert.match(text(), /Flow changed/);

	await press(button(/^Code/));
	assert.deepEqual(log.selected, ["code"]);
	assert.match(text(), /slowbadhi/, "the code's logs show under its row");

	await press(button(/^Send/));
	await press(button("Send for real"));
	await settle();
	assert.equal(calls.at(-1)?.path, "/targets/target-1/test");
	assert.match(text(), /Couldn't send it/);
	assert.match(text(), /The app is down/);

	answer = { json: { delivered: true, status: 200 } };
	await press(button("Try again"));
	await settle();
	assert.equal(calls.length, 2);
	assert.match(text(), /Sent for real\. Primary answered 200\./);

	await press(button("Open node"));
	assert.deepEqual(log.opened, ["deliver"]);
});

test("the versions list selects the draft or a version, and its menu looks at or restores one", async () => {
	const selected: string[] = [];
	const restored: string[] = [];
	await render(
		<VersionsPanel
			versions={[
				{
					id: "v2",
					number: 2,
					note: "Add Discord",
					by: "Mia",
					at: "2026-12-17T10:00:00.000Z",
					current: true,
				},
				{
					id: "v1",
					number: 1,
					note: null,
					by: null,
					at: "2026-12-16T10:00:00.000Z",
					current: false,
				},
			]}
			selected='v2'
			changes={2}
			published
			canRestore
			restoring={null}
			loading={null}
			onSelect={(id) => void selected.push(id)}
			onRestore={(id) => void restored.push(id)}
			onClose={() => undefined}
		/>,
	);
	assert.match(text(), /2 changes/);
	await press(button(/^Draft/));
	assert.deepEqual(selected, ["draft"]);

	const choose = async (menu: string, label: string) => {
		await press(button(menu));
		const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) => entry.textContent?.includes(label));
		assert.ok(item, "No menu item " + label);
		await press(item);
		await settle();
	};

	await choose("Actions for version 1", "Look at it");
	assert.deepEqual(selected, ["draft", "v1"]);
	await choose("Actions for version 2", "Restore to draft");
	assert.deepEqual(restored, ["v2"]);
});

test("a failed publish names the nodes to fix and opens one, and Escape closes the dialog", async () => {
	const opened: string[] = [];
	let closed = 0;
	const problem: PublishProblem = { message: "Respond can't answer", nodes: [{ id: "answer", title: "Respond" }] };
	const notes: string[] = [];
	await render(
		<PublishDialog
			isOpen
			onClose={() => void closed++}
			version={3}
			tasks={[]}
			changes={[]}
			first={false}
			untested
			problem={problem}
			onOpen={(id) => void opened.push(id)}
			onPublish={async (note) => {
				notes.push(note);

				return false;
			}}
		/>,
	);
	assert.match(text(), /Not tested since your last change\./);
	const form = document.querySelector<HTMLFormElement>("form");
	assert.ok(form);
	await act(async () => void form.requestSubmit());
	await settle();
	assert.deepEqual(notes, [""]);
	assert.match(text(), /Respond can't answer/);
	await press(button(/Open Respond/));
	assert.deepEqual(opened, ["answer"]);
	assert.equal(closed, 1);

	const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
	assert.ok(dialog);
	await act(async () => void dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
	await settle();
	assert.equal(closed, 2);
});
