import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, act } from "../helpers/component.ts";
import { ToastHost } from "@lib/feedback";
import { deliveryLimit, RenameRouteDialog, RouteDeliveryOptionsDialog } from "../../apps/web/src/app/(dashboard)/projects/[projectId]/routes/[endpointId]/_sections/route-delivery-options";
import { RoutingDialog, RoutingOverview, ruleCanMatchRoute } from "../../apps/web/src/app/(dashboard)/projects/[projectId]/targets/destination-dialogs";
import type { Destination } from "@components/destinations-shared";
import type { Route } from "../../apps/web/src/app/(dashboard)/projects/[projectId]/routes/[endpointId]/_sections/route-types";

const original = globalThis.fetch;

afterEach(async () => {
	globalThis.fetch = original;
	await cleanup();
});

type Call = {
	method: string;
	path: string;
	body: unknown;
	ifMatch: string | null;
};

/** Answers API calls in order from the handler and records each call. */
function mockApi(handler: (call: Call) => { status?: number; json?: unknown }) {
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
		const answer = handler(call);

		return new Response(JSON.stringify(answer.json ?? {}), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;

	return calls;
}

const failure = (code: string, message: string) => ({ error: { code, message, correlationId: "fixture" } });

const route: Route = {
	id: "route-1",
	projectId: "project-1",
	name: "Orders",
	version: 3,
	paused: false,
	activePublicationId: null,
	permissions: [],
	forwardGroupId: null,
	forwardGroupName: null,
	deliveryTtlSeconds: null,
};

/** happy-dom does not turn a dispatched input event into a React change, so call the field's change handler. */
async function type(input: HTMLInputElement, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
		const props = (input as unknown as Record<string, { onChange: (event: unknown) => void }>)[Object.keys(input).find((key) => key.startsWith("__reactProps"))!];
		props.onChange({ target: input, currentTarget: input });
	});
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

function button(name: string) {
	const found = [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === name);
	assert.ok(found, "No button " + name);

	return found;
}

function input(label: string) {
	const element = [...document.querySelectorAll("label")].find((item) => item.textContent === label);
	const field = element?.htmlFor ? document.getElementById(element.htmlFor) : null;
	assert.ok(field instanceof HTMLInputElement, "No field " + label);

	return field;
}

test("the delivery limit names whichever of the time to live and the destination's limit ends delivery first", () => {
	const destination = { name: "Production", maxWaitSeconds: 3600 };
	assert.equal(deliveryLimit(60, null), null);
	assert.equal(deliveryLimit(null, destination), "Production gives up after 1 hour");
	assert.equal(deliveryLimit(60, destination), "Shorter than Production's 1 hour, so this one applies");
	assert.equal(deliveryLimit(7200, destination), "Production gives up after 1 hour, before this ends");
	assert.equal(deliveryLimit(3600, destination), null);
});

test("renaming a route asks for a name, explains a conflicting edit and saves the trimmed name", async () => {
	let closed = 0;
	const saved: { name: string; version: number }[] = [];
	let conflict = true;
	const calls = mockApi(() => (conflict ? { status: 412, json: failure("version_conflict", "Version conflict") } : { json: { name: "Payments", version: 4 } }));
	await render(
		<>
			<ToastHost />
			<RenameRouteDialog route={route} onClose={() => closed++} onSaved={(next) => saved.push(next)} />
		</>,
	);
	const name = input("Name");
	const form = document.querySelector<HTMLFormElement>("form#rename-route");
	assert.ok(form);
	await type(name, "   ");
	await act(async () => void form.requestSubmit());
	assert.match(document.body.textContent ?? "", /Enter a name\./);
	assert.equal(calls.length, 0);

	await type(name, " Payments ");
	await act(async () => void form.requestSubmit());
	await settle();
	assert.match(document.body.textContent ?? "", /Couldn't rename the route/);
	assert.match(document.body.textContent ?? "", /Someone changed this route meanwhile/);
	assert.equal(saved.length, 0);

	conflict = false;
	await act(async () => void form.requestSubmit());
	await settle();
	assert.deepEqual(saved, [{ name: "Payments", version: 4 }]);
	assert.deepEqual(calls.at(-1), {
		method: "PATCH",
		path: "/endpoints/route-1",
		body: { name: "Payments" },
		ifMatch: '"3"',
	});
	await act(async () => button("Cancel").click());
	assert.equal(closed, 1);
});

test("a route without a destination creates one inline, keeps a taken name on its field and then saves", async () => {
	const saved: unknown[] = [];
	let nameTaken = true;
	const calls = mockApi((call) => {
		if (call.method === "GET") return { json: [] };
		if (call.path === "/projects/project-1/target-groups")
			return nameTaken
				? { status: 409, json: failure("name_conflict", "Name taken") }
				: {
						json: {
							id: "group-9",
							name: "Orders app",
							mode: "single",
							maxWaitSeconds: 3600,
							version: 1,
							targets: [],
						},
					};

		return { json: { deliveryTtlSeconds: null, groupId: "group-9", version: 4 } };
	});
	await render(
		<>
			<ToastHost />
			<RouteDeliveryOptionsDialog route={route} onClose={() => undefined} onSaved={(next) => saved.push(next)} />
		</>,
	);
	await settle();
	// The project has no destination yet, so the dialog opens on a new HTTP endpoint.
	const url = input("Your app's webhook URL");
	const form = document.querySelector<HTMLFormElement>("form#route-delivery-form");
	assert.ok(form);
	await act(async () => void form.requestSubmit());
	assert.match(document.body.textContent ?? "", /Enter a URL that starts with http:\/\/ or https:\/\//);

	await type(url, "https://orders.example/webhooks");
	await type(input("Name (optional)"), "Orders app");
	await act(async () => void form.requestSubmit());
	await settle();
	assert.match(document.body.textContent ?? "", /A destination with this name already exists\./);
	assert.equal(saved.length, 0);

	nameTaken = false;
	await act(async () => void form.requestSubmit());
	await settle();
	assert.deepEqual(saved, [
		{
			deliveryTtlSeconds: null,
			groupId: "group-9",
			version: 4,
			groupName: "Orders app",
		},
	]);
	assert.deepEqual(calls.at(-1), {
		method: "PATCH",
		path: "/endpoints/route-1",
		body: { deliveryTtlSeconds: null, groupId: "group-9" },
		ifMatch: '"3"',
	});
});

test("the delivery settings still open when the destinations can't be loaded, and ask for a destination", async () => {
	const calls = mockApi(() => ({ status: 503, json: failure("unavailable", "Synthetic outage") }));
	await render(<RouteDeliveryOptionsDialog route={route} onClose={() => undefined} onSaved={() => undefined} />);
	await settle();
	const form = document.querySelector<HTMLFormElement>("form#route-delivery-form");
	assert.ok(form);
	await act(async () => void form.requestSubmit());
	assert.match(document.body.textContent ?? "", /Choose the destination this route delivers to\./);
	assert.equal(calls.length, 1);
});

const routeRule = (operator: "equals" | "not_equals" | "contains" | "exists", value?: string) => ({ when: { source: "route" as const, operator, value }, then: { type: "first_healthy" as const } });

test("a routing rule on the route can match only the routes its condition allows", () => {
	assert.equal(ruleCanMatchRoute({ when: { source: "header", field: "x-preview", operator: "exists" }, then: { type: "all" } }, "orders"), true);
	assert.equal(ruleCanMatchRoute(routeRule("equals", "orders"), "orders"), true);
	assert.equal(ruleCanMatchRoute(routeRule("equals", "orders"), "payments"), false);
	assert.equal(ruleCanMatchRoute(routeRule("not_equals", "orders"), "orders"), false);
	assert.equal(ruleCanMatchRoute(routeRule("contains", "pay"), "payments"), true);
	assert.equal(ruleCanMatchRoute(routeRule("contains", "pay"), "orders"), false);
	assert.equal(ruleCanMatchRoute(routeRule("exists"), "orders"), true);
});

const destination: Destination = {
	id: "group-1",
	name: "Production",
	mode: "single",
	maxWaitSeconds: 3600,
	version: 2,
	defaultAction: null,
	routingRules: [
		{ name: "Orders only", ...routeRule("equals", "orders") },
		{ name: "Payments only", ...routeRule("equals", "payments") },
	],
	targets: [
		{
			id: "target-1",
			groupId: "group-1",
			name: "Primary app",
			kind: "http",
			position: 1,
			enabled: true,
			deliveryUrl: "https://app.example/webhooks",
			healthUrl: null,
			hasDeliveryHeaders: false,
			hasHealthHeaders: false,
			healthIntervalSeconds: 60,
			healthTimeoutMs: 5000,
			deliveryTimeoutMs: 10000,
			health: {
				healthy: true,
				lastCheckedAt: "2026-01-01T00:00:00Z",
				lastStatus: 200,
				lastError: null,
			},
		},
	],
};

test("on a route the routing overview shows only its rules and names the routes whose scripts pick the target", async () => {
	const edits: boolean[] = [];
	const { container } = await render(<RoutingOverview destination={destination} canEdit routeSlug='orders' scriptRoutes={[{ name: "Orders", href: "?section=flow" }]} onEdit={(addRule) => edits.push(addRule)} />);
	const text = container.textContent ?? "";
	assert.match(text, /Orders only/);
	assert.doesNotMatch(text, /Payments only/);
	assert.match(text, /1 rule applies only to other routes\./);
	assert.equal(container.querySelector("a[href='?section=flow']")?.textContent, "Orders");
	await act(async () => button("Edit rules").click());
	assert.deepEqual(edits, [false]);
});

test("removing a routing rule saves the rest and a failed save says so", async () => {
	let saves = 0;
	const calls = mockApi(() => (++saves === 1 ? { status: 503, json: failure("unavailable", "Synthetic outage") } : { json: {} }));
	let saved = 0;
	await render(
		<>
			<ToastHost />
			<RoutingDialog destination={destination} routes={[{ id: "route-1", name: "Orders", slug: "orders" }]} onClose={() => undefined} onSaved={() => saved++} />
		</>,
	);
	const remove = [...document.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === "Remove rule 1");
	assert.ok(remove);
	await act(async () => remove.click());
	assert.equal(document.querySelectorAll("fieldset legend").length, 2);
	const form = document.querySelector<HTMLFormElement>("form#routing-form");
	assert.ok(form);
	await act(async () => void form.requestSubmit());
	await settle();
	assert.match(document.body.textContent ?? "", /Couldn't save the routing rules/);
	assert.equal(saved, 0);
	await act(async () => void form.requestSubmit());
	await settle();
	assert.equal(saved, 1);
	assert.deepEqual(calls.at(-1)?.body, { routingRules: [{ name: "Payments only", when: { source: "route", operator: "equals", value: "payments" }, then: { type: "first_healthy" } }], defaultAction: null });
});
