import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { Suspense } from "react";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { FlowDefinition } from "@contracts/flow";
import type { FlowTestResult } from "@contracts/flow-test";
import { ToastHost } from "@lib/feedback";
import { DashboardContext, type DashboardState } from "@components/shell/dashboard-context";
import RoutePage from "../../apps/web/src/app/(dashboard)/projects/[projectId]/routes/[endpointId]/page";
import type { Draft, FlowState, Publication, PublishedSource, Route } from "../../apps/web/src/app/(dashboard)/projects/[projectId]/routes/[endpointId]/_sections/route-types";
import { act, cleanup, render } from "../helpers/component.ts";

const original = globalThis.fetch;

afterEach(async () => {
	globalThis.fetch = original;
	await dismissToasts();
	await cleanup();
});

/** Toasts live in a queue shared by every render, so each test closes what it left. */
async function dismissToasts() {
	for (let round = 0; round < 30; round++) {
		const close = document.querySelector<HTMLElement>('[data-slot="toast"] [data-slot="toast-close"]');
		if (!close) return;
		await act(async () => close.click());
		await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
	}
}

type Call = {
	method: string;
	path: string;
	body: unknown;
	ifMatch: string | null;
};

type Answer = { status?: number; json?: unknown };

const failure = (code: string, message: string) => ({ error: { code, message, correlationId: "fixture" } });

const eventId = "6f1d4c1e-1b7a-4b44-9b0c-0d4a3c5b7e01";

const otherEventId = "6f1d4c1e-1b7a-4b44-9b0c-0d4a3c5b7e02";

const publicationId = "8a2f0d43-41a1-4f8e-8c6b-1c2d3e4f5a01";

/** Webhook, then "Is it paid?": yes sets fields and delivers, no drops the request. */
function startFlow(): FlowDefinition {
	return {
		version: 1,
		nodes: [
			{
				id: "webhook",
				type: "webhook",
				methods: ["POST"],
				respond: "immediately",
				response: { status: 202, body: "", contentType: "text/plain" },
			},
			{
				id: "condition",
				type: "condition",
				label: "Is it paid?",
				value: "{{body.status}}",
				operator: "equals",
				compare: "paid",
			},
			{
				id: "set",
				type: "set",
				label: "Add order",
				fields: [{ name: "order", value: "{{body.id}}" }],
			},
			{ id: "send", type: "send", body: "event" },
			{ id: "drop", type: "drop", reason: "Not paid" },
		],
		edges: [
			{ from: "webhook", port: "next", to: "condition" },
			{ from: "condition", port: "yes", to: "set" },
			{ from: "set", port: "next", to: "send" },
			{ from: "condition", port: "no", to: "drop" },
		],
	} as FlowDefinition;
}

const draft = (version: number): Draft => ({
	body: "",
	version,
	shared_bindings: {},
	secret_bindings: {},
});

const allPermissions = ["code.read", "code.edit", "code.test", "code.publish", "payload.read", "events.replay", "secrets.use", "secrets.manage", "destinations.configure"];

type Server = {
	route: Route;
	flow: FlowState;
	history: Publication[];
	events: {
		id: string;
		receivedAt: string;
		method: string | null;
		bodyBytes: number;
		responseStatus: number | null;
	}[];
	/** Answers that replace the default for a call, checked first; return undefined to fall through. */
	override?: (call: Call) => Answer | undefined;
};

function server(overrides: Partial<Server> = {}): Server {
	return {
		route: {
			id: "route-1",
			projectId: "project-1",
			name: "Orders",
			version: 3,
			paused: false,
			activePublicationId: null,
			permissions: allPermissions as Route["permissions"],
			ingressUrl: "https://in.example.test/orders",
			forwardGroupId: "group-1",
			forwardGroupName: "Orders app",
		},
		flow: {
			definition: startFlow(),
			version: 5,
			converted: false,
			problems: [],
			compiled: null,
			drafts: { ingress: { version: 1, sharedBindings: {}, secretBindings: {} }, processing: { version: 1, sharedBindings: {}, secretBindings: {} } },
		} as FlowState,
		history: [],
		events: [
			{
				id: eventId,
				receivedAt: "2026-12-17T10:00:00.000Z",
				method: "POST",
				bodyBytes: 20,
				responseStatus: 202,
			},
		],
		...overrides,
	};
}

const encoded = (text: string) => btoa(text);

/** A fake API for the route page: the route, its flow, drafts, events and resources, with a hook for failures. */
function mockApi(state: Server) {
	const calls: Call[] = [];
	globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
		const headers = new Headers(init.headers);
		const call = {
			method: init.method ?? "GET",
			path: String(input).replace(/^.*\/api\/v1/, ""),
			body: init.body ? JSON.parse(String(init.body)) : undefined,
			ifMatch: headers.get("if-match"),
		};
		calls.push(call);
		const answer = state.override?.(call) ?? defaultAnswer(state, call);

		return new Response(JSON.stringify(answer.json ?? {}), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;

	return calls;
}

function defaultAnswer(state: Server, call: Call): Answer {
	const { method, path } = call;
	if (method === "GET" && path === "/endpoints/route-1") return { json: state.route };
	if (method === "GET" && path === "/projects/project-1") return { json: { id: "project-1", name: "Shop" } };
	if (method === "GET" && path.startsWith("/endpoints/route-1/drafts/")) return { json: draft(1) };
	if (method === "PATCH" && path.startsWith("/endpoints/route-1/drafts/")) {
		const sent = call.body as { body: string; sharedBindings: Record<string, string>; secretBindings: Record<string, string> };

		return {
			json: {
				body: sent.body,
				version: Number(call.ifMatch?.replaceAll('"', "") ?? 1) + 1,
				shared_bindings: sent.sharedBindings,
				secret_bindings: sent.secretBindings,
			},
		};
	}

	if (method === "GET" && path === "/endpoints/route-1/flow") return { json: state.flow };
	if (method === "PUT" && path === "/endpoints/route-1/flow") {
		const definition = (call.body as { definition: FlowDefinition }).definition;
		state.flow = { ...state.flow, definition, version: state.flow.version + 1 };

		return { json: { ...state.flow, definition: undefined } };
	}

	if (method === "GET" && path === "/endpoints/route-1/publications") return { json: state.history };
	if (method === "GET" && path.startsWith("/endpoints/route-1/publications?id=")) return { json: publishedSource(path.split("=")[1]) };
	if (method === "GET" && path === "/projects/project-1/alert-channels") return { json: [{ id: "c-1", name: "#alerts", preset: "discord" }] };
	if (method === "GET" && path.startsWith("/secrets?"))
		return {
			json: [
				{
					id: "secret-1",
					name: "SIGNING",
					version: 1,
					scope_type: "project",
					scope_id: "project-1",
					revoked_at: null,
					created_at: "2026-12-01T08:00:00.000Z",
					can_manage: true,
				},
			],
		};
	if (method === "GET" && path === "/projects/project-1/target-groups")
		return {
			json: [
				{
					id: "group-1",
					name: "Orders app",
					mode: "single",
					maxWaitSeconds: 3600,
					version: 1,
					targets: [{ id: "t-1", name: "primary" }],
				},
			],
		};
	if (method === "GET" && path.startsWith("/events?endpointId=")) return { json: { items: state.events } };
	if (method === "GET" && /^\/events\/[^/]+\/payload$/.test(path)) return { json: { originalBody: encoded('{"status":"paid","id":"o-1"}'), headers: { "content-type": "application/json" }, contentType: "application/json" } };
	if (method === "POST" && path === "/endpoints/route-1/flow/test") return { json: testResult };

	return { status: 404, json: failure("not_found", "Not found: " + method + " " + path) };
}

function publishedSource(id: string): PublishedSource {
	return {
		id,
		ingress_body: "",
		processing_body: "",
		shared_versions: {},
		flow_definition: startFlow(),
	} as PublishedSource;
}

const testResult: FlowTestResult = {
	steps: [
		{ nodeId: "webhook", outcome: "next" },
		{ nodeId: "condition", outcome: "yes" },
		{ nodeId: "set", outcome: "next", data: { order: "o-1" } },
		{ nodeId: "send", outcome: "send" },
	],
	answer: { status: 202, contentType: "text/plain", body: "" },
	delivery: {
		body: '{"status":"paid","id":"o-1"}',
		contentType: "application/json",
		connection: null,
		targets: null,
	},
	durationMs: 12,
};

const routerCalls: { push: string[]; replace: string[] } = { push: [], replace: [] };

const router = {
	push: (href: string) => routerCalls.push.push(href),
	replace: (href: string) => routerCalls.replace.push(href),
	back: () => undefined,
	forward: () => undefined,
	refresh: () => undefined,
	prefetch: () => undefined,
} as unknown as AppRouterInstance;

const dashboard = {
	me: { scripts: "disabled" },
	organizations: [],
	workspaces: [],
	projects: [],
	reload: async () => undefined,
	fail: () => undefined,
} as unknown as DashboardState;

/** A params promise React can read at once, as the app router hands it over. */
function params() {
	const value = { projectId: "project-1", endpointId: "route-1" };

	return Object.assign(Promise.resolve(value), { status: "fulfilled", value });
}

const settle = (ms = 30) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));

async function openPage(query: string) {
	routerCalls.push.length = 0;
	routerCalls.replace.length = 0;
	const view = await render(
		<AppRouterContext.Provider value={router}>
			<SearchParamsContext.Provider value={new URLSearchParams(query)}>
				<DashboardContext.Provider value={dashboard}>
					<ToastHost />
					<Suspense fallback={null}>
						<RoutePage params={params()} />
					</Suspense>
				</DashboardContext.Provider>
			</SearchParamsContext.Provider>
		</AppRouterContext.Provider>,
	);
	await settle();
	await settle();

	return view;
}

const text = () => document.body.textContent ?? "";

function button(name: string | RegExp) {
	const found = [...document.querySelectorAll("button")].find((item) => {
		const label = item.getAttribute("aria-label") ?? item.textContent?.trim() ?? "";

		return typeof name === "string" ? label === name || item.textContent?.trim() === name : name.test(label);
	});
	assert.ok(found, "No button " + name);

	return found;
}

const press = (name: string | RegExp) => act(async () => button(name).click());

/** Presses a button inside the newest toast (they stack newest first), such as Undo or Try again. */
async function toastAction(name: string) {
	const found = [...document.querySelectorAll<HTMLElement>('[data-slot="toast"] button')].find((item) => item.textContent?.trim() === name);
	assert.ok(found, "No toast button " + name);
	await act(async () => found.click());
	await settle(10);
}

const hasButton = (name: string) => [...document.querySelectorAll("button")].some((item) => item.textContent?.trim() === name || item.getAttribute("aria-label") === name);

async function choose(menu: string | RegExp, item: string) {
	await press(menu);
	await settle(10);
	// A menu closed a moment ago can still be in the page while it animates out, so only the newest one counts.
	const newest = [...document.querySelectorAll("[role=menu], [role=listbox]")].at(-1);
	const found = [...(newest?.querySelectorAll<HTMLElement>("[role=menuitem], [role=menuitemradio], [role=option]") ?? [])].find((entry) => entry.textContent?.includes(item));
	assert.ok(found, "No menu item " + item);
	await act(async () => found.click());
	await settle(10);
}

const canvas = () => document.querySelector<HTMLElement>("[role=application][aria-label=Flow]")!;

const zoom = () => Number(canvas().style.getPropertyValue("--z"));

const node = (id: string) => document.querySelector<HTMLElement>(`[data-node="${id}"]`)!;

const saves = (calls: Call[]) => calls.filter((call) => call.method === "PUT" && call.path === "/endpoints/route-1/flow");

const nodesOf = (call: Call | undefined) => ((call?.body as { definition: FlowDefinition } | undefined)?.definition.nodes ?? []).map((item) => item.id);

function fire(target: EventTarget, event: Event) {
	return act(async () => void target.dispatchEvent(event));
}

/** happy-dom leaves the deltas, position and modifier keys of a constructed wheel event unset, so they are set here. */
function wheel(values: { deltaX: number; deltaY: number; ctrlKey?: boolean }) {
	const event = new Event("wheel", { bubbles: true, cancelable: true });
	for (const [name, value] of Object.entries({
		clientX: 0,
		clientY: 0,
		ctrlKey: false,
		metaKey: false,
		...values,
	}))
		Object.defineProperty(event, name, { value });

	return event;
}

const key = (target: EventTarget, init: KeyboardEventInit) => fire(target, new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));

test("the flow section loads the route's flow onto the canvas, even when the project name can't load", async () => {
	const state = server({ override: (call) => (call.path === "/projects/project-1" ? { status: 500, json: failure("internal", "Down") } : undefined) });
	const calls = mockApi(state);
	await openPage("section=flow");
	assert.ok(canvas(), "the canvas is shown");
	assert.ok(button(/^Is it paid\?/), "the condition node is on the canvas");
	assert.ok(calls.some((call) => call.path === "/endpoints/route-1/flow"));
	assert.match(text(), /Not published/);
});

test("the canvas zooms with its buttons, keys and the wheel, pans with a drag and moves between nodes with the arrows", async () => {
	mockApi(server());
	await openPage("section=flow");
	const start = zoom();
	assert.ok(start > 0, "the first fit places the flow");

	await press("Zoom in");
	assert.ok(zoom() > start);
	await press("Zoom out");
	await press("Zoom out");
	assert.ok(zoom() < start);
	await press("Fit to view");
	assert.equal(zoom(), start);

	await key(canvas(), { key: "+" });
	assert.ok(zoom() > start, "+ zooms in");
	await key(canvas(), { key: "-" });
	await key(canvas(), { key: "-" });
	assert.ok(zoom() < start, "- zooms out");
	await key(canvas(), { key: "1" });
	assert.equal(zoom(), start, "1 fits again");

	const x = () => canvas().style.getPropertyValue("--x");

	const before = x();
	await fire(canvas(), wheel({ deltaX: 40, deltaY: 10 }));
	assert.notEqual(x(), before, "the wheel pans");
	await fire(canvas(), wheel({ deltaX: 0, deltaY: -100, ctrlKey: true }));
	assert.ok(zoom() > start, "ctrl and the wheel zoom");

	const panned = x();
	await fire(
		canvas(),
		new PointerEvent("pointerdown", {
			bubbles: true,
			button: 0,
			pointerId: 7,
			clientX: 10,
			clientY: 10,
		}),
	);
	await fire(
		canvas(),
		new PointerEvent("pointermove", {
			bubbles: true,
			pointerId: 7,
			clientX: 60,
			clientY: 30,
		}),
	);
	await fire(canvas(), new PointerEvent("pointerup", { bubbles: true, pointerId: 7 }));
	assert.notEqual(x(), panned, "a drag pans the surface");

	node("webhook").focus();
	await key(node("webhook"), { key: "ArrowRight" });
	assert.equal(document.activeElement, node("condition"), "the arrow moves to the next node");

	const wire = document.querySelector("[data-hit]")!;
	await fire(wire, new PointerEvent("pointerover", { bubbles: true }));
	await fire(wire, new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body }));
	const subtitle = node("set").parentElement!.querySelector("[aria-hidden=true][tabindex='-1']")!;
	await fire(subtitle, new PointerEvent("pointerover", { bubbles: true }));
});

test("an edit saves by itself, and undo and redo go back and forth through the history", async () => {
	const state = server();
	const calls = mockApi(state);
	await openPage("section=flow");
	assert.equal(button("Undo").hasAttribute("disabled") || button("Undo").getAttribute("aria-disabled") === "true" || button("Undo").hasAttribute("data-disabled"), true);

	await press("Duplicate Add order");
	await settle(800);
	assert.equal(saves(calls).length, 1);
	assert.equal(saves(calls)[0].ifMatch, '"5"');
	assert.equal(nodesOf(saves(calls)[0]).length, 6, "the copy is saved");
	assert.match(text(), /Saved/);

	await press("Undo");
	await settle(800);
	assert.equal(nodesOf(saves(calls).at(-1)).length, 5, "undo saves the flow before the copy");
	await press("Redo");
	await settle(800);
	assert.equal(nodesOf(saves(calls).at(-1)).length, 6);

	await key(document.body, { key: "z", ctrlKey: true });
	await settle(800);
	assert.equal(nodesOf(saves(calls).at(-1)).length, 5, "ctrl+z undoes too");
	await key(document.body, { key: "z", ctrlKey: true, shiftKey: true });
	await settle(800);
	assert.equal(nodesOf(saves(calls).at(-1)).length, 6, "ctrl+shift+z redoes");
});

test("a save someone else overtook says Not saved, and Try again saves on top of their version", async () => {
	const state = server();
	let conflict = true;
	state.override = (call) => {
		if (call.method === "PUT" && conflict) {
			state.flow = { ...state.flow, version: 9 };

			return { status: 412, json: failure("version_conflict", "Someone changed this flow meanwhile.") };
		}

		return undefined;
	};

	const calls = mockApi(state);
	await openPage("section=flow");
	await press("Duplicate Add order");
	await settle(800);
	assert.match(text(), /Not saved/);
	assert.match(text(), /Couldn't save the flow/);

	conflict = false;
	await press("Try again");
	await settle(100);
	assert.equal(saves(calls).at(-1)?.ifMatch, '"9"', "the retry saves on the version that is stored now");
	assert.match(text(), /Saved/);
	assert.doesNotMatch(text(), /Not saved/);
});

test("a save that failed for another reason retries by itself", async () => {
	const state = server();
	let failing = true;
	state.override = (call) => (call.method === "PUT" && failing ? { status: 500, json: failure("internal", "Down") } : undefined);
	const calls = mockApi(state);
	await openPage("section=flow");
	await press("Duplicate Add order");
	await settle(800);
	assert.match(text(), /Not saved/);
	failing = false;
	await settle(2100);
	assert.equal(saves(calls).length, 2, "it tried again after 2 seconds");
	assert.doesNotMatch(text(), /Not saved/);
});

test("leaving with a change not yet saved saves it first and then goes", async () => {
	const state = server();
	const calls = mockApi(state);
	await openPage("section=flow");
	await press("Duplicate Add order");

	const unload = new Event("beforeunload", { cancelable: true });
	await fire(window, unload);
	assert.equal(unload.defaultPrevented, true, "the browser asks before closing the tab");

	await fire(window, new CustomEvent("payloadbay:before-navigate", { cancelable: true, detail: { href: "/projects/project-1" } }));
	await settle(50);
	assert.equal(saves(calls).length, 1, "the change is saved before leaving");
	assert.deepEqual(routerCalls.push, ["/projects/project-1"]);

	await press("Duplicate Add order");
	const link = document.createElement("a");
	link.href = "/projects/project-1/events";
	document.body.append(link);
	await act(async () => link.click());
	await settle(50);
	link.remove();
	assert.equal(saves(calls).length, 2);
	assert.deepEqual(routerCalls.push, ["/projects/project-1", "/projects/project-1/events"]);
});

test("deleting a node offers Undo, and deleting a branch asks first and names what goes with it", async () => {
	const state = server();
	const calls = mockApi(state);
	await openPage("section=flow");

	await choose("More actions for Add order", "Delete");
	assert.ok(!node("set"), "the node is gone");
	assert.match(text(), /Add order deleted/);
	await toastAction("Undo");
	assert.ok(node("set"), "Undo brings it back");

	node("condition").focus();
	await key(node("condition"), { key: "Delete" });
	assert.match(text(), /Delete Is it paid\?/);
	assert.match(text(), /This also deletes the other path: Drop\./);
	await press("Cancel");
	assert.ok(node("condition"), "Cancel keeps it");

	await choose("More actions for Add order", "Duplicate");
	assert.ok(node("set_2"), "the menu duplicates too");

	await choose("More actions for Is it paid?", "Delete");
	assert.match(text(), /Delete Is it paid\?/, "the menu asks first too");
	await act(async () => [...document.querySelectorAll<HTMLElement>("[role=alertdialog] button, [role=dialog] button")].find((item) => item.textContent?.trim() === "Delete")!.click());
	await settle(800);
	assert.ok(!node("condition"), "the condition is gone");
	assert.ok(!node("drop"), "the other path went with it");
	assert.deepEqual(nodesOf(saves(calls).at(-1)).sort(), ["send", "set", "set_2", "webhook"]);
});

test("testing with the latest request shows the run, and a failed test can be tried again", async () => {
	const state = server();
	let failing = true;
	state.override = (call) => (call.path === "/endpoints/route-1/flow/test" && failing ? { status: 500, json: failure("internal", "Runner down") } : undefined);
	const calls = mockApi(state);
	await openPage("section=flow");

	await press("Test flow");
	await settle();
	assert.match(text(), /Couldn't test the flow/);
	failing = false;
	await press("Try again");
	await settle();
	const tests = calls.filter((call) => call.path === "/endpoints/route-1/flow/test");
	assert.equal(tests.length, 2);
	assert.deepEqual((tests[1].body as { eventId: string }).eventId, eventId);
	assert.ok(document.querySelector("aside[aria-label='Test run']"), "the run opens beside the canvas");
	assert.match(text(), /The sender got 202/);

	await press("Close test run");
	assert.ok(!document.querySelector("aside[aria-label='Test run']"));
	await press("Show the test run");
	assert.ok(document.querySelector("aside[aria-label='Test run']"));

	await press("Test again");
	await settle();
	assert.equal(calls.filter((call) => call.path === "/endpoints/route-1/flow/test").length, 3);

	const row = document.querySelector<HTMLElement>("aside[aria-label='Test run'] [data-row=set] button")!;
	await act(async () => row.click());
	await press("Open node");
	await settle();
	assert.ok(document.querySelector("[role=dialog]"), "the node opens");
	await key(document.body, { key: "Escape" });
	await settle();

	await press("Clear");
	assert.ok(!document.querySelector("aside[aria-label='Test run']"), "Clear drops the result");
});

test("connections that fail to load say so and load again with Try again", async () => {
	const state = server();
	let failing = true;
	state.override = (call) => (call.path === "/projects/project-1/target-groups" && failing ? { status: 500, json: failure("internal", "Database busy") } : undefined);
	const calls = mockApi(state);
	await openPage("section=flow");
	assert.match(text(), /Couldn't load your connections/);
	failing = false;
	await toastAction("Try again");
	await settle();
	assert.equal(calls.filter((call) => call.path === "/projects/project-1/target-groups").length, 2, "Try again loads them again");
});

test("without stored requests the bar listens for the next one, which is then tested", async () => {
	const state = server({ events: [] });
	let eventsDown = true;
	state.override = (call) => (call.path.startsWith("/events?") && eventsDown ? { status: 500, json: failure("internal", "Down") } : undefined);
	const written: string[] = [];
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => void written.push(value) } });
	const calls = mockApi(state);
	await openPage("section=flow");

	await press("Listen for a request");
	await settle();
	assert.match(text(), /Couldn't start listening/);

	eventsDown = false;
	await press("Listen for a request");
	await settle();
	assert.match(text(), /Waiting for a request/);
	await press("Copy address");
	await settle();
	assert.deepEqual(written, ["https://in.example.test/orders"]);
	assert.match(text(), /Address copied/);
	await press("Stop");
	assert.doesNotMatch(text(), /Waiting for a request/);

	await press("Listen for a request");
	await settle();
	state.events = [
		{
			id: eventId,
			receivedAt: "2026-12-17T10:05:00.000Z",
			method: "POST",
			bodyBytes: 20,
			responseStatus: 202,
		},
	];
	await settle(2200);
	await settle(100);
	assert.ok(
		calls.some((call) => call.path === "/endpoints/route-1/flow/test"),
		"the request that arrived is tested",
	);
	assert.ok(document.querySelector("aside[aria-label='Test run']"));
});

test("a request whose body can't load says so, and another request can be picked", async () => {
	const state = server({
		events: [
			{
				id: eventId,
				receivedAt: "2026-12-17T10:00:00.000Z",
				method: "POST",
				bodyBytes: 20,
				responseStatus: 202,
			},
			{
				id: otherEventId,
				receivedAt: "2026-12-17T09:00:00.000Z",
				method: "PUT",
				bodyBytes: 20,
				responseStatus: 500,
			},
		],
	});
	state.override = (call) => (call.path === `/events/${eventId}/payload` ? { status: 500, json: failure("internal", "Storage down") } : undefined);
	const calls = mockApi(state);
	await openPage("section=flow");
	assert.match(text(), /Couldn't load the request/);
	assert.ok(
		calls.some((call) => call.path === `/events/${otherEventId}/payload`),
		"the other request loads in the background",
	);

	await choose(/^Test request:/, "PUT");
	await press("Test flow");
	await settle();
	const tested = calls.filter((call) => call.path === "/endpoints/route-1/flow/test").at(-1);
	assert.equal((tested?.body as { eventId: string }).eventId, otherEventId);
});

test("a test that stopped at a node names it in the bar, and Open opens that node", async () => {
	const state = server();
	state.override = (call) =>
		call.path === "/endpoints/route-1/flow/test"
			? {
					json: {
						...testResult,
						steps: [testResult.steps[0], testResult.steps[1], { nodeId: "set", outcome: "error", message: "order is not defined" }],
						answer: null,
						delivery: null,
					},
				}
			: undefined;
	mockApi(state);
	await openPage("section=flow");
	await press("Test flow");
	await settle();
	assert.match(text(), /Stopped at Add order/);
	await press("Open");
	await settle();
	assert.ok(document.querySelector("[role=dialog]"), "the node that stopped opens");
});

/** The route with version 1 published; that version still asked for "refunded" orders. */
function publishedServer() {
	const state = server();
	state.route = { ...state.route, activePublicationId: publicationId };
	state.history = [
		{
			id: publicationId,
			created_at: "2026-12-16T08:00:00.000Z",
			created_by_name: "Dana",
			note: null,
			version_number: 1,
			active: true,
			archived: false,
		},
	];

	return state;
}

function publishedFlow() {
	const flow = startFlow();

	return { ...flow, nodes: flow.nodes.map((item) => (item.id === "condition" ? { ...item, compare: "refunded" } : item)) } as FlowDefinition;
}

test("an older version opens read only with what changed since, and restores into the draft with Undo", async () => {
	const state = publishedServer();
	let sourceDown = false;
	let resetDown = false;
	state.override = (call) => {
		if (call.path === `/endpoints/route-1/publications?id=${publicationId}`) return sourceDown ? { status: 503, json: failure("unavailable", "Try later") } : { json: { ...publishedSource(publicationId), flow_definition: publishedFlow() } };
		if (call.method === "PUT" && resetDown) return { status: 500, json: failure("internal", "Disk full") };

		return undefined;
	};

	const calls = mockApi(state);
	await openPage("section=flow");
	assert.match(text(), /Version 1 published · 1 change/);

	await press("Versions");
	assert.ok(document.querySelector("aside[aria-label=Versions]"));

	sourceDown = true;
	await choose("Actions for version 1", "Restore to draft");
	await settle();
	assert.match(text(), /Couldn't restore the version/);
	await toastAction("Try again");
	await settle();

	await press(/^Version 1/);
	await settle();
	assert.match(text(), /Couldn't load the version/);
	assert.doesNotMatch(text(), /read only/, "the canvas goes back to the draft");
	sourceDown = false;
	await toastAction("Try again");
	await settle();
	assert.match(text(), /Version 1, read only/);
	assert.match(text(), /Changed since/, "the node that differs from the draft is marked");

	await press("Back to draft");
	assert.doesNotMatch(text(), /read only/);
	await press(/^Version 1/);
	await settle();

	resetDown = true;
	await press("Restore to draft");
	await settle();
	assert.match(text(), /Couldn't reset the draft/);
	resetDown = false;
	await toastAction("Try again");
	await settle();
	const reset = saves(calls).at(-1);
	assert.equal(((reset?.body as { definition: FlowDefinition }).definition.nodes[1] as { compare: string }).compare, "refunded", "the version's flow is written to the draft");

	await press(/^Version 1/);
	await settle();
	await press("Restore to draft");
	await settle();
	assert.match(text(), /Version 1 restored to your draft/);
	assert.match(text(), /Version 1 stays published/);
	const before = saves(calls).length;
	await toastAction("Undo");
	await settle();
	assert.equal(saves(calls).length, before + 1, "Undo writes back what the draft held");
});

const eventDetail = {
	id: otherEventId,
	endpointId: "route-1",
	projectId: "project-1",
	endpointName: "Orders",
	publicationId,
	receivedAt: "2026-12-17T08:00:00.000Z",
	ingressOutcome: "accepted",
	method: "POST",
	responseStatus: 202,
	contentType: "application/json",
	bodyBytes: 20,
	executions: [
		{
			id: "x-1",
			state: "failed",
			attempt_number: 1,
			publication_id: publicationId,
			created_at: "2026-12-17T08:00:01.000Z",
			delivery_failure: "configured_script_failed",
		},
	],
	processingAttempts: [],
	attempts: [],
};

test("a failed event opened from Events shows where it stopped, sends it again and leads to the fix", async () => {
	const state = publishedServer();
	state.events = [
		...state.events,
		{
			id: otherEventId,
			receivedAt: eventDetail.receivedAt,
			method: "POST",
			bodyBytes: 20,
			responseStatus: 202,
		},
	];
	let replayDown = true;
	state.override = (call) => {
		if (call.path === `/events/${otherEventId}`) return { json: eventDetail };
		if (call.path === "/endpoints/route-1/flow/test")
			return {
				json: {
					...testResult,
					steps: [testResult.steps[0], testResult.steps[1], { nodeId: "set", outcome: "error", message: "order is not defined" }],
					answer: null,
					delivery: null,
				},
			};
		if (call.path === `/events/${otherEventId}/replay`) return replayDown ? { status: 500, json: failure("internal", "Queue full") } : { json: { id: "replay-1" } };

		return undefined;
	};

	const calls = mockApi(state);
	await openPage(`section=flow&event=${otherEventId}`);
	await settle();
	await settle();
	const tested = calls.find((call) => call.path === "/endpoints/route-1/flow/test");
	assert.deepEqual(tested?.body, { publicationId, eventId: otherEventId }, "the event runs again with the version that handled it");
	assert.match(text(), /stopped at Add order/);

	await press("Retry");
	await settle();
	assert.match(text(), /Couldn't send the event again/);
	replayDown = false;
	await toastAction("Try again");
	await settle();
	assert.match(text(), /Event sent again/);
	assert.ok(!hasButton("Retry"), "the event isn't offered a second time");
	await toastAction("See the result");
	assert.deepEqual(routerCalls.push, [`?section=events&event=${otherEventId}`]);

	await press("Fix it");
	await settle();
	assert.deepEqual(routerCalls.replace, ["?section=flow"]);
	assert.ok(document.querySelector("[role=dialog]"), "the node that stopped opens");
});

test("an event older than the latest requests stays the test request after going back to the draft", async () => {
	// The route's latest requests don't include the event, as for one opened from further down in Events.
	const state = publishedServer();
	state.override = (call) => (call.path === `/events/${otherEventId}` ? { json: eventDetail } : undefined);
	const calls = mockApi(state);
	await openPage(`section=flow&event=${otherEventId}`);
	await settle();
	await settle();
	assert.doesNotMatch(text(), /Event from earlier/, "the banner knows when the event arrived");

	await press("Fix it");
	await settle();
	await press("Test flow");
	await settle();
	const tested = calls.filter((call) => call.path === "/endpoints/route-1/flow/test").at(-1);
	assert.equal((tested?.body as { eventId?: string }).eventId, otherEventId, "the draft is tested with the event that was opened");
});

test("a publish the server refuses names the node it failed at, which opens from the dialog", async () => {
	const state = server();
	state.override = (call) =>
		call.method === "POST" && call.path === "/endpoints/route-1/publications"
			? {
					status: 422,
					json: {
						error: {
							code: "compilation_failed",
							message: "The flow doesn't compile.",
							correlationId: "fixture",
							diagnostics: [
								{
									sourceId: "set",
									line: 1,
									column: 1,
									severity: "error",
									code: "x",
									message: "Bad field",
								},
							],
						},
					},
				}
			: undefined;
	const calls = mockApi(state);
	await openPage("section=flow");
	await press(/^Publish$/);
	await settle();
	const submit = [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button[type=submit]")].at(-1)!;
	await act(async () => void submit.form?.requestSubmit());
	await settle();
	assert.ok(calls.some((call) => call.method === "POST" && call.path === "/endpoints/route-1/publications"));
	assert.match(text(), /The flow doesn't compile\./);
	await press("Open Add order");
	await settle();
	assert.match(text(), /Add order/);
});

test("links from other pages open a node or add a signature check after the Webhook", async () => {
	const state = server();
	const calls = mockApi(state);
	await openPage("section=flow&add=verify");
	await settle(800);
	assert.ok(node("verify"), "a Verify node is added");
	assert.ok(document.querySelector("[role=dialog]"), "and opened");
	assert.ok(nodesOf(saves(calls).at(-1)).includes("verify"), "and saved");
	await cleanup();

	mockApi(server());
	await openPage("section=flow&step=set");
	assert.ok(document.querySelector("[role=dialog]"), "?step opens the node");
	await press("Open Is it paid?");
	await settle();
	assert.ok(document.querySelector("[role=dialog]"));
});

test("a node off the request's path still previews the way there, and a route without requests starts from an example", async () => {
	mockApi(server());
	await openPage("section=flow");
	await act(async () => node("drop").click());
	await settle();
	assert.ok(document.querySelector("[role=dialog]"), "the node off the path opens");
	await cleanup();

	mockApi(server({ events: [] }));
	await openPage("section=flow");
	await act(async () => node("condition").click());
	await settle();
	const listen = [...document.querySelectorAll<HTMLElement>("[role=dialog] button")].find((item) => item.textContent?.trim() === "Listen for a request");
	assert.ok(listen, "a node without input offers to listen");
	await act(async () => listen.click());
	await settle();
	await key(document.body, { key: "Escape" });
	await settle();

	await act(async () => node("webhook").click());
	await settle();
	const example = [...document.querySelectorAll<HTMLElement>("[role=dialog] button")].find((item) => /Use an example/.test(item.textContent ?? ""));
	assert.ok(example, "the Webhook offers an example");
	await act(async () => example.click());
	await settle();
	assert.match(text(), /purchase|Example/i);
});

test("adding a secret to the route saves it to the draft, keeps an unsaved change after a conflict and leads to publishing", async () => {
	const state = server();
	let answer: "ok" | "conflict" | "down" = "conflict";
	state.override = (call) => {
		if (call.method !== "PATCH") return undefined;
		if (answer === "conflict") return { status: 412, json: failure("version_conflict", "Someone changed the draft meanwhile.") };
		if (answer === "down") return { status: 500, json: failure("internal", "Database busy") };

		return undefined;
	};

	const calls = mockApi(state);
	await openPage("section=secrets");
	await settle();

	const addSecret = async () => {
		await press("Add SIGNING to this route");
		await settle(10);
		await act(async () => [...document.querySelectorAll<HTMLElement>("[role=dialog] button")].find((item) => item.textContent?.trim() === "Add to route")!.click());
		await settle();
	};

	await addSecret();
	assert.match(text(), /Couldn't save the draft/);
	assert.ok(
		calls.some((call) => call.method === "GET" && call.path === "/endpoints/route-1/drafts/ingress" && calls.indexOf(call) > 5),
		"the conflict loads the stored drafts",
	);
	assert.match(text(), /Unsaved changes/);

	answer = "down";
	await press("Save draft");
	await settle();
	assert.match(text(), /Database busy/);
	answer = "ok";
	await toastAction("Try again");
	await settle();
	const saved = calls.filter((call) => call.method === "PATCH").at(-1);
	assert.deepEqual((saved?.body as { secretBindings: Record<string, string> }).secretBindings, { SIGNING: "secret-1" });
	assert.equal(saved?.ifMatch, '"1"', "the retry saves on the stored version");
	assert.doesNotMatch(text(), /Unsaved changes/);

	await choose("Actions for SIGNING", "Remove from this route");
	await settle();
	assert.match(text(), /Saved to the draft/);
	await toastAction("Review and publish");
	assert.deepEqual(routerCalls.push, ["?section=flow"]);
});
