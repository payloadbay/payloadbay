import { afterEach, test } from "node:test";
import { register } from "node:module";
import assert from "node:assert/strict";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { cleanup, render, act } from "../helpers/component.ts";
import RouteError from "../../apps/web/src/app/error";
import NotFound from "../../apps/web/src/app/not-found";
import Loading from "../../apps/web/src/app/loading";
import { StaleAlert, deliveryHealth } from "@components/overview-widgets";
import { scopeHref } from "@components/scoped-settings";
import { EventDetail } from "@components/events/event-detail";
import { DashboardContext, type DashboardState } from "@components/shell/dashboard-context";

afterEach(cleanup);

test("route error page shows a focused title and retries through reset", async () => {
	let resets = 0;
	const { container } = await render(<RouteError error={new Error("boom")} reset={() => resets++} />);
	const heading = container.querySelector("h3");
	assert.equal(heading?.textContent, "We dropped this page");
	assert.equal(document.activeElement, heading);
	assert.match(container.textContent ?? "", /If it keeps happening/);
	assert.equal([...container.querySelectorAll("a")].find((link) => link.textContent === "Go to Overview")?.getAttribute("href"), "/");
	const button = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === "Try again");
	assert.ok(button);
	await act(async () => button.click());
	assert.equal(resets, 1);
});

test("route error page shows the error reference to quote to an admin", async () => {
	const failure = Object.assign(new Error("boom"), { digest: "4096731551" });
	const { container } = await render(<RouteError error={failure} reset={() => {}} />);
	assert.match(container.textContent ?? "", /Reference/);
	assert.ok(container.querySelector("[aria-label='Reference: 4096731551']"));
});

// The root error page loads the app's stylesheet and font itself; in Node those imports become empty modules.
register("data:text/javascript," + encodeURIComponent('export async function load(url, context, next) { return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context); }'));

test("global error page renders its own document shell with a retry", async () => {
	const { default: GlobalError } = await import("../../apps/web/src/app/global-error");
	let resets = 0;
	const { container } = await render(<GlobalError error={new Error("boom")} reset={() => resets++} />);
	const button = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === "Try again");
	assert.ok(button);
	await act(async () => button.click());
	assert.equal(resets, 1);
});

test("not-found page shows a focused title and a link back", async () => {
	const { container } = await render(<NotFound />);
	const heading = container.querySelector("h3");
	assert.equal(heading?.textContent, "This bay is empty");
	assert.equal(document.activeElement, heading);
	const back = [...container.querySelectorAll("a")].find((link) => link.textContent === "Go to Payload Bay");
	assert.equal(back?.getAttribute("href"), "/");
	assert.match(container.textContent ?? "", /The link may be old or mistyped\./);
});

const dashboardRouter = {
	push: () => undefined,
	replace: (href: string) => assert.fail("unexpected redirect to " + href),
	back: () => undefined,
	forward: () => undefined,
	refresh: () => undefined,
	prefetch: () => undefined,
} as unknown as AppRouterInstance;

/** Renders the not-found page at an address, with every API read answered by `status`. Returns the requested API paths. */
async function notFoundAt(pathname: string, status: number) {
	const original = globalThis.fetch;
	const requested: string[] = [];
	globalThis.fetch = (async (input: string) => {
		requested.push(String(input));

		return new Response(JSON.stringify({ error: { code: "unauthenticated", message: "Sign in" } }), { status, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	try {
		const { container } = await render(
			<AppRouterContext.Provider value={dashboardRouter}>
				<PathnameContext.Provider value={pathname}>
					<NotFound />
				</PathnameContext.Provider>
			</AppRouterContext.Provider>,
		);
		await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

		return { container, requested };
	} finally {
		globalThis.fetch = original;
	}
}

test("the not-found page stays plain when signed out or when the dashboard can't load", async () => {
	for (const status of [401, 500]) {
		const { container, requested } = await notFoundAt("/nowhere", status);
		assert.equal(container.querySelector("h3")?.textContent, "This bay is empty");
		assert.equal(container.querySelector("nav"), null);
		assert.ok(requested.length);
		await cleanup();
	}
});

test("the not-found page loads nothing for API and ingress addresses", async () => {
	for (const pathname of ["/api", "/api/unknown", "/ingress", "/ingress/a/b"]) {
		const { container, requested } = await notFoundAt(pathname, 200);
		assert.equal(container.querySelector("h3")?.textContent, "This bay is empty");
		assert.deepEqual(requested, []);
		await cleanup();
	}
});

test("loading page announces its status", async () => {
	const { container } = await render(<Loading />);
	assert.equal(container.querySelector("[role='status']")?.textContent?.includes("Loading"), true);
});

test("the failed-events alert needs a ratio as well as a count", () => {
	assert.equal(deliveryHealth({ events: 200000, eventsNeedingAttention: 20 }), null);
	assert.equal(deliveryHealth({ events: 1000, eventsNeedingAttention: 20 })?.title, "Many events failed");
	assert.equal(deliveryHealth({ events: 100, eventsNeedingAttention: 6 })?.title, "Some events failed");
	assert.equal(deliveryHealth({ events: 100, eventsNeedingAttention: 60 })?.title, "Most events failed");
	assert.equal(deliveryHealth({ events: 0, eventsNeedingAttention: 0 }), null);
});

test("the stale alert separates a failed refresh from paused live updates", async () => {
	const { container } = await render(
		<>
			<StaleAlert updatedAt={null} liveStatus='connected' onReconnect={() => undefined} />
			<StaleAlert updatedAt={null} liveStatus='reconnecting' onReconnect={() => undefined} />
		</>,
	);
	const text = container.textContent ?? "";
	assert.match(text, /Couldn't refresh/);
	assert.match(text, /Try again/);
	assert.match(text, /Live updates paused/);
	assert.match(text, /Reconnect now/);
});

test("the instance scope links to a page that exists", () => {
	assert.equal(scopeHref("instance", "x"), "/organizations");
});

test("a 403 on an event shows no access, not not-found", async () => {
	const original = globalThis.fetch;
	globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "forbidden", message: "Forbidden" } }), { status: 403, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
	const dashboard = {
		projects: [],
		organizations: [],
		workspaces: [],
		me: {},
		reload: async () => undefined,
		fail: () => undefined,
	} as unknown as DashboardState;
	const router = {
		push: () => undefined,
		replace: () => undefined,
		back: () => undefined,
		forward: () => undefined,
		refresh: () => undefined,
		prefetch: () => undefined,
	} as unknown as AppRouterInstance;
	try {
		const { container } = await render(
			<AppRouterContext.Provider value={router}>
				<DashboardContext.Provider value={dashboard}>
					<EventDetail eventId='e1' stage='ingress' position={null} onStageChange={() => undefined} backHref='/events' revision={0} onGone={() => undefined} onReplayed={() => undefined} />
				</DashboardContext.Provider>
			</AppRouterContext.Provider>,
		);
		await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
		const text = container.textContent ?? "";
		assert.match(text, /No access to this event/);
		assert.doesNotMatch(text, /not found|deleted/i);
		assert.equal(container.querySelector("a")?.getAttribute("href"), "/events");
	} finally {
		globalThis.fetch = original;
	}
});
