import { test, expect, settledClick } from "../helpers/browser-test.ts";
import { browserOrganization, ensureBrowserInstallation, ensureBrowserOwner, commandHeaders, createRoute, signInBrowser } from "../helpers/browser-auth.ts";
import { resetBrowserData } from "../helpers/browser-data.ts";
import { publishOpenedFlow, writeLegacyScripts } from "../helpers/legacy-route.ts";
import { chooseOption } from "../helpers/select-option.ts";
import type { Page } from "@playwright/test";

test.beforeEach(resetBrowserData);

/** Closes open toasts so a later toast action is the only one on screen. */
async function closeToasts(page: Page) {
	const toasts = page.getByRole("region", { name: /notifications?\.$/ }).getByRole("alertdialog");
	// Retry, because a toast from the last action can arrive after the first count.
	await expect(async () => {
		for (let open = await toasts.count(); open > 0; open--) {
			await toasts.first().getByRole("button", { name: "Close", exact: true }).focus();
			await page.keyboard.press("Enter");
		}

		await expect(toasts).toHaveCount(0, { timeout: 1000 });
	}).toPass();
}

async function rowAction(page: Page, menu: string, item: string) {
	await page.getByRole("button", { name: menu, exact: true }).click();
	await page.getByRole("menu", { name: menu, exact: true }).getByRole("menuitem", { name: item }).click();
}

/** A workspace, project, route and published version created through the API. */
async function seedRoute(page: Page, label: string) {
	const headers = commandHeaders();
	const organization = await browserOrganization(page);
	const slug = label.toLowerCase().replaceAll(" ", "-");
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: organization, name: label + " workspace", slug: slug + "-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: label + " project", slug: slug + "-project" } })).json();
	const route = await createRoute(page, project.id, { name: label + " route", slug: slug + "-route" }, headers);
	const published = await publishOpenedFlow(page, headers, route.id, route.config_version);
	expect(published.status()).toBe(200);
	const publication = await published.json();

	return {
		organization,
		workspace,
		project,
		route,
		publication,
	};
}

/** The action button of the toast with this title, so an older toast's button is never pressed by mistake. */
const toastAction = (page: Page, title: string, action = "Try again") => page.getByRole("alertdialog", { name: title }).getByRole("button", { name: action, exact: true });

const outage = { error: { code: "unavailable", message: "Synthetic outage", correlationId: "fixture" } };

/** Fails the first request that matches, then lets later ones through. */
async function failOnce(page: Page, pattern: string | RegExp, method = "GET", status = 503) {
	let failing = true;
	await page.route(pattern, async (route) => {
		if (failing && route.request().method() === method) {
			failing = false;
			await route.fulfill({ status, json: outage });
		} else await route.continue();
	});
}

test("security page retries a failed save and undoes a saved change", async ({ page }) => {
	await ensureBrowserOwner(page);
	const organization = await browserOrganization(page);
	const address = "**/api/v1/organizations/" + organization + "/security";
	await failOnce(page, address, "GET");
	await page.goto("/organizations/" + organization + "/security");
	await page.getByRole("button", { name: "Retry security settings", exact: true }).click();
	await expect(page.getByRole("switch", { name: /Require a passkey/ })).toBeVisible();
	// Enabling the policy needs a passkey on the account, so the saves are answered by the fixture.
	let saves = 0;
	await page.route(address, async (route) => {
		if (route.request().method() !== "PUT") return route.continue();
		const body = route.request().postDataJSON() as { requirePasskey: boolean };
		saves++;
		if (saves === 1) return route.fulfill({ status: 503, json: outage });

		return route.fulfill({ json: { version: 10 + saves, requirePasskey: body.requirePasskey } });
	});
	await page.getByText("Require a passkey", { exact: true }).click();
	// The owner has no passkey yet, so turning the policy on asks first.
	await page.getByRole("alertdialog", { name: "Lock out 1 member?" }).getByRole("button", { name: "Require a passkey", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText("Passkeys are now required", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	// A toast goes away once its button is used.
	await expect(page.getByText("Passkeys are now required", { exact: true })).toHaveCount(0);
	await expect.poll(() => saves).toBe(3);
	await expect(page.getByRole("switch", { name: /Require a passkey/ })).not.toBeChecked();
});

test("sign-in recovers from code, verification and passkey failures", async ({ page }) => {
	await ensureBrowserInstallation(page);
	await page.clock.install();
	await page.clock.resume();
	let sends = 0;
	let checks = 0;
	await page.route("**/api/auth/email-otp/send-verification-otp", (route) => (++sends === 1 ? route.fulfill({ status: 500, json: {} }) : route.fulfill({ json: { success: true } })));
	await page.route("**/api/auth/sign-in/email-otp", (route) => {
		checks++;
		if (checks === 1) return route.fulfill({ status: 400, json: { code: "INVALID_OTP" } });
		if (checks === 2) return route.fulfill({ status: 500, json: {} });

		return route.fulfill({ status: 400, json: { code: "OTP_EXPIRED" } });
	});
	await page.route("**/api/auth/passkey/generate-authenticate-options*", (route) => route.fulfill({ status: 500, json: {} }));
	await page.goto("/login");
	await page.getByRole("button", { name: "Sign in with a passkey", exact: true }).click();
	await expect(page.getByText(/Passkey didn.t finish/)).toBeVisible();
	await page.getByLabel("Email address", { exact: true }).fill("someone@example.test");
	await page.getByRole("button", { name: "Send sign-in code", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByRole("heading", { name: "Check your email", exact: true })).toBeVisible();
	await closeToasts(page);
	const code = page.getByRole("textbox", { name: "Sign-in code", exact: true });
	await code.fill("123456");
	await expect(page.getByText(/That code doesn.t match/)).toBeVisible();
	await code.fill("");
	await code.fill("654321");
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText("This code has expired. Codes last 5 minutes.", { exact: true })).toBeVisible();
	await closeToasts(page);
	await page.clock.fastForward(31_000);
	await page.getByRole("button", { name: "Send a new code", exact: true }).click();
	await expect(page.getByText("New code sent. Earlier codes no longer work.", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Change email", exact: true }).click();
	await expect(page.getByLabel("Email address", { exact: true })).toBeVisible();
});

test("notification modules pause from the list, retry and undo", async ({ page }) => {
	await ensureBrowserOwner(page);
	const id = "00000000-0000-4000-8000-0000000000a1";
	let state = {
		id,
		name: "Fixture module",
		kind: "email",
		builtin: false,
		enabled: true,
		version: 1,
		activeRevisionId: null,
		activeVersion: 1,
		originKey: null,
	};
	let patches = 0;
	await page.route("**/api/v1/notification-channels", (route) => route.fulfill({ json: [state] }));
	await page.route("**/api/v1/notification-channels/" + id, async (route) => {
		if (route.request().method() !== "PATCH") return route.fulfill({ json: state });
		if (++patches === 1) return route.fulfill({ status: 503, json: outage });
		state = { ...state, enabled: route.request().postDataJSON().enabled, version: state.version + 1 };

		return route.fulfill({ json: {} });
	});
	await page.goto("/admin/notification-channels");
	await rowAction(page, "Actions for Fixture module", "Pause");
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText("Fixture module paused", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect.poll(() => state.enabled).toBe(true);
	await page.getByRole("button", { name: "New channel", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "New channel", exact: true })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("project lists filter by search and workspace and create from the dialog", async ({ page }) => {
	await ensureBrowserOwner(page);
	const first = await seedRoute(page, "Alpha");
	const second = await seedRoute(page, "Beta");
	await page.goto("/projects");
	await expect(page.getByRole("heading", { name: "Alpha workspace", exact: true })).toBeVisible();
	await page.getByRole("searchbox", { name: "Search projects" }).fill("zzzz");
	await expect(page.getByRole("heading", { name: "No projects match", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Clear all filters", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Beta workspace", exact: true })).toBeVisible();
	await chooseOption(page.getByRole("button", { name: /Workspace/ }).first(), first.workspace.id);
	await page.getByRole("button", { name: "Remove filter Workspace: Alpha workspace", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Beta workspace", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "New project", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "New project", exact: true });
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await dialog.getByLabel("Name", { exact: true }).fill("Gamma project");
	await dialog.getByRole("button", { name: "Create project", exact: true }).click();
	await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}/);
	expect(second.project.id).toBeTruthy();
});

type Seed = Awaited<ReturnType<typeof seedRoute>>;

/** Answers the event list from the browser so the list can show states, cursors and failures on demand. */
async function mockEventList(page: Page, seed: Seed, options: { olderFailures?: number } = {}) {
	const event = (index: number, state: string | null, delivery: string | null, method: string) => ({
		id: "00000000-0000-4000-8000-" + String(index).padStart(12, "0"),
		endpointId: seed.route.id,
		projectId: seed.project.id,
		endpointName: seed.route.name,
		publicationId: seed.publication.id,
		receivedAt: new Date(Date.now() - index * 3 * 3600_000).toISOString(),
		bodyBytes: 20,
		state,
		deliveryState: delivery,
		ingressOutcome: "accept",
		method,
		responseStatus: 200,
		deliveryAttempts: delivery ? 1 : 0,
	});

	const newest = [event(1, "succeeded", "delivered", "POST"), event(2, "failed_terminal", "delivery_failed", "GET"), event(3, "retry_wait", null, "POST"), event(4, "queued", null, "GET")];
	const older = [event(5, "succeeded", "delivered", "POST")];
	let olderFailures = options.olderFailures ?? 0;
	await page.route(/\/api\/v1\/events\?/, (route) => {
		if (new URL(route.request().url()).searchParams.get("cursor")) {
			if (olderFailures-- > 0) return route.fulfill({ status: 503, json: outage });

			return route.fulfill({ json: { items: older, nextCursor: null } });
		}

		// The list filters on the server: answer search, method and tab like the API does.
		const query = new URL(route.request().url()).searchParams;
		const tabs: Record<string, string[]> = { attention: ["retry_wait", "waiting", "failed_terminal", "delivery_failed"], progress: ["queued", "running", "pending", "held"] };

		const status = (item: (typeof newest)[number]) => item.deliveryState ?? item.state ?? "accept";

		const q = (query.get("q") ?? "").toLowerCase();
		const items = newest.filter((item) => (!q || item.id.startsWith(q) || item.endpointName.toLowerCase().includes(q)) && (!query.get("method") || item.method === query.get("method")) && (!query.get("tab") || tabs[query.get("tab")!]?.includes(status(item))));
		const counts = {
			all: newest.length,
			attention: newest.filter((item) => tabs.attention.includes(status(item))).length,
			progress: newest.filter((item) => tabs.progress.includes(status(item))).length,
			capped: false,
		};

		return route.fulfill({ json: { items, nextCursor: items.length ? "cursor-1" : null, counts } });
	});
	await page.route(/\/api\/v1\/events\/replay-selection\?/, (route) => route.fulfill({ json: { ids: [...newest, ...older].map((item) => item.id) } }));

	return { newest, older };
}

test("event log removes filter chips one by one and clears them all", async ({ page }) => {
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Chips");
	await mockEventList(page, seed);
	await page.goto(`/events?range=24h&workspace=${seed.workspace.id}&project=${seed.project.id}&route=${seed.route.id}&version=${seed.publication.id}&status=delivery_failed&method=POST`);
	const chips = page.getByRole("button", { name: /^Remove filter/ });
	await expect(chips.first()).toBeVisible();
	for (let open = await chips.count(); open > 0; open--) {
		await chips.last().click();
		await expect(chips).toHaveCount(open - 1);
	}

	await page.goto("/events?range=7d&method=GET");
	await page.getByRole("button", { name: "Clear all", exact: true }).click();
	await expect(chips).toHaveCount(0);
});

test("event log offers ways out of an empty result", async ({ page }) => {
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Empty");
	await mockEventList(page, seed);
	for (const way of [/^Show all statuses/, /^Clear search/, /^Last 30 days/, /^All methods/, /^All statuses/, /^Clear all$/]) {
		await page.goto("/events?tab=progress&q=zzzz&range=24h&method=PUT&status=queued");
		await expect(page.getByRole("heading", { name: "No events match these filters", exact: true })).toBeVisible();
		await page.getByRole("button", { name: way }).last().click();
	}
});

test("event log filters from the inline selects and the filter popover", async ({ page }) => {
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Select");
	await mockEventList(page, seed);
	await page.goto("/events?project=" + seed.project.id);
	await expect(page.getByRole("grid", { name: "Stored events", exact: true })).toBeVisible();
	await chooseOption(page.getByRole("button", { name: /Time range/ }), { label: "Last hour" });
	await chooseOption(page.getByRole("button", { name: /Route$/ }), seed.route.id);
	await page.getByRole("button", { name: "Filters", exact: true }).click();
	const popover = page.getByRole("dialog", { name: "Filters", exact: true });
	await chooseOption(popover.getByRole("button", { name: /Method$/ }), { label: "POST" });
	await chooseOption(popover.getByRole("button", { name: /Version$/ }), seed.publication.id);
	await chooseOption(popover.getByRole("button", { name: /Workspace$/ }), seed.workspace.id);
	await chooseOption(popover.getByRole("button", { name: /Project$/ }), seed.project.id);
	await popover.getByRole("group", { name: "Delivery", exact: true }).getByText("Failed", { exact: true }).click();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("button", { name: /^Remove filter/ }).first()).toBeVisible();
});

test("event log selects, replays in bulk, loads older events and pauses live updates", async ({ page }) => {
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Bulk");
	await mockEventList(page, seed, { olderFailures: 1 });
	await page.goto("/events");
	const grid = page.getByRole("grid", { name: "Stored events", exact: true });
	await expect(grid).toBeVisible();
	await page.getByRole("button", { name: "Pause live updates", exact: true }).click();
	await page.getByRole("button", { name: "Resume live updates", exact: true }).click();
	await page.getByRole("tab", { name: /Needs attention/ }).click();
	await page.getByRole("tab", { name: /In progress/ }).click();
	await page.getByRole("tab", { name: /^All/ }).click();
	await page.getByRole("button", { name: "Select all replayable", exact: true }).click();
	await expect(page.getByRole("toolbar", { name: "Selection", exact: true })).toContainText("selected");
	await page.getByRole("button", { name: "Clear", exact: true }).click();
	// The checkbox input is visually hidden; a pointer click lands on its visible control.
	await grid.getByRole("row").nth(1).getByRole("checkbox").locator('xpath=ancestor::*[@data-slot="checkbox"][1]').click();
	await page.getByRole("button", { name: "Select all matching", exact: true }).click();
	await page.getByRole("button", { name: /^Replay \d+ events?…/ }).click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await page.getByRole("button", { name: "Clear", exact: true }).click();
	await page.getByRole("button", { name: "Load older events", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(grid.getByRole("row")).toHaveCount(6);
});

test("event log narrows to a time range dragged on the histogram", async ({ page }) => {
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Drag");
	await mockEventList(page, seed);
	await page.goto("/events?range=24h");
	const chart = page.getByRole("img", { name: /^Events over time/ });
	await expect(chart).toBeVisible();
	const box = (await chart.boundingBox())!;
	await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 6 });
	await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 6 });
	await page.mouse.up();
	await expect(page).toHaveURL(/range=custom/);
});

/** The preview demo (an owner, a project admin and viewer, a published route with events) signed in as the owner. */
async function seedDemo(page: Page, email = "reviewer@preview.payloadbay.test") {
	const { database } = await import("../../packages/domain/src/db.ts");
	const { readServerConfig } = await import("../../packages/domain/src/config.ts");
	const { createAuth } = await import("../../packages/domain/src/auth-runtime.ts");
	const { seedPreviewDemo } = await import("../../packages/domain/src/preview-demo.ts");
	const config = readServerConfig(process.env);
	const pool = database(config.databaseUrl);
	const identity = createAuth(pool, config);
	try {
		await seedPreviewDemo(pool, config, identity, { IS_PREVIEW: "true", NODE_ENV: "development" });
	} finally {
		await identity.close();
		await pool.end();
	}

	await signInBrowser(page, email);
	const projects = await (await page.request.get("/api/v1/projects")).json();
	const project = projects.find((item: { slug: string }) => item.slug === "webhook-playground");
	const routes = await (await page.request.get("/api/v1/projects/" + project.id + "/endpoints")).json();

	return { project, route: routes[0] as { id: string; name: string } };
}

test("a route recovers from a failed load and pauses delivery with retry and undo", async ({ page }) => {
	const demo = await seedDemo(page);
	const base = "/projects/" + demo.project.id + "/routes/" + demo.route.id;
	await failOnce(page, "**/api/v1/endpoints/" + demo.route.id, "GET");
	await page.goto(base);
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await failOnce(page, "**/api/v1/endpoints/" + demo.route.id + "/pause", "POST");
	await page.getByRole("button", { name: "Pause delivery", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText("Delivery paused", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect(page.getByRole("button", { name: "Pause delivery", exact: true })).toBeVisible();
});

test("a route sets and clears its time to live and retries a failed save", async ({ page }) => {
	const demo = await seedDemo(page);
	const base = "/projects/" + demo.project.id + "/routes/" + demo.route.id;
	await page.goto(base);
	const ttlRow = page.getByRole("button", { name: "Change time to live", exact: true }).locator("..");
	await expect(ttlRow).toContainText("Events never expire");
	await page.getByRole("button", { name: "Change time to live", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Delivery settings", exact: true });
	await dialog.getByText("Expire undelivered events", { exact: true }).click();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(ttlRow).toContainText("Events never expire");
	await page.getByRole("button", { name: "Change time to live", exact: true }).click();
	await dialog.getByText("Expire undelivered events", { exact: true }).click();
	await dialog.getByRole("textbox", { name: "Time to live", exact: true }).fill("2");
	await failOnce(page, "**/api/v1/endpoints/" + demo.route.id, "PATCH");
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	await expect(page.getByText("Couldn't save the delivery settings", { exact: true })).toBeVisible();
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(ttlRow).toContainText(/Events expire after 2 h/);
	expect((await (await page.request.get("/api/v1/endpoints/" + demo.route.id)).json()).deliveryTtlSeconds).toBe(7200);

	await page.reload();
	await page.getByRole("button", { name: "Change time to live", exact: true }).click();
	await dialog.getByText("Expire undelivered events", { exact: true }).click();
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(ttlRow).toContainText("Events never expire");
	expect((await (await page.request.get("/api/v1/endpoints/" + demo.route.id)).json()).deliveryTtlSeconds).toBeNull();
});

test("a route without code access names what is restricted and what still works", async ({ page }) => {
	const demo = await seedDemo(page);
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.route(new RegExp("/api/v1/endpoints/" + demo.route.id + "$"), async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		const body = await response.json();
		await route.fulfill({ response, json: { ...body, permissions: body.permissions.filter((item: string) => !item.startsWith("code.") && !item.startsWith("secrets.")) } });
	});
	for (const section of ["code", "history", "test", "secrets"]) {
		await page.goto("/projects/" + demo.project.id + "/routes/" + demo.route.id + "?section=" + section);
		await expect(page.getByText(/^You can.t (read|see|test) this route/)).toBeVisible();
		await page.getByRole("button", { name: "Copy page link", exact: true }).click();
		await closeToasts(page);
	}

	await page.getByRole("link", { name: /Inspect events/ }).click();
	await expect(page).toHaveURL(/section=events/);
});

/** Opens a select and takes its nth option (0 is the "all" entry). */
async function pickNth(page: Page, control: ReturnType<Page["getByRole"]>, index: number) {
	await control.click();
	await page.getByRole("listbox").last().getByRole("option").nth(index).click();
}

test("audit log filters entries, opens one, loads more and reports a failed refresh", async ({ page }) => {
	await seedDemo(page);
	let cursorFailures = 1;
	let refreshFailures = 0;
	let reads = 0;
	await page.route(/\/api\/v1\/audit\?/, async (route) => {
		if (new URL(route.request().url()).searchParams.get("cursor")) {
			if (cursorFailures-- > 0) return route.fulfill({ status: 503, json: outage });

			return route.fulfill({ json: { items: [], nextCursor: null } });
		}

		if (++reads > 1 && refreshFailures-- > 0) return route.fulfill({ status: 503, json: outage });
		const response = await route.fetch();
		const json = await response.json();

		return route.fulfill({ response, json: { ...json, nextCursor: json.nextCursor ?? "more" } });
	});
	await page.goto("/admin/audit");
	const grid = page.getByRole("grid", { name: "Audit log", exact: true });
	await grid.getByRole("row").nth(1).click();
	await page.getByRole("button", { name: /Show this actor/ }).click();
	await expect(page.getByRole("button", { name: /^Remove filter Actor/ })).toBeVisible();
	await pickNth(page, page.getByRole("button", { name: /Action$/ }), 1);
	await page.getByRole("button", { name: "Clear all", exact: true }).click();
	await page.getByRole("searchbox", { name: "Search actions, people or resources" }).fill("zzzzzz");
	// Filters run on the server, so wait for the unfiltered page before loading older entries after it.
	const unfiltered = page.waitForResponse((response) => {
		const params = new URL(response.url()).searchParams;

		return /\/api\/v1\/audit\?/.test(response.url()) && !params.has("q") && !params.has("cursor");
	});
	await page.getByRole("button", { name: "Clear all filters", exact: true }).click();
	await unfiltered;
	await expect(page.getByRole("button", { name: "Clear all filters", exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Load more", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByRole("button", { name: "Load more", exact: true })).toHaveCount(0);
	await closeToasts(page);
	refreshFailures = 1;
	await page.getByRole("button", { name: "Refresh", exact: true }).click();
	await expect(page.getByText("Audit log could not be loaded", { exact: true }).first()).toBeVisible();
	await page.getByRole("button", { name: "Refresh", exact: true }).click();
	await expect(page.getByText("Audit log could not be loaded", { exact: true })).toHaveCount(0);
	await grid.getByRole("row").nth(1).click();
	await page.keyboard.press("Escape");
});

test("project members change a role with retry and undo, edit permissions and invite", async ({ page }) => {
	const demo = await seedDemo(page);
	await failOnce(page, "**/api/v1/members", "PUT");
	await page.goto("/projects/" + demo.project.id + "/members");
	await page
		.getByRole("combobox", { name: "Role for Project Viewer Reviewer" })
		.or(page.getByRole("button", { name: /Role for Project Viewer Reviewer/ }))
		.first()
		.click();
	await page.getByRole("listbox").last().getByRole("option", { name: "Operator" }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText(/is now an? Operator/)).toBeVisible();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	// Undo saves in the background; the row shows the earlier role once it is back.
	await expect(page.getByRole("button", { name: /Role for Project Viewer Reviewer/ })).toHaveText("Viewer");
	await closeToasts(page);
	await rowAction(page, "Actions for Project Viewer Reviewer", "Edit permissions");
	const permissions = page.getByRole("dialog", { name: /Permissions for/ });
	await permissions.getByRole("button", { name: "Save permissions", exact: true }).click();
	await expect(page.getByText(/Permissions saved for/)).toBeVisible();
	await page.getByRole("button", { name: "Invite member", exact: true }).click();
	const invite = page.getByRole("dialog", { name: /^Invite to/ });
	const field = invite.getByRole("textbox", { name: "Email addresses", exact: true });
	await field.fill("first@example.test, second@example.test, broken,");
	await expect(invite.getByText(/Check this address/)).toBeVisible();
	await field.fill("");
	await field.press("Backspace");
	await field.fill("extra@example.test,");
	await invite.getByRole("button", { name: /^Remove extra@example.test/ }).click();
	await field.fill("third@example.test");
	await field.press("Enter");
	await invite.getByText("Custom", { exact: true }).click();
	await invite.getByRole("checkbox").first().press("Space");
	await invite.getByText("Viewer", { exact: true }).first().click();
	await failOnce(page, "**/api/v1/invitations", "POST");
	await invite.getByRole("button", { name: /^Send/ }).click();
	await expect(page.getByText(/Couldn.t (invite|send)/).first()).toBeVisible();
	await closeToasts(page);
	await invite.getByRole("button", { name: /^Send/ }).click();
	await expect(invite).toHaveCount(0);
	await page.getByRole("tab", { name: /Invited/ }).click();
	await rowAction(page, "Actions for first@example.test", "Revoke invitation");
	await page.getByRole("alertdialog").getByRole("button", { name: "Revoke invitation", exact: true }).click();
	// Toasts are alert dialogs too, so check the confirmation itself and the revoked row.
	await expect(page.getByRole("alertdialog", { name: "Revoke the invitation for first@example.test?" })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Actions for first@example.test", exact: true })).toHaveCount(0);
});

test("workspace invitations can target selected projects", async ({ page }) => {
	const demo = await seedDemo(page);
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json()).find((item: { slug: string }) => item.slug === "preview-demo");
	await page.goto("/workspaces/" + workspace.id + "/members");
	await page.getByRole("button", { name: "Invite member", exact: true }).click();
	const invite = page.getByRole("dialog", { name: /^Invite to/ });
	await invite.getByRole("textbox", { name: "Email addresses", exact: true }).fill("scoped@example.test");
	await invite.getByRole("tab", { name: "Selected projects", exact: true }).click();
	await invite.getByRole("button", { name: /^Send/ }).click();
	await expect(invite.getByText("Choose at least one project.", { exact: true })).toBeVisible();
	await invite.getByRole("checkbox", { name: demo.project.name }).press("Space");
	await invite.getByRole("tab", { name: /^Entire/ }).click();
	await invite.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(invite).toHaveCount(0);
});

async function ruleMenu(page: Page, item: string | RegExp) {
	await page
		.getByRole("button", { name: /^Actions for \d+ operations? fail/ })
		.first()
		.click();
	await page.getByRole("menu").last().getByRole("menuitem", { name: item }).click();
}

test("notification rules recommend, pause, email and edit with retry and undo", async ({ page }) => {
	const demo = await seedDemo(page);
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json()).find((item: { slug: string }) => item.slug === "preview-demo");
	// A project's own rule makes the recommendation unnecessary, so the demo project loses its rule first.
	for (const rule of await (await page.request.get("/api/v1/projects/" + demo.project.id + "/notification-rules")).json()) expect((await page.request.delete("/api/v1/notification-rules/" + rule.id, { headers: commandHeaders() })).status()).toBe(200);
	await page.goto("/workspaces/" + workspace.id + "/notifications");
	await failOnce(page, "**/api/v1/workspaces/" + workspace.id + "/notification-rules", "POST");
	await page.getByRole("button", { name: "Add recommended rule", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText(/^Failure alerts on for/)).toBeVisible();
	// Undo removes the rule again, so the recommendation comes back.
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await closeToasts(page);
	await page.getByRole("button", { name: "Add recommended rule", exact: true }).click();
	await expect(
		page
			.getByRole("table")
			.or(page.getByRole("grid", { name: "Notification rules", exact: true }))
			.first(),
	).toBeVisible();
	await closeToasts(page);
	await failOnce(page, "**/api/v1/notification-rules/*", "PATCH");
	await page
		.getByRole("switch", { name: /^Rule .* on$/ })
		.locator('xpath=ancestor::*[@data-slot="switch"][1]')
		.click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText(/^Rule paused/)).toBeVisible();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await closeToasts(page);
	await ruleMenu(page, /Pause rule|Resume rule/);
	await expect(page.getByText(/^Rule (paused|is active)/)).toBeVisible();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await closeToasts(page);
	await ruleMenu(page, /Stop emailing me|Email me these alerts/);
	await expect(page.getByText(/by email/)).toBeVisible();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await closeToasts(page);
	await ruleMenu(page, "Edit rule");
	const dialog = page.getByRole("dialog", { name: "Edit notification rule", exact: true });
	await dialog.getByRole("textbox", { name: "Failed operations" }).fill("3");
	await pickNth(page, dialog.getByRole("button", { name: /Time window/ }), 1);
	await dialog.getByRole("radio", { name: "Error", exact: true }).click();
	await pickNth(page, dialog.getByRole("button", { name: /Resolve/ }), 1);
	await pickNth(page, dialog.getByRole("button", { name: /Repeat at most every/ }), 1);
	await dialog.getByRole("checkbox", { name: /Email/ }).press("Space");
	await dialog.getByRole("button", { name: /^(Save|Create)/ }).click();
	await expect(dialog).toHaveCount(0);
	await page.goto("/projects/" + demo.project.id + "/notifications");
	await page.getByRole("button", { name: "New rule", exact: true }).click();
	const created = page.getByRole("dialog", { name: "New notification rule", exact: true });
	await pickNth(page, created.getByRole("button", { name: /^.*Route/ }), 1);
	await created.getByRole("button", { name: "Cancel", exact: true }).click();
	await page
		.getByRole("button", { name: /^Actions for \d+ operations? fail/ })
		.first()
		.click();
	await page
		.getByRole("menu")
		.last()
		.getByRole("menuitem", { name: /Stop emailing me|Email me these alerts/ })
		.click();
	await expect(page.getByText(/by email/)).toBeVisible();
});

test("targets reorder with retry, leave rotation with undo and open a connection guide", async ({ page }) => {
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Targets");
	const headers = commandHeaders();
	const group = await (await page.request.post("/api/v1/projects/" + seed.project.id + "/target-groups", { headers, data: { name: "Production", mode: "single" } })).json();
	for (const [position, name] of [
		[1, "Primary app"],
		[2, "Backup app"],
	] as const)
		expect(
			(
				await page.request.post("/api/v1/target-groups/" + group.id + "/targets", {
					headers,
					data: {
						name,
						deliveryUrl: process.env.PAB_TEST_HTTP_URL + "/delivery",
						healthUrl: process.env.PAB_TEST_HTTP_URL + "/health",
						position,
					},
				})
			).status(),
		).toBe(200);
	const crane = await page.request.post("/api/v1/target-groups/" + group.id + "/targets", { headers, data: { kind: "crane", name: "Office laptop", position: 3 } });
	expect(crane.status()).toBe(200);
	await page.goto("/projects/" + seed.project.id + "/targets");

	const act = async (subject: string, item: RegExp) => {
		await page.getByRole("button", { name: "Actions for " + subject, exact: true }).click();
		await page
			.getByRole("menu", { name: "Actions for " + subject, exact: true })
			.getByRole("menuitem", { name: item })
			.click();
	};

	await failOnce(page, "**/api/v1/targets/*", "PATCH");
	await act("Primary app", /^Move down/);
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByRole("alertdialog", { name: "Priority changed" })).toBeVisible();
	await closeToasts(page);
	await act("Primary app", /^Move up/);
	await closeToasts(page);
	await act("Backup app", /^Turn off/);
	await expect(page.getByText("Backup app turned off")).toBeVisible();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect(page.getByText("Backup app turned on")).toBeVisible();
	await closeToasts(page);
	await act("Backup app", /^Turn off/);
	await expect(page.getByText("Backup app turned off")).toBeVisible();
	await closeToasts(page);
	await act("Backup app", /^Turn on/);
	await expect(page.getByText("Backup app turned on")).toBeVisible();
	await closeToasts(page);
	await act("Office laptop", /^Connect to a Crane/);
	await page.getByRole("dialog", { name: "Connect Office laptop" }).getByRole("button", { name: "Cancel", exact: true }).click();
});

test("an event opens from its link and offers copy, download, stages, attempts and replay", async ({ page }) => {
	const demo = await seedDemo(page);
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	const events = await (await page.request.get("/api/v1/events?endpointId=" + demo.route.id)).json();
	const id = events.items[0].id as string;
	// A queued event reloads itself on live updates and when the project list arrives. Hold live updates back
	// and keep the load failing until the page has settled, so only "Try again" can load the event.
	const liveUpdates = /\/api\/v1\/changes/;
	await page.route(liveUpdates, (route) => route.abort());
	let eventLoadFails = true;
	await page.route(new RegExp("/api/v1/events/" + id + "$"), async (route) => {
		if (eventLoadFails && route.request().method() === "GET") await route.fulfill({ status: 503, json: outage });
		else await route.continue();
	});
	await page.goto("/events/" + id);
	await expect(page).toHaveURL(new RegExp("/events\\?event=" + id));
	await expect(page.getByRole("heading", { name: "Event unavailable", exact: true })).toBeVisible();
	await page.waitForLoadState("networkidle");
	eventLoadFails = false;
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	const inspector = page.getByRole("region", { name: "Event", exact: true });
	await expect(inspector).toBeVisible();
	await page.unroute(liveUpdates);
	await inspector.getByRole("tab", { name: /^Ingress/ }).click();
	await inspector.getByRole("button", { name: "Copy as cURL", exact: true }).click();
	await closeToasts(page);
	await inspector.getByRole("button", { name: "Copy link", exact: true }).click();
	await closeToasts(page);
	const download = page.waitForEvent("download");
	await inspector.getByRole("button", { name: "More event actions", exact: true }).click();
	await page.getByRole("menuitem", { name: "Download request body" }).click();
	await download;
	for (const stage of ["Outgoing", "Processing", "Ingress"]) {
		const tab = inspector.getByRole("tab", { name: new RegExp("^" + stage) });
		if (await tab.isEnabled()) await tab.click();
	}

	await inspector.getByRole("tab", { name: "Headers", exact: false }).first().click();
	await inspector.getByRole("tab", { name: /^Body/ }).first().click();
	await inspector.getByRole("radiogroup", { name: "Body format" }).getByText("Raw", { exact: true }).click();
	await inspector.getByRole("button", { name: "Wrap long lines", exact: true }).click();
	const bodyDownload = page.waitForEvent("download");
	await inspector
		.getByRole("button", { name: /^Download/ })
		.first()
		.click();
	await bodyDownload;
	await inspector.getByRole("button", { name: /^Copy/ }).first().click();
	await closeToasts(page);
	await inspector.getByRole("button", { name: "Older event", exact: true }).click();
	await expect(inspector.getByText("2 of 2")).toBeVisible();
	await page.keyboard.press("k");
	await expect(inspector.getByText("1 of 2")).toBeVisible();
	await page.keyboard.press("j");
	await expect(inspector.getByText("2 of 2")).toBeVisible();
	for (const stage of ["Outgoing", "Processing"]) {
		const tab = inspector.getByRole("tab", { name: new RegExp("^" + stage) });
		if (await tab.isEnabled()) await tab.click();
	}

	for (const name of ["Next attempt", "Previous attempt"]) {
		const button = inspector.getByRole("button", { name, exact: true });
		if ((await button.count()) && (await button.isEnabled())) await button.click();
	}

	await inspector.getByRole("button", { name: "Replay…", exact: true }).click();
	await page.getByRole("dialog", { name: "Replay event", exact: true }).getByRole("button", { name: "Cancel", exact: true }).click();
});

test("an empty log offers a test request to copy and a failed-delivery view opens", async ({ page }) => {
	await ensureBrowserOwner(page);
	await seedRoute(page, "Quiet");
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.goto("/events");
	await page.getByRole("button", { name: "Copy", exact: true }).click();
	await expect(page.getByText("Test request copied")).toBeVisible();
	await page.goto("/events?state=delivery_failed");
	await expect(page.getByRole("heading", { name: "Events", exact: true }).first()).toBeVisible();
});

test("a whole matching selection replays through the real selection endpoint", async ({ page }) => {
	await seedDemo(page);
	await page.route(/\/api\/v1\/events\?/, async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), nextCursor: "more" } });
	});
	await page.goto("/events");
	await expect(page.getByRole("grid", { name: "Stored events", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Select all replayable", exact: true }).click();
	await expect(page.getByRole("toolbar", { name: "Selection", exact: true })).toContainText("selected");
	await page.getByRole("button", { name: /^Replay \d+ events?…/ }).click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await page.keyboard.press("Escape");
});

test("route middleware recovers from a failed load and lists each level", async ({ page }) => {
	const demo = await seedDemo(page);
	let failing = true;
	await page.route(/\/api\/v1\/middleware\?/, async (route) => {
		if (failing) {
			failing = false;
			await route.fulfill({ status: 503, json: outage });
		} else await route.continue();
	});
	// Middleware has one place, its own page in the route sidebar; the old Scripts tab link (now Flow) redirects there.
	await page.goto("/projects/" + demo.project.id + "/routes/" + demo.route.id + "?section=middleware");
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page).toHaveURL(/\/code\/endpoint\//);
	await expect(page.getByText("Ingress middleware", { exact: true }).first()).toBeVisible();
});

test("route secrets copy, rotate, change availability, remove and revoke", async ({ page }) => {
	const demo = await seedDemo(page);
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.goto("/projects/" + demo.project.id + "/routes/" + demo.route.id + "?section=secrets");
	const menu = page.getByRole("button", { name: "Actions for DEMO_API_KEY", exact: true }).first();

	const choose = async (item: RegExp) => {
		await menu.click();
		await page.getByRole("menu", { name: "Actions for DEMO_API_KEY", exact: true }).getByRole("menuitem", { name: item }).click();
	};

	await expect(menu).toBeVisible();
	await choose(/^Copy reference/);
	await closeToasts(page);
	await choose(/^Change availability/);
	await page.getByRole("dialog").last().getByRole("button", { name: "Cancel", exact: true }).click();
	await choose(/^Rotate value/);
	const rotate = page.getByRole("dialog").last();
	await rotate.getByRole("button", { name: "Show value", exact: true }).click();
	await expect(rotate.getByRole("button", { name: "Hide value", exact: true })).toBeVisible();
	await page.keyboard.press("Escape");
	await choose(/^Remove from this route/);
	await closeToasts(page);
	await choose(/^Revoke v/);
	const revoke = page.getByRole("alertdialog").last();
	await revoke.getByRole("button", { name: "Cancel", exact: true }).click();
});

/** Fails the first overview load, then lets the page through until `breakNext` flips. */
async function flakyOverview(page: Page) {
	const state = { failing: true };
	await page.route(/\/api\/v1\/overview(\?|$)/, async (route) => {
		if (state.failing) await route.fulfill({ status: 503, json: outage });
		else await route.continue();
	});

	return state;
}

test("organization and workspace overviews recover, pause live updates and create from their dialogs", async ({ page }) => {
	const demo = await seedDemo(page);
	const organization = await browserOrganization(page);
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json()).find((item: { slug: string }) => item.slug === "preview-demo");
	const route = await (await page.request.get("/api/v1/endpoints/" + demo.route.id)).json();
	const state = await flakyOverview(page);
	for (const path of ["/organizations/" + organization, "/workspaces/" + workspace.id]) {
		state.failing = true;
		await page.goto(path);
		await expect(page.getByText("Traffic summary unavailable")).toBeVisible();
		state.failing = false;
		await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
		await expect(page.getByText("Traffic summary unavailable")).toHaveCount(0);
		state.failing = true;
		expect((await page.request.post(route.ingressUrl, { data: "fixture" })).status()).toBeLessThan(500);
		await expect(page.getByText("Couldn't refresh")).toBeVisible();
		state.failing = false;
		await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
		await expect(page.getByText("Couldn't refresh")).toHaveCount(0);
		const dialog = page.getByRole("dialog", { name: /^New (project|workspace)$/ });
		await expect(async () => {
			await page
				.getByRole("button", { name: /^New (project|workspace)$/ })
				.first()
				.click();
			await expect(dialog).toBeVisible({ timeout: 2000 });
		}).toPass();
		await dialog
			.getByRole("textbox")
			.first()
			.fill("Created from " + (path.startsWith("/org") ? "organization" : "workspace"));
		await dialog.getByRole("button", { name: /^Create (project|workspace)$/ }).click();
		await expect(page).toHaveURL(/\/(projects|workspaces)\/[0-9a-f-]+/);
	}
});

test("onboarding recovers from a failed load, a taken slug and a failed create, and signs out", async ({ page }) => {
	await ensureBrowserOwner(page);
	let loading = true;
	let attempts = 0;
	await page.route("**/api/v1/onboarding", async (route) => {
		const method = route.request().method();
		if (method === "GET") {
			if (loading) await route.fulfill({ status: 503, json: outage });
			else
				await route.fulfill({
					json: {
						authenticated: true,
						needsOrganization: true,
						registrationEnabled: true,
						blocked: false,
					},
				});

			return;
		}

		attempts += 1;
		if (attempts === 1) await route.fulfill({ status: 409, json: { error: { code: "slug_conflict", message: "Slug taken", correlationId: "fixture" } } });
		else if (attempts === 2) await route.fulfill({ status: 503, json: outage });
		else await route.fulfill({ json: { organizationId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-000000000002" } });
	});
	await page.goto("/onboarding");
	await expect(page.getByRole("heading", { name: "Organization setup unavailable", exact: true })).toBeVisible();
	loading = false;
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await page.getByRole("button", { name: "Create organization", exact: true }).click();
	await expect(page.getByText("Enter a name for your organization.")).toBeVisible();
	await page.getByLabel("Organization name").fill("Acme Company");
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	await page.getByLabel("URL name", { exact: true }).fill("-Bad");
	await page.getByRole("button", { name: "Create organization", exact: true }).click();
	await expect(page.getByText("Use lowercase letters, numbers and dashes.").first()).toBeVisible();
	await page.getByLabel("URL name", { exact: true }).fill("acme");
	await page.getByRole("button", { name: "Create organization", exact: true }).click();
	await expect(page.getByText("Another organization uses this URL name.")).toBeVisible();
	await page.getByRole("button", { name: "Use acme-2", exact: true }).click();
	await page.getByRole("button", { name: "Create organization", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page).toHaveURL(/\/$/);
	await page.goto("/onboarding");
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	await expect(page).toHaveURL(/\/login/);
});

test("an invitation recovers from a failed load and a failed accept, and handles another account", async ({ page }) => {
	await ensureBrowserOwner(page);
	const me = await (await page.request.get("/api/v1/me")).json();
	let invitation: { status: number; email: string } = { status: 503, email: me.user.email };
	await page.route(/\/api\/v1\/invitations\/token\//, async (route) => {
		if (invitation.status === 503) await route.fulfill({ status: 503, json: outage });
		else if (invitation.status === 404) await route.fulfill({ status: 404, json: { error: { code: "not_found", message: "Missing", correlationId: "fixture" } } });
		else await route.fulfill({ json: { email: invitation.email, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), grants: [{ scope: { type: "organization", id: "00000000-0000-4000-8000-000000000001" }, role: "viewer" }] } });
	});
	let accepts = 0;
	await page.route("**/api/v1/invitations/accept", async (route) => {
		accepts += 1;
		await route.fulfill(accepts === 1 ? { status: 503, json: outage } : { json: {} });
	});
	await page.goto("/invitations/first-token");
	await expect(page.getByText("Invitation didn’t load")).toBeVisible();
	invitation = { status: 200, email: me.user.email };
	await page.getByRole("button", { name: /^(Try again|Retry)/ }).click();
	await page.getByRole("button", { name: /^Accept and open/ }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page).toHaveURL(/\/organizations\//);
	invitation = { status: 200, email: "someone-else@example.test" };
	await page.goto("/invitations/other-token");
	await expect(page.getByText("This invitation is for someone-else@example.test")).toBeVisible();
	await page.route("**/api/auth/email-otp/send-verification-otp", (route) => route.fulfill({ json: { success: true } }));
	await page.getByRole("button", { name: "Switch to someone-else@example.test", exact: true }).click();
	await expect(page.getByLabel("Sign-in code")).toBeVisible();
	invitation = { status: 404, email: me.user.email };
	await page.goto("/invitations/gone-token");
	await expect(page.getByRole("heading", { name: "This invitation link doesn’t work" })).toBeVisible();
});

test("a project recovers from a failed 24 hour summary and opens the new route dialog", async ({ page }) => {
	const demo = await seedDemo(page);
	await failOnce(page, new RegExp("/api/v1/overview\\?endpointId="));
	// Until the first event is delivered the project shows its setup checklist; put it away to see the 24 hour numbers.
	await page.addInitScript((key) => window.localStorage.setItem(key, "1"), "payloadbay:project-setup-done:" + demo.project.id);
	await page.goto("/projects/" + demo.project.id);
	await expect(page.getByRole("heading", { name: "Couldn't load the last 24 hours", exact: true })).toBeVisible();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByRole("heading", { name: "Couldn't load the last 24 hours", exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "New route", exact: true }).click();
	const newRoute = page.getByRole("dialog", { name: "New route", exact: true });
	await newRoute.getByRole("textbox", { name: "Name", exact: true }).fill("Payments");
	await expect(newRoute.getByText("payments", { exact: true })).toBeVisible();
	await newRoute.getByRole("button", { name: "Edit", exact: true }).click();
	await expect(newRoute.getByRole("textbox", { name: "Route key", exact: true })).toHaveValue("payments");
	await newRoute.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("the scope switcher browses workspaces, searches and survives a failed route list", async ({ page }) => {
	const demo = await seedDemo(page);
	await page.goto("/projects/" + demo.project.id);
	const crumbs = page.getByRole("navigation", { name: "Breadcrumbs", exact: true });
	await crumbs.getByRole("button", { name: "Switch project", exact: true }).click();
	await page.getByRole("searchbox", { name: /^Find a/ }).fill("demo");
	await expect(page.getByRole("menu", { name: "Switch project results", exact: true }).getByRole("menuitem").first()).toBeVisible();
	await page.getByRole("button", { name: "Clear search", exact: true }).click();
	await page.keyboard.press("Escape");

	await page.route(/\/api\/v1\/projects\/[^/]+\/endpoints$/, (route) => route.fulfill({ status: 503, json: outage }));
	await page.goto("/projects/" + demo.project.id + "/routes/" + demo.route.id);
	// The loaded route name is wider than its placeholder and moves the switcher; a click before that lands on the link.
	await expect(crumbs.getByRole("link", { name: demo.route.name, exact: true })).toBeVisible();
	await crumbs.getByRole("button", { name: "Switch route", exact: true }).click();
	await expect(page.getByRole("menu", { name: "Switch route results", exact: true })).toBeVisible();
	await page.keyboard.press("Escape");
});

test("first-run setup recovers from an unreachable server and a failed code request", async ({ page }) => {
	let checks = 0;
	let requests = 0;
	await page.route("**/api/v1/bootstrap", async (route) => {
		if (route.request().method() === "GET") {
			checks += 1;
			await route.fulfill(checks === 1 ? { status: 503, json: { error: { code: "unavailable", message: "Down", correlationId: "setup-reference-1" } } } : { json: { configured: false } });

			return;
		}

		requests += 1;
		if (requests === 1) await route.fulfill({ status: 503, json: outage });
		else if (requests === 2) await route.fulfill({ status: 403, json: { error: { code: "invalid_setup_secret", message: "Wrong secret", correlationId: "fixture" } } });
		else await route.fulfill({ json: {} });
	});
	await page.goto("/setup");
	await expect(page.getByText("Setup can’t start yet")).toBeVisible();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await page.getByRole("button", { name: "Show setup secret", exact: true }).click();
	await page.getByPlaceholder("Paste the secret").fill("secret-value");
	await page.getByRole("button", { name: "Hide setup secret", exact: true }).click();
	await page.getByPlaceholder("Paste the secret").press("Enter");
	await page.getByRole("button", { name: "Send verification code", exact: true }).click();
	await expect(page.getByText("Enter your name.")).toBeVisible();
	await page.getByLabel("Your name").fill("Owner Person");
	await page.getByLabel("Email address").fill("owner-setup@example.test");
	await page.getByRole("button", { name: "Send verification code", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText("Setup secret").first()).toBeVisible();
	await page.getByPlaceholder("Paste the secret").fill("secret-value");
	await page.getByPlaceholder("Paste the secret").press("Enter");
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await expect(page.getByPlaceholder("Paste the secret")).toBeVisible();
});

test("a replay recovers from a failed version list and a failed queue, and the playground formats JSON", async ({ page }) => {
	const demo = await seedDemo(page);
	await page.goto("/projects/" + demo.project.id + "/routes/" + demo.route.id + "?section=playground");
	await page.getByRole("button", { name: "Format", exact: true }).click();

	await page.goto("/events");
	const grid = page.getByRole("grid", { name: "Stored events", exact: true });
	await expect(grid).toBeVisible();
	// The checkbox input is visually hidden; a pointer click lands on its visible control.
	await grid.getByRole("row").nth(1).getByRole("checkbox").locator('xpath=ancestor::*[@data-slot="checkbox"][1]').click();
	// The dialog asks only what applies. A version list that fails to load keeps the version choice offered.
	await failOnce(page, /\/api\/v1\/endpoints\/[^/]+\/publications$/);
	await page.getByRole("button", { name: /^Replay \d+ events?…/ }).click();
	const dialog = page.getByRole("dialog", { name: /^Replay \d+ events?$/ });
	await dialog.getByText("Original version of each event", { exact: true }).click();
	await dialog.getByText("Current version of each route", { exact: true }).click();
	await dialog.getByText("Choose a specific version", { exact: true }).click();
	await closeToasts(page);
	await dialog.getByText("Original version of each event", { exact: true }).click();
	// The demo destination has no routing rules, so there are no targets to pick again.
	await expect(dialog.getByRole("switch", { name: /Pick targets again/ })).toHaveCount(0);
	await failOnce(page, "**/api/v1/events/replay", "POST");
	await dialog.getByRole("button", { name: /^Replay \d+ events?$/ }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(dialog).toHaveCount(0);
});

test("the workspace list filters by name and clears an empty search", async ({ page }) => {
	await ensureBrowserOwner(page);
	const organization = await browserOrganization(page);
	for (let index = 1; index <= 7; index++) expect((await page.request.post("/api/v1/workspaces", { headers: commandHeaders(), data: { parentId: organization, name: "Listed " + index, slug: "listed-" + index } })).status()).toBe(200);
	await page.goto("/workspaces");
	await page.getByRole("searchbox", { name: "Search workspaces" }).fill("zzzz");
	await expect(page.getByRole("heading", { name: "No workspaces match", exact: true })).toBeVisible();
	// The search field has its own "Clear search" button; use the one in the empty state.
	await page.getByRole("button", { name: "Clear search", exact: true }).last().click();
	await expect(page.getByRole("row", { name: /Listed 7/ })).toBeVisible();
});

test("the shared code list filters by origin and name and opens a file", async ({ page }) => {
	const demo = await seedDemo(page);
	await page.goto("/code/project/" + demo.project.id);
	const filters = page.getByRole("tablist", { name: "Show files", exact: true });
	if (await filters.count()) {
		for (const name of [/^Inherited/, /^All/]) await filters.getByRole("tab", { name }).click();
		await filters.getByRole("tab").nth(1).click();
		await filters.getByRole("tab").first().click();
	}

	const search = page.getByPlaceholder("Find a file");
	if (await search.count()) {
		await search.fill("zzzz");
		await search.fill("");
	}

	await page
		.getByRole("button", { name: /\.(ts|js)$|Helpers|Demo/ })
		.first()
		.click();
	await page.getByRole("button", { name: "New in Processing middleware", exact: true }).click();
});

test("the slash key jumps to the filter search", async ({ page }) => {
	await seedDemo(page);
	await page.goto("/events");
	await expect(page.getByRole("grid", { name: "Stored events", exact: true })).toBeVisible();
	await page.keyboard.press("/");
	await expect(page.getByRole("searchbox", { name: /^Search/ })).toBeFocused();
});

test("sign-in reports a provider that fails to start and lets a waiting passkey be cancelled", async ({ page }) => {
	await ensureBrowserInstallation(page);
	await page.route("**/api/v1/onboarding", (route) =>
		route.fulfill({
			json: {
				registrationEnabled: false,
				oauthProviders: ["google"],
				authenticated: false,
				needsOrganization: false,
				blocked: false,
			},
		}),
	);
	await page.route("**/api/auth/sign-in/social", (route) => route.fulfill({ status: 500, json: {} }));
	await page.route("**/api/auth/passkey/generate-authenticate-options*", () => new Promise(() => undefined));
	await page.goto("/login");
	await page.getByRole("button", { name: /^Continue with Google/ }).click();
	await expect(page.getByText(/Couldn.t start Google sign-in/)).toBeVisible();
	await closeToasts(page);
	await page.getByRole("button", { name: "Sign in with a passkey", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Waiting for your passkey", exact: true })).toBeVisible();
	await page
		.getByRole("button", { name: /^Cancel|^Use email|^Back/ })
		.first()
		.click();
	await expect(page.getByRole("button", { name: "Sign in with a passkey", exact: true })).toBeVisible();
});

test("usage refreshes by itself when new traffic arrives", async ({ page }) => {
	const demo = await seedDemo(page);
	const organization = await browserOrganization(page);
	const route = await (await page.request.get("/api/v1/endpoints/" + demo.route.id)).json();
	await page.goto("/organizations/" + organization + "/usage");
	await expect(page.getByRole("heading", { name: /Usage/ }).first()).toBeVisible();
	const refreshed = page.waitForRequest((request) => /\/api\/v1\/organizations\/[^/]+\/usage\?/.test(request.url()), { timeout: 15_000 });
	expect((await page.request.post(route.ingressUrl, { data: "fixture" })).status()).toBeLessThan(500);
	await refreshed;
});

test("measured script compute shows per month and on the event it belongs to", async ({ page }) => {
	const demo = await seedDemo(page);
	const organization = await browserOrganization(page);
	const events = await (await page.request.get("/api/v1/events?endpointId=" + demo.route.id)).json();
	const eventId = events.items[0].id as string;
	// This lane runs no scripts, so the measurement is recorded the way the ingress records it.
	const { database } = await import("../../packages/domain/src/db.ts");
	const { readServerConfig } = await import("../../packages/domain/src/config.ts");
	const { saveComputeUsage } = await import("../../packages/domain/src/compute-usage.ts");
	const pool = database(readServerConfig(process.env).databaseUrl);
	try {
		await saveComputeUsage(
			pool,
			{ source: "ingress", endpointId: demo.route.id, eventId },
			{
				runs: 2,
				cpuMs: 120,
				wallMs: 340,
				memoryMibMs: 2_048_000,
			},
		);
	} finally {
		await pool.end();
	}

	await page.goto("/organizations/" + organization + "/usage");
	const month = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date());
	const row = page.getByRole("grid", { name: "Usage by month" }).getByRole("row", { name: month });
	await expect(row).toContainText("120 ms");
	await expect(row).toContainText("2 GB-s");

	const detail = await (await page.request.get("/api/v1/events/" + eventId)).json();
	expect(detail.compute).toHaveLength(1);
	expect(detail.compute[0]).toMatchObject({ source: "ingress", executor: "built-in", runs: 2 });
	await page.goto("/events?event=" + eventId);
	const inspector = page.getByRole("region", { name: "Event", exact: true });
	await inspector.getByRole("tab", { name: "Ingress", exact: true }).click();
	await expect(inspector.getByText("CPU time", { exact: true })).toBeVisible();
	await expect(inspector.getByText("120 ms", { exact: true })).toBeVisible();
	await expect(inspector.getByText("Built-in", { exact: true })).toBeVisible();
});

test("scope, Crane credential, invitation and target commands answer through the API with their errors", async ({ page }) => {
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const missing = "00000000-0000-4000-8000-0000000000f1";
	const me = await (await page.request.get("/api/v1/me")).json();

	// Audit filters: a bad page size and a bad filter are told apart.
	const badLimit = await page.request.get("/api/v1/audit?limit=0");
	expect(badLimit.status()).toBe(400);
	expect((await badLimit.json()).error.code).toBe("invalid_pagination");
	const badFilter = await page.request.get("/api/v1/audit?from=yesterday");
	expect(badFilter.status()).toBe(400);
	const filterError = (await badFilter.json()).error;
	expect(filterError.code).toBe("invalid_input");
	expect(filterError.message).toBe("Check the audit filters");

	// Organizations, workspaces and projects are renamed and archived by their owner.
	const organization = await (await page.request.post("/api/v1/organizations", { headers, data: { parentId: me.instanceId, name: "Scope commands", slug: "scope-commands" } })).json();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: organization.id, name: "Scope workspace", slug: "scope-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Scope project", slug: "scope-project" } })).json();
	for (const [path, id] of [
		["organizations", organization.id],
		["workspaces", workspace.id],
		["projects", project.id],
	] as const) {
		const renamed = await page.request.patch(`/api/v1/${path}/${id}`, { headers, data: { name: "Renamed " + path } });
		expect(renamed.status()).toBe(200);
		expect((await renamed.json()).name).toBe("Renamed " + path);
		const empty = await page.request.patch(`/api/v1/${path}/${id}`, { headers, data: { name: " " } });
		expect(empty.status()).toBe(400);
		expect((await page.request.patch(`/api/v1/${path}/${missing}`, { headers, data: { name: "Nobody" } })).status()).toBeGreaterThanOrEqual(400);
	}

	// Crane credentials keep their new name; an empty name is refused.
	const group = await (await page.request.post("/api/v1/projects/" + project.id + "/target-groups", { headers, data: { name: "Scope receivers" } })).json();
	const crane = await (await page.request.post("/api/v1/target-groups/" + group.id + "/targets", { headers, data: { kind: "crane", name: "Office laptop" } })).json();
	const credential = await page.request.post("/api/v1/projects/" + project.id + "/crane-credentials", { headers, data: { targetIds: [crane.id], name: "Laptop" } });
	expect(credential.status()).toBe(200);
	const credentialId = (await credential.json()).id;
	const renamedCredential = await page.request.patch("/api/v1/crane-credentials/" + credentialId, { headers, data: { name: "Desk laptop" } });
	expect(renamedCredential.status()).toBe(200);
	expect((await renamedCredential.json()).name).toBe("Desk laptop");
	expect((await page.request.patch("/api/v1/crane-credentials/" + credentialId, { headers, data: { name: "" } })).status()).toBe(400);

	// A test event reaches an HTTP target; a Crane target cannot be tested from here.
	const http = await (await page.request.post("/api/v1/target-groups/" + group.id + "/targets", { headers, data: { name: "Scope app", deliveryUrl: process.env.PAB_TEST_HTTP_URL + "/delivery", healthUrl: process.env.PAB_TEST_HTTP_URL + "/health" } })).json();
	const tested = await page.request.post("/api/v1/targets/" + http.id + "/test", { headers });
	expect(tested.status()).toBe(200);
	const answer = await tested.json();
	expect(answer.delivered).toBe(true);
	expect(answer.status).toBe(200);
	const craneTest = await page.request.post("/api/v1/targets/" + crane.id + "/test", { headers });
	expect(craneTest.status()).toBe(409);
	expect((await craneTest.json()).error.code).toBe("unsupported_target");

	// A pending invitation can be sent again; an unknown one cannot.
	const scope = { type: "workspace", id: workspace.id };
	const invited = await page.request.post("/api/v1/invitations", { headers, data: { scope, email: "resend@example.test", grants: [{ scope, role: "viewer", permissions: ["metadata.read"] }] } });
	expect(invited.status()).toBe(200);
	const resent = await page.request.post("/api/v1/invitations/" + (await invited.json()).id + "/resend", { headers });
	expect(resent.status()).toBe(200);
	expect((await page.request.post("/api/v1/invitations/" + missing + "/resend", { headers })).status()).toBe(404);

	// Archiving leaves the scope gone, so a second archive finds nothing.
	for (const [path, id] of [
		["projects", project.id],
		["workspaces", workspace.id],
		["organizations", organization.id],
	] as const) {
		const archived = await page.request.delete(`/api/v1/${path}/${id}`, { headers });
		expect(archived.status()).toBe(200);
		expect(await archived.json()).toEqual({ archived: true });
		expect((await page.request.delete(`/api/v1/${path}/${id}`, { headers })).status()).toBeGreaterThanOrEqual(400);
	}
});

test("secrets pages of each scope list, create, import, rotate, revoke and delete, and a route binds a stored key under a script name", async ({ page }) => {
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Vault");
	const headers = commandHeaders();
	const scope = { type: "project", id: seed.project.id };
	// A name scripts can't read as ctx.secrets.NAME, so adding it to a route asks for a script key.
	const first = await (await page.request.post("/api/v1/secrets", { headers, data: { scope, name: "stripe-key", value: "synthetic-stripe-1" } })).json();
	const second = await (await page.request.post("/api/v1/secrets", { headers, data: { scope, name: "stripe-key", value: "synthetic-stripe-2" } })).json();

	for (const [href, owner] of [
		["/organizations/" + seed.organization + "/secrets", "this organization"],
		["/workspaces/" + seed.workspace.id + "/secrets", seed.workspace.name],
	]) {
		await page.goto(href);
		await expect(page.getByRole("heading", { name: "Secrets", level: 1 })).toBeVisible();
		if (owner !== "this organization") await expect(page.getByText("stored in " + owner, { exact: false }).first()).toBeVisible();
		await expect(page.getByText("No secrets yet")).toBeVisible();
		await page.getByRole("button", { name: "New secret", exact: true }).first().click();
		const create = page.getByRole("dialog", { name: "New secret", exact: true });
		await create.getByRole("button", { name: "Cancel", exact: true }).click();
		await expect(create).toHaveCount(0);
	}

	await page.goto("/projects/" + seed.project.id + "/routes/" + seed.route.id + "?section=secrets");
	const bind = page.getByRole("dialog", { name: "Add to this route", exact: true });
	await page.getByRole("button", { name: "Add stripe-key to this route", exact: true }).click();
	await bind.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(bind).toHaveCount(0);
	await page.getByRole("button", { name: "Add stripe-key to this route", exact: true }).click();
	await chooseOption(bind.getByRole("button", { name: /Secret version/ }), { value: first.id });
	await bind.getByRole("button", { name: "Add to route", exact: true }).click();
	await expect(bind.getByText("Use letters, digits and underscores, starting with a letter.")).toBeVisible();
	await bind.getByLabel("Name in code", { exact: true }).fill("STRIPE_KEY");
	await expect(bind.getByText("Use letters, digits and underscores, starting with a letter.")).toHaveCount(0);
	await bind.getByRole("button", { name: "Add to route", exact: true }).click();
	await expect(bind).toHaveCount(0);
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + seed.route.id + "/drafts/processing")).json()).secret_bindings).toEqual({ STRIPE_KEY: first.id });

	// The bound v1 has a newer value, so the menu offers to switch to it.
	await expect(page.getByText("v2 available").filter({ visible: true })).toBeVisible();
	await closeToasts(page);
	await rowAction(page, "Actions for STRIPE_KEY", "Use v2");
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + seed.route.id + "/drafts/ingress")).json()).secret_bindings).toEqual({ STRIPE_KEY: second.id });

	await page.goto("/projects/" + seed.project.id + "/secrets");
	await expect(page.getByRole("heading", { name: "Secrets", level: 1 })).toBeVisible();
	await expect(page.getByTitle("Used by Vault route")).toBeVisible();

	await page.getByRole("button", { name: "New secret", exact: true }).click();
	const create = page.getByRole("dialog", { name: "New secret", exact: true });
	await create.getByLabel("Secret key", { exact: true }).fill("PAYMENT_TOKEN");
	await create.getByLabel("Secret value", { exact: true }).fill("synthetic-payment-1");
	await create.getByRole("button", { name: "Create secret", exact: true }).click();
	await expect(create).toHaveCount(0);
	await expect(page.getByText("PAYMENT_TOKEN", { exact: true }).filter({ visible: true })).toBeVisible();

	// Typing or pasting KEY=value into the key field turns the dialog into the .env import.
	await page.getByRole("button", { name: "New secret", exact: true }).click();
	const environment = page.getByRole("dialog", { name: "New secret", exact: true });
	await environment.getByLabel("Secret key", { exact: true }).evaluate((input) => {
		const data = new DataTransfer();
		data.setData("text", "# Provider keys\nFIRST_IMPORTED=one\nSECOND_IMPORTED=two");
		input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
	});
	await expect(environment.getByLabel("Environment text", { exact: true })).toHaveValue("# Provider keys\nFIRST_IMPORTED=one\nSECOND_IMPORTED=two");
	await environment.getByRole("button", { name: "Import secrets", exact: true }).click();
	await expect(page.getByText("Imported 2 secrets")).toBeVisible();
	await expect(page.getByText("SECOND_IMPORTED", { exact: true }).filter({ visible: true })).toBeVisible();
	await closeToasts(page);

	await rowAction(page, "Actions for PAYMENT_TOKEN", "Rotate value…");
	const rotate = page.getByRole("dialog", { name: "Rotate PAYMENT_TOKEN", exact: true });
	await expect(rotate.getByText("No route uses this secret yet.")).toBeVisible();
	await rotate.getByRole("button", { name: "Create new version", exact: true }).click();
	await expect(rotate.getByText("Enter the new value.")).toBeVisible();
	await rotate.getByLabel("New value", { exact: true }).fill("synthetic-payment-2");
	await rotate.getByLabel("Note (optional)", { exact: true }).fill("Live mode key");
	await failOnce(page, "**/api/v1/secrets/*/rotate", "POST");
	await rotate.getByRole("button", { name: "Create new version", exact: true }).click();
	await expect(page.getByText("Couldn't rotate PAYMENT_TOKEN")).toBeVisible();
	await closeToasts(page);
	await rotate.getByRole("button", { name: "Create new version", exact: true }).click();
	await expect(page.getByText("PAYMENT_TOKEN v2 created")).toBeVisible();
	await expect(page.getByText("Live mode key", { exact: true }).filter({ visible: true })).toBeVisible();
	const rotatedRow = page.getByRole("grid", { name: "Secret inventory", exact: true }).getByRole("row", { name: /PAYMENT_TOKEN/ });
	await expect(rotatedRow).toContainText("Rotated Just now");
	await expect(rotatedRow).toContainText(/by \S+/);
	await closeToasts(page);

	await rowAction(page, "Actions for PAYMENT_TOKEN", "Revoke v2…");
	await page.getByRole("alertdialog", { name: "Revoke PAYMENT_TOKEN v2?" }).getByRole("button", { name: "Revoke version", exact: true }).click();
	await expect(page.getByText("PAYMENT_TOKEN v2 revoked")).toBeVisible();
	await closeToasts(page);

	// A failed delete keeps the dialog open; the second try revokes every version.
	await failOnce(page, "**/api/v1/secrets/*", "DELETE");
	await rowAction(page, "Actions for FIRST_IMPORTED", "Delete secret…");
	const remove = page.getByRole("alertdialog", { name: "Delete FIRST_IMPORTED?" });
	await remove.getByRole("button", { name: "Delete secret", exact: true }).click();
	await expect(page.getByText("Couldn't delete FIRST_IMPORTED")).toBeVisible();
	await remove.getByRole("button", { name: "Delete secret", exact: true }).click();
	await expect(page.getByText("FIRST_IMPORTED deleted")).toBeVisible();
	await expect(remove).toHaveCount(0);
	const stored = await (await page.request.get("/api/v1/secrets?scopeType=project&scopeId=" + seed.project.id)).json();
	expect(stored.filter((item: { name: string; revoked_at: string | null }) => item.name === "FIRST_IMPORTED" && !item.revoked_at)).toEqual([]);
	expect(JSON.stringify(stored)).not.toContain("synthetic-payment");
});

test("rotating a secret switches the chosen routes at once, shows the overlap and survives a rollback", async ({ page }) => {
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Rotation");
	const headers = commandHeaders();
	const secret = await (
		await page.request.post("/api/v1/secrets", {
			headers,
			data: {
				scope: { type: "project", id: seed.project.id },
				name: "SIGNING",
				value: "synthetic-old",
				note: "Provider dashboard",
			},
		})
	).json();

	/** Publishes a version whose ingress script reads the secret. */
	const publishWith = async (endpoint: string, expectedVersion: number) => {
		await writeLegacyScripts(endpoint, { ingress: { body: "return ctx.accept({ event: { body: ctx.request.body, contentType: ctx.request.contentType }, response: { status: 202, body: ctx.secrets.SIGNING.length > 0 ? 'ok' : '' } });", sharedBindings: {}, secretBindings: { SIGNING: secret.id } } });
		const published = await publishOpenedFlow(page, headers, endpoint, expectedVersion, "Checks the signature");
		expect(published.status()).toBe(200);

		return (await published.json()) as { id: string; version: number };
	};

	const before = await publishWith(seed.route.id, seed.publication.version);
	const second = await createRoute(page, seed.project.id, { name: "Second route", slug: "second-route" }, headers);
	await publishWith(second.id, second.config_version);
	const third = await createRoute(page, seed.project.id, { name: "Third route", slug: "third-route" }, headers);
	await publishWith(third.id, third.config_version);

	const current = async (endpoint: string) => (await (await page.request.get("/api/v1/endpoints/" + endpoint)).json()).activePublicationId as string;

	const pinned = async (endpoint: string) => (await (await page.request.get("/api/v1/endpoints/" + endpoint + "/publications?id=" + (await current(endpoint)))).json()).shared_versions.ingress.secrets.SIGNING as string;

	await page.goto("/projects/" + seed.project.id + "/secrets");
	await failOnce(page, "**/api/v1/secrets/*/routes");
	await rowAction(page, "Actions for SIGNING", "Rotate value…");
	const rotate = page.getByRole("dialog", { name: "Rotate SIGNING", exact: true });
	await expect(rotate.getByText("Couldn't load the routes that use it")).toBeVisible();
	await expect(rotate.getByLabel("New value", { exact: true })).toBeFocused();
	await expect(rotate.getByRole("button", { name: "Create new version", exact: true })).toBeDisabled();
	await settledClick(rotate.getByRole("button", { name: "Try again", exact: true }));
	const routes = rotate.getByRole("list", { name: "Routes that use this secret" });
	await expect(routes.getByRole("listitem")).toHaveCount(3);
	for (const box of await routes.getByRole("checkbox").all()) await expect(box).toBeChecked();
	await routes.getByRole("checkbox", { name: /Third route/ }).press("Space");
	await expect(rotate.getByLabel("Note (optional)", { exact: true })).toHaveValue("Provider dashboard");
	await rotate.getByLabel("New value", { exact: true }).fill("synthetic-new");
	await rotate.getByText("Not at all", { exact: true }).click();
	await expect(rotate.getByText(/rejected as soon as the route switches/)).toBeVisible();
	await page.screenshot({ path: test.info().outputPath("rotate-desktop.png"), animations: "disabled" });
	await page.setViewportSize({ width: 390, height: 844 });
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.screenshot({ path: test.info().outputPath("rotate-mobile.png"), animations: "disabled" });
	await page.setViewportSize({ width: 1280, height: 720 });
	await rotate.getByText("1 hour", { exact: true }).click();

	// One route fails: the other one is switched already, and trying again only moves the rest.
	await page.route("**/api/v1/secrets/*/rotate", async (route) => {
		const body = route.request().postDataJSON() as { endpointIds: string[] };
		expect([...body.endpointIds].sort()).toEqual([seed.route.id, second.id].sort());
		const response = await route.fetch({ postData: JSON.stringify({ ...body, endpointIds: [seed.route.id] }) });
		const result = await response.json();
		await route.fulfill({
			response,
			json: {
				...result,
				routes: [
					...result.routes,
					{
						endpoint_id: second.id,
						status: "failed",
						code: "switch_failed",
						message: "Couldn't switch this route; try again",
					},
				],
			},
		});
	});
	await rotate.getByRole("button", { name: "Rotate and switch 2 routes", exact: true }).click();
	const stayed = rotate.getByRole("list", { name: "Routes that did not switch" });
	await expect(stayed).toContainText("Second route");
	await expect(rotate.getByRole("alert")).toContainText("SIGNING v2 is stored and 1 route switched to it.");
	expect(await pinned(seed.route.id)).not.toBe(secret.id);
	expect(await pinned(second.id)).toBe(secret.id);
	await failOnce(page, "**/api/v1/secrets/*/switch", "POST");
	await settledClick(rotate.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText("Couldn't switch the routes")).toBeVisible();
	await closeToasts(page);
	await settledClick(rotate.getByRole("button", { name: "Try again", exact: true }));
	await expect(rotate).toHaveCount(0);
	await expect(page.getByRole("alertdialog", { name: "SIGNING v2 is live" })).toContainText("On 2 routes.");
	await closeToasts(page);
	expect(await pinned(second.id)).toBe(await pinned(seed.route.id));
	expect(await pinned(third.id)).toBe(secret.id);

	// The route that was left out can follow without entering the value again.
	await rowAction(page, "Actions for SIGNING", "Switch routes to v2…");
	const follow = page.getByRole("dialog", { name: "Switch routes to SIGNING v2", exact: true });
	await expect(follow.getByRole("listitem")).toHaveCount(1);
	await follow.getByRole("button", { name: "Switch 1 route", exact: true }).click();
	await expect(follow).toHaveCount(0);
	await expect.poll(() => pinned(third.id)).toBe(await pinned(seed.route.id));
	await closeToasts(page);

	// On the route itself the overlap shows too, and ending it needs a confirmation.
	await page.goto("/projects/" + seed.project.id + "/routes/" + seed.route.id + "?section=secrets");
	const overlap = page.getByText(/^v1 accepted until /).filter({ visible: true });
	await expect(overlap).toBeVisible();
	await failOnce(page, "**/api/v1/secrets/*/overlap", "DELETE");
	await rowAction(page, "Actions for SIGNING", "Stop accepting v1 now…");
	const stop = page.getByRole("alertdialog", { name: "Stop accepting SIGNING v1?" });
	await expect(stop).toContainText("The old value has not been used since the rotation.");
	await expect(stop.getByRole("link", { name: "Second route" })).toBeVisible();
	await stop.getByRole("button", { name: "Stop accepting v1", exact: true }).click();
	await expect(page.getByText("Couldn't stop accepting SIGNING v1")).toBeVisible();
	await stop.getByRole("button", { name: "Stop accepting v1", exact: true }).click();
	await expect(page.getByText("SIGNING v1 is no longer accepted")).toBeVisible();
	await expect(overlap).toHaveCount(0);
	await closeToasts(page);

	// Rotating from the route keeps it on this page and in step with its draft.
	await page.unroute("**/api/v1/secrets/*/rotate");
	await rowAction(page, "Actions for SIGNING", "Rotate value…");
	await expect(rotate.getByRole("listitem").first()).toContainText("Rotation route");
	await rotate.getByLabel("New value", { exact: true }).fill("synthetic-newest");
	await rotate.getByRole("button", { name: "Rotate and switch 3 routes", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "SIGNING v3 is live" })).toBeVisible();
	await expect(page.getByText(/^v2 accepted until /).filter({ visible: true })).toBeVisible();
	await page.screenshot({ path: test.info().outputPath("overlap-desktop.png"), animations: "disabled" });
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.getByText(/^v2 accepted until /).filter({ visible: true })).toBeVisible();
	await page.screenshot({ path: test.info().outputPath("overlap-mobile.png"), animations: "disabled" });
	await page.setViewportSize({ width: 1280, height: 720 });
	await expect(page.getByText(/unpublished change/)).toHaveCount(0);
	await closeToasts(page);

	// Versions name who published and why; an older flow comes back with the new secret, not with the old value.
	await page.getByRole("link", { name: "Flow", exact: true }).click();
	await page.getByRole("button", { name: "Versions", exact: true }).click();
	const versions = page.getByRole("complementary", { name: "Versions", exact: true });
	await expect(versions).toContainText("Rotated SIGNING to v3");
	await expect(versions).toContainText("Checks the signature");
	await page.screenshot({ path: test.info().outputPath("versions-desktop.png"), animations: "disabled" });
	const rolledBack = await page.request.patch("/api/v1/endpoints/" + seed.route.id + "/publications", { headers, data: { publicationId: before.id, expectedVersion: (await (await page.request.get("/api/v1/endpoints/" + seed.route.id)).json()).version } });
	expect(rolledBack.status(), await rolledBack.text()).toBe(200);
	expect(await current(seed.route.id)).not.toBe(before.id);
	expect(await pinned(seed.route.id)).toBe(await pinned(second.id));
});

test("publishing asks for an optional note and shows it on the version", async ({ page }) => {
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Noted");
	await writeLegacyScripts(seed.route.id, { ingress: { body: 'return ctx.respondOnly({ status: 200, body: "moved" });', sharedBindings: {}, secretBindings: {} } });
	await page.goto("/projects/" + seed.project.id + "/routes/" + seed.route.id + "?section=versions");
	await page.getByRole("button", { name: "Publish", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: /^Publish version \d+$/ });
	await dialog.getByLabel(/^Note/).fill("Answer directly during the move");
	await dialog.getByRole("button", { name: /^Publish version \d+$/ }).click();
	await expect(dialog).toHaveCount(0, { timeout: 20000 });
	await expect(page.getByRole("complementary", { name: "Versions", exact: true })).toContainText("Answer directly during the move");
});

test("project and workspace menus rename and archive with validation, retry and confirmation", async ({ page }) => {
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Menu");
	await page.goto("/projects/" + seed.project.id);
	const rename = page.getByRole("dialog", { name: "Rename project", exact: true });

	await rowAction(page, "Actions for Menu project", "Rename");
	await rename.getByLabel("Name", { exact: true }).fill(" ");
	await rename.getByRole("button", { name: "Save name", exact: true }).click();
	await expect(rename.getByText("Enter a name.")).toBeVisible();
	await rename.getByLabel("Name", { exact: true }).fill("Menu project");
	await expect(rename.getByText("Enter a name.")).toHaveCount(0);
	// The same name closes without saving.
	await rename.getByRole("button", { name: "Save name", exact: true }).click();
	await expect(rename).toHaveCount(0);
	await rowAction(page, "Actions for Menu project", "Rename");
	await page.keyboard.press("Escape");
	await expect(rename).toHaveCount(0);
	await rowAction(page, "Actions for Menu project", "Rename");
	await rename.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(rename).toHaveCount(0);

	await failOnce(page, "**/api/v1/projects/" + seed.project.id, "PATCH");
	await rowAction(page, "Actions for Menu project", "Rename");
	await rename.getByLabel("Name", { exact: true }).fill("Renamed project");
	await rename.getByRole("button", { name: "Save name", exact: true }).click();
	await expect(page.getByText("Couldn't rename Menu project")).toBeVisible();
	await expect(page.getByText("Synthetic outage")).toBeVisible();
	await rename.getByRole("button", { name: "Save name", exact: true }).click();
	await expect(rename).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Renamed project", level: 1 })).toBeVisible();
	await closeToasts(page);

	const archive = page.getByRole("alertdialog", { name: "Archive Renamed project?" });
	await rowAction(page, "Actions for Renamed project", "Archive project");
	await archive.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(archive).toHaveCount(0);
	await failOnce(page, "**/api/v1/projects/" + seed.project.id, "DELETE");
	await rowAction(page, "Actions for Renamed project", "Archive project");
	await expect(archive.getByRole("button", { name: "Archive project", exact: true })).toBeDisabled();
	await archive.getByRole("textbox").fill("Renamed project");
	await archive.getByRole("button", { name: "Archive project", exact: true }).click();
	await expect(page.getByText("Couldn't archive Renamed project")).toBeVisible();
	await archive.getByRole("button", { name: "Archive project", exact: true }).click();
	await expect(page).toHaveURL(new RegExp("/workspaces/" + seed.workspace.id + "$"));
	await expect(page.getByText("Renamed project archived")).toBeVisible();
	expect((await page.request.get("/api/v1/projects/" + seed.project.id)).status()).not.toBe(200);

	// Workspaces archive without typing the name.
	await rowAction(page, "Actions for Menu workspace", "Archive workspace");
	await page.getByRole("alertdialog", { name: "Archive Menu workspace?" }).getByRole("button", { name: "Archive workspace", exact: true }).click();
	await expect(page).toHaveURL(new RegExp("/organizations/" + seed.organization + "$"));
	await expect(page.getByText("Menu workspace archived")).toBeVisible();
});

test("account settings recover each list, leave a scope, sign out one device and report failed changes", async ({ page }) => {
	test.setTimeout(90_000);
	await ensureBrowserOwner(page);
	// The organization asks for a passkey, so the page leads with adding one.
	await page.route("**/api/v1/me", async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), passkeyEnrollmentRequired: true } });
	});
	// The key count is optional: without it the row still links to the keys page.
	await page.route(/\/api\/v1\/tokens\?/, (route) => route.fulfill({ status: 503, json: outage }));
	const grant = {
		scope: { type: "workspace", id: "00000000-0000-4000-8000-00000000b001" },
		name: "Fixture workspace",
		organizationId: null,
		workspaceId: null,
		role: "operator",
		version: 4,
	};
	let grants: (typeof grant)[] = [grant];
	let accessLoads = 0;
	await page.route("**/api/v1/me/access", (route) => (++accessLoads === 1 ? route.fulfill({ status: 503, json: outage }) : route.fulfill({ json: grants })));
	const leaves: unknown[] = [];
	await page.route("**/api/v1/members", async (route) => {
		if (route.request().method() !== "DELETE") return route.continue();
		leaves.push(route.request().postDataJSON());
		if (leaves.length === 1) return route.fulfill({ status: 503, json: outage });
		grants = [];

		return route.fulfill({ status: 204 });
	});
	const other = {
		id: "fixture-session",
		token: "fixture-token",
		userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0",
		ipAddress: "192.0.2.7",
		updatedAt: new Date().toISOString(),
		createdAt: new Date().toISOString(),
	};
	let sessionLoads = 0;
	let otherSignedIn = true;
	await page.route("**/api/auth/list-sessions", async (route) => {
		if (++sessionLoads === 1) return route.fulfill({ status: 500, json: { message: "Synthetic outage" } });
		const response = await route.fetch();
		await route.fulfill({ response, json: [...(await response.json()), ...(otherSignedIn ? [other] : [])] });
	});
	const revokes: unknown[] = [];
	await page.route("**/api/auth/revoke-session", (route) => {
		revokes.push(route.request().postDataJSON());
		if (revokes.length === 1) return route.fulfill({ status: 500, json: { message: "Synthetic outage" } });
		otherSignedIn = false;

		return route.fulfill({ json: { status: true } });
	});
	let registrations = 0;
	await page.route("**/api/auth/passkey/generate-register-options*", (route) => {
		registrations++;

		return route.fulfill({ status: 500, json: { message: "Synthetic outage" } });
	});
	await page.route("**/api/auth/passkey/list-user-passkeys", (route) => route.fulfill({ json: [{ id: "fixture-passkey", name: "Work laptop", createdAt: new Date().toISOString() }] }));
	await page.route("**/api/auth/passkey/delete-passkey", (route) => route.fulfill({ status: 500, json: { message: "Synthetic outage" } }));
	await page.route("**/api/v1/onboarding", (route) => route.fulfill({ json: { registrationEnabled: false, oauthProviders: ["github"] } }));
	await page.route("**/api/auth/list-accounts", (route) => route.fulfill({ json: [{ id: "fixture-github", providerId: "github", accountId: "fixture-subject" }] }));
	await page.route("**/api/auth/unlink-account", (route) => route.fulfill({ status: 500, json: { message: "Synthetic outage" } }));
	let nameSaves = 0;
	await page.route("**/api/auth/update-user", (route) => (++nameSaves === 1 ? route.fulfill({ status: 500, json: {} }) : route.fulfill({ json: { status: true } })));
	await page.goto("/account");

	// Access: a failed load retries, then leaving asks first, reports a failure and keeps the dialog open.
	await page.getByRole("button", { name: "Retry loading your access", exact: true }).click();
	await rowAction(page, "Actions for Fixture workspace", "Leave Fixture workspace");
	const leave = page.getByRole("alertdialog", { name: "Leave Fixture workspace?", exact: true });
	await expect(leave).toContainText("You lose your Operator access to Fixture workspace.");
	await leave.getByRole("button", { name: "Leave", exact: true }).click();
	await expect(page.getByText("Couldn't leave Fixture workspace", { exact: true })).toBeVisible();
	await expect(leave).toBeVisible();
	await leave.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(leave).toHaveCount(0);
	await closeToasts(page);
	await rowAction(page, "Actions for Fixture workspace", "Leave Fixture workspace");
	await leave.getByRole("button", { name: "Leave", exact: true }).click();
	await expect(leave).toHaveCount(0);
	await expect(page.getByText("No direct access yet", { exact: true })).toBeVisible();
	expect(leaves[1]).toMatchObject({ scope: grant.scope });

	// Sessions: a failed load retries, then signing out one device reports a failure before it works.
	await page.getByRole("button", { name: "Retry loading sessions", exact: true }).click();
	await rowAction(page, "Actions for Firefox on Windows", "Sign out");
	const signOut = page.getByRole("alertdialog", { name: "Sign out Firefox on Windows?", exact: true });
	await signOut.getByRole("button", { name: "Sign out", exact: true }).click();
	await expect(page.getByText("Couldn't sign out that device", { exact: true })).toBeVisible();
	await signOut.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(signOut).toHaveCount(0);
	await closeToasts(page);
	await rowAction(page, "Actions for Firefox on Windows", "Sign out");
	await signOut.getByRole("button", { name: "Sign out", exact: true }).click();
	await expect(signOut).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Actions for Firefox on Windows", exact: true })).toHaveCount(0);
	expect(revokes).toEqual([{ token: "fixture-token" }, { token: "fixture-token" }]);

	// Display name: an empty name is refused on the field, a failed save offers Try again.
	const displayName = page.getByRole("textbox", { name: "Display name", exact: true });
	await displayName.fill("  ");
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await expect(page.getByText("Enter a display name.", { exact: true })).toBeVisible();
	await displayName.fill("Renamed owner");
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect.poll(() => nameSaves).toBe(2);
	await closeToasts(page);

	// Passkeys: the required-passkey alert opens the dialog; a failed registration retries from its toast.
	await page.getByRole("button", { name: "Add passkey", exact: true }).first().click();
	const addPasskey = page.getByRole("dialog", { name: "Add passkey", exact: true });
	await addPasskey.getByRole("textbox", { name: "Passkey name", exact: true }).fill("Desk key");
	await addPasskey.getByRole("button", { name: "Add passkey", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect.poll(() => registrations).toBe(2);
	await closeToasts(page);
	// Escape discards the typed name; Cancel just closes.
	await addPasskey.getByRole("textbox", { name: "Passkey name", exact: true }).press("Escape");
	await expect(addPasskey).toHaveCount(0);
	await page.getByRole("button", { name: "Add passkey", exact: true }).first().click();
	await expect(addPasskey.getByRole("textbox", { name: "Passkey name", exact: true })).toHaveValue("");
	await addPasskey.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(addPasskey).toHaveCount(0);
	await rowAction(page, "Actions for Work laptop", "Remove passkey");
	const removePasskey = page.getByRole("alertdialog", { name: "Remove Work laptop?", exact: true });
	await removePasskey.getByRole("button", { name: "Remove passkey", exact: true }).click();
	await expect(page.getByText("Couldn't remove the passkey", { exact: true })).toBeVisible();
	await removePasskey.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(removePasskey).toHaveCount(0);
	await closeToasts(page);

	// A provider that can't be disconnected says so.
	await rowAction(page, "Actions for GitHub", "Disconnect");
	const disconnect = page.getByRole("alertdialog", { name: "Disconnect GitHub?", exact: true });
	await disconnect.getByRole("button", { name: "Disconnect", exact: true }).click();
	await expect(page.getByText("Couldn't disconnect GitHub", { exact: true })).toBeVisible();
	await disconnect.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(disconnect).toHaveCount(0);
	await closeToasts(page);

	// Signing out other devices retries from its toast, and Escape closes the question.
	let otherSignOuts = 0;
	await page.route("**/api/auth/revoke-other-sessions", (route) => {
		otherSignOuts++;

		return route.fulfill({ status: 500, json: { message: "Synthetic outage" } });
	});
	await page.getByRole("button", { name: "Sign out of all other devices", exact: true }).click();
	const others = page.getByRole("alertdialog", { name: "Sign out of all other devices?" });
	await others.getByRole("button", { name: "Sign out other devices", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect.poll(() => otherSignOuts).toBe(2);
	await closeToasts(page);
	await others.getByRole("heading").click();
	await page.keyboard.press("Escape");
	await expect(others).toHaveCount(0);
});

/** Replaces the clipboard with one that records what the page copies, so copy buttons can be checked on every platform. */
async function recordClipboard(page: Page) {
	await page.addInitScript(() => {
		const copied: string[] = [];
		(window as unknown as { copied: string[] }).copied = copied;
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text), readText: async () => copied.at(-1) ?? "" } });
	});

	return () => page.evaluate(() => (window as unknown as { copied: string[] }).copied);
}

test("a new project walks its setup checklist from destination to test event, then alerts on its destination", async ({ page }) => {
	test.setTimeout(120_000);
	await ensureBrowserOwner(page);
	const copied = await recordClipboard(page);
	const headers = commandHeaders();
	const organization = await browserOrganization(page);
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: organization, name: "Setup workspace", slug: "setup-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Setup project", slug: "setup-project" } })).json();
	const base = "/projects/" + project.id;
	await failOnce(page, "**/api/v1/projects/" + project.id);
	await page.goto(base);
	await expect(page.getByRole("heading", { name: "Project unavailable", exact: true })).toBeVisible();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));

	// Step 1: the destination. The dialog offers a Crane for an app that isn't reachable from the internet.
	await page.getByRole("button", { name: "Add HTTP endpoint", exact: true }).click();
	const newDestination = page.getByRole("dialog", { name: "New destination", exact: true });
	await newDestination.getByRole("button", { name: "Connect a Crane", exact: true }).click();
	await expect(page).toHaveURL(new RegExp(base + "/targets/cranes/new$"));
	await page.goto(base);
	await page.getByRole("button", { name: "Add HTTP endpoint", exact: true }).click();
	// The first health check runs in the background; a failure to start it doesn't stop the setup.
	await failOnce(page, "**/api/v1/targets/*/check", "POST");
	await newDestination.getByRole("textbox", { name: "Your app's webhook URL", exact: true }).fill(process.env.PAB_TEST_HTTP_URL + "/delivery");
	await newDestination.getByRole("textbox", { name: "Name (optional)", exact: true }).fill("First app");
	await newDestination.getByRole("button", { name: "Create destination", exact: true }).click();
	// The route is next, so its dialog opens pointed at the new destination.
	const newRoute = page.getByRole("dialog", { name: "New route", exact: true });
	await expect(newRoute).toBeVisible();
	await newRoute.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(newRoute).toHaveCount(0);

	// Step 2: the route, created with a second destination made right in its dialog.
	await page.getByRole("button", { name: "Create route", exact: true }).click();
	await newRoute.getByRole("textbox", { name: "Name", exact: true }).fill("Orders");
	await chooseOption(newRoute.getByRole("button", { name: /Delivers to/ }), { value: "__new__" });
	await newRoute.getByRole("textbox", { name: "Your app's webhook URL", exact: true }).fill(process.env.PAB_TEST_HTTP_URL + "/orders");
	await newRoute.getByRole("textbox", { name: "Name (optional)", exact: true }).fill("Orders app");
	await newRoute.getByRole("button", { name: "Create route", exact: true }).click();
	await expect(page).toHaveURL(new RegExp(base + "/routes/[0-9a-f-]{36}"));
	const routeId = page.url().split("/routes/")[1]!.split(/[?#]/)[0]!;
	const ingressUrl = (await (await page.request.get("/api/v1/endpoints/" + routeId)).json()).ingressUrl as string;
	await page.goto(base);

	// Step 3: the test event. Each failure offers Try again; the curl command is copied.
	let tests = 0;
	await page.route(ingressUrl, (route) => {
		tests++;
		if (tests === 1) return route.fulfill({ status: 404, json: { error: "not published" } });
		if (tests === 2) return route.abort();

		return route.fulfill({ status: 202, json: {} });
	});
	let checks = 0;
	await page.route(new RegExp("/api/v1/projects/" + project.id + "/events\\?limit=1"), (route) => {
		checks++;

		return route.continue();
	});
	await page.getByRole("button", { name: "Send test event", exact: true }).click();
	await expect(page.getByText("The receiving URL answered HTTP 404", { exact: true })).toBeVisible();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText("Couldn't send the test event", { exact: true })).toBeVisible();
	await closeToasts(page);
	await page.getByRole("button", { name: "Send test event", exact: true }).click();
	await expect.poll(() => tests).toBe(3);
	await page.getByRole("button", { name: "Copy curl", exact: true }).click();
	await expect(page.getByText("curl command copied", { exact: true })).toBeVisible();
	expect((await copied()).at(-1)).toContain(ingressUrl);
	// While it waits for the first event, the checklist looks again every few seconds.
	const before = checks;
	await expect.poll(() => checks, { timeout: 15_000 }).toBeGreaterThan(before);
	await page.getByRole("button", { name: "Dismiss", exact: true }).click();
	await expect(page.getByRole("button", { name: "Copy curl", exact: true })).toHaveCount(0);

	// A route's destination without an active target, then one with a failing target, each raise one alert.
	let targetState: "off" | "failing" = "off";
	await page.route("**/api/v1/projects/" + project.id + "/target-groups", async (route) => {
		const response = await route.fetch();
		const groups = (await response.json()) as { name: string; targets: { enabled: boolean; health: object }[] }[];
		for (const group of groups)
			if (group.name === "Orders app")
				for (const target of group.targets) {
					if (targetState === "off") target.enabled = false;
					else
						target.health = {
							healthy: false,
							lastCheckedAt: new Date().toISOString(),
							lastStatus: 503,
							lastError: null,
						};
				}

		await route.fulfill({ response, json: groups });
	});
	// Without the route's detail the list still shows; only its receiving URL is missing.
	await failOnce(page, "**/api/v1/endpoints/" + routeId);
	await page.reload();
	await expect(page.getByText("Orders can't deliver: Orders app has no active targets", { exact: true })).toBeVisible();
	targetState = "failing";
	await page.reload();
	await expect(page.getByText("Priority 1 target is failing", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Dismiss", exact: true }).click();
	await expect(page.getByText("Priority 1 target is failing", { exact: true })).toHaveCount(0);
	await page.reload();
	await expect(page.getByRole("heading", { name: "Routes", exact: true })).toBeVisible();
	await expect(page.getByText("Priority 1 target is failing", { exact: true })).toHaveCount(0);

	// Renaming the project refreshes its header.
	await rowAction(page, "Actions for Setup project", "Rename");
	await page.getByRole("dialog").getByRole("textbox", { name: "Name", exact: true }).fill("Renamed setup");
	await page.getByRole("button", { name: "Save name", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Renamed setup", exact: true })).toBeVisible();
});

test("a route without a destination gets one, sends a test event, edits its routing and is renamed", async ({ page }) => {
	test.setTimeout(120_000);
	await ensureBrowserOwner(page);
	const copied = await recordClipboard(page);
	const seed = await seedRoute(page, "Overview");
	const headers = commandHeaders();
	const group = await (await page.request.post("/api/v1/projects/" + seed.project.id + "/target-groups", { headers, data: { name: "Production", mode: "single", target: { kind: "http", name: "Production app", deliveryUrl: process.env.PAB_TEST_HTTP_URL + "/delivery" } } })).json();
	expect(group.id).toBeTruthy();
	const ingressUrl = (await (await page.request.get("/api/v1/endpoints/" + seed.route.id)).json()).ingressUrl as string;
	// The route reads as one without a destination until one is chosen below.
	let withoutDestination = true;
	await page.route("**/api/v1/endpoints/" + seed.route.id, async (route) => {
		if (route.request().method() !== "GET" || !withoutDestination) return route.continue();
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), forwardGroupId: null, forwardGroupName: null } });
	});
	await page.goto("/projects/" + seed.project.id + "/routes/" + seed.route.id);

	// No destination: the alert and the delivery card both open the delivery settings.
	await expect(page.getByText("Overview route has no destination", { exact: true })).toBeVisible();
	const settings = page.getByRole("dialog", { name: "Delivery settings", exact: true });
	await page.getByRole("button", { name: "Choose destination", exact: true }).first().click();
	await expect(settings).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(settings).toHaveCount(0);
	await page.getByRole("button", { name: "Choose destination", exact: true }).last().click();
	await chooseOption(settings.getByRole("button", { name: /Delivers to/ }), { value: group.id });
	withoutDestination = false;
	await settings.getByRole("button", { name: "Save", exact: true }).click();
	await expect(page.getByText("Overview route delivers to Production", { exact: true })).toBeVisible();
	await closeToasts(page);
	await page.getByRole("button", { name: "Change destination", exact: true }).click();
	await settings.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(settings).toHaveCount(0);

	// Routing rules open from the delivery card and save from their dialog.
	const routing = page.getByRole("dialog", { name: "Routing for Production" });
	await page.getByRole("button", { name: "Add rule", exact: true }).click();
	await routing.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(routing).toHaveCount(0);
	await page.getByRole("button", { name: "Add rule", exact: true }).click();
	await routing.getByRole("button", { name: "Remove rule 1", exact: true }).click();
	await routing.getByRole("button", { name: "Save routing", exact: true }).click();
	await expect(page.getByText("Routing rules saved", { exact: true })).toBeVisible();
	await closeToasts(page);

	// The waiting card sends a test event; each failure offers Try again.
	let sends = 0;
	// The overview counts the delivery once the test event went through, as the worker would.
	await page.route(new RegExp("/api/v1/overview\\?endpointId=" + seed.route.id), async (route) => {
		const response = await route.fetch();
		const traffic = await response.json();
		if (sends >= 3) traffic.totals = { ...traffic.totals, deliveries: Math.max(1, traffic.totals.deliveries ?? 0), delivered: Math.max(1, traffic.totals.delivered ?? 0) };
		await route.fulfill({ response, json: traffic });
	});
	await page.route(ingressUrl, (route) => {
		sends++;
		if (sends === 1) return route.fulfill({ status: 503, json: {} });
		if (sends === 2) return route.abort();

		return route.continue();
	});
	await page.getByRole("button", { name: "Copy as curl", exact: true }).click();
	await expect(page.getByText("curl command copied", { exact: true })).toBeVisible();
	expect((await copied()).at(-1)).toContain(ingressUrl);
	await page.getByRole("button", { name: "Send test event", exact: true }).click();
	await toastAction(page, "The receiving URL answered HTTP 503").click();
	await toastAction(page, "Couldn't send the test event").click();
	await expect.poll(() => sends).toBe(3);
	// The first delivery while the page is open says so, with a way to the event.
	await expect(page.getByText("First event delivered", { exact: true })).toBeVisible({ timeout: 30_000 });
	await page.getByRole("button", { name: "View event", exact: true }).click();
	await expect(page).toHaveURL(/section=events/);
	await page.goto("/projects/" + seed.project.id + "/routes/" + seed.route.id);

	// With traffic, a phone shows one direction of the chart at a time.
	await page.setViewportSize({ width: 390, height: 900 });
	const direction = page.getByRole("radiogroup", { name: "Traffic direction" }).or(page.getByRole("group", { name: "Traffic direction" }));
	await direction
		.getByRole("button", { name: "Outgoing", exact: true })
		.or(direction.getByRole("radio", { name: "Outgoing", exact: true }))
		.click();
	await expect(page.getByRole("region", { name: "Outgoing attempts" })).toBeVisible();
	await expect(page.getByRole("region", { name: "Incoming requests" })).toBeHidden();
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.getByRole("button", { name: "Add rule", exact: true }).click();
	await routing.getByRole("button", { name: "Remove rule 1", exact: true }).click();
	await routing.getByRole("button", { name: "Save routing", exact: true }).click();
	await expect(page.getByText("Routing rules saved", { exact: true })).toBeVisible();
	await closeToasts(page);

	// Rename from the actions menu: Escape and Cancel keep the name, Rename route saves it.
	const more = "More actions for Overview route";
	const rename = page.getByRole("dialog", { name: "Rename route", exact: true });
	await rowAction(page, more, "Rename…");
	await page.keyboard.press("Escape");
	await expect(rename).toHaveCount(0);
	await rowAction(page, more, "Rename…");
	await rename.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(rename).toHaveCount(0);
	await rowAction(page, more, "Rename…");
	await rename.getByRole("textbox", { name: "Name", exact: true }).fill("Orders inbound");
	await rename.getByRole("button", { name: "Rename route", exact: true }).click();
	await expect(page.getByText("Renamed to Orders inbound", { exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Orders inbound", exact: true })).toBeVisible();
	await rowAction(page, "More actions for Orders inbound", "Delivery settings…");
	await expect(settings).toBeVisible();
	await page.keyboard.press("Escape");

	// Without access to the destinations, the delivery card still names and links the destination.
	await failOnce(page, "**/api/v1/projects/" + seed.project.id + "/target-groups");
	await page.reload();
	await expect(page.getByRole("link", { name: /Production/ }).first()).toBeVisible();
	// The overview keeps polling through the mocked handlers, so drop them before the page closes.
	await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("destinations explain failing targets, test and check them with retries and open links to a target or Crane", async ({ page }) => {
	test.setTimeout(120_000);
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Delivery");
	const targetsPage = "/projects/" + seed.project.id + "/targets";
	const headers = commandHeaders();
	const empty = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: seed.workspace.id, name: "Empty project", slug: "empty-project" } })).json();
	await page.goto("/projects/" + empty.id + "/targets");

	// An empty project starts from its empty state; the Crane path opens a destination form first.
	await page.getByRole("button", { name: "Add HTTP endpoint", exact: true }).click();
	const newDestination = page.getByRole("dialog", { name: "New destination", exact: true });
	await newDestination.getByRole("button", { name: "Connect a Crane", exact: true }).click();
	// The Crane path names the destination and picks its strategy before the Crane target is added.
	await expect(newDestination.getByRole("radiogroup", { name: "Strategy" })).toBeVisible();
	await expect(newDestination.getByRole("textbox", { name: "Your app's webhook URL", exact: true })).toHaveCount(0);
	await newDestination.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	// A new destination that no route uses yet offers to create one.
	await page.getByRole("button", { name: "Add HTTP endpoint", exact: true }).click();
	await newDestination.getByRole("textbox", { name: "Your app's webhook URL", exact: true }).fill(process.env.PAB_TEST_HTTP_URL + "/spare");
	await newDestination.getByRole("textbox", { name: "Name (optional)", exact: true }).fill("Spare");
	await newDestination.getByRole("button", { name: "Create destination", exact: true }).click();
	await expect(page.getByText("Spare is ready", { exact: true })).toBeVisible();
	await toastAction(page, "Spare is ready", "Create route").click();
	// The project opens with the New route dialog, pointed at that destination and named after it.
	const newRoute = page.getByRole("dialog", { name: "New route", exact: true });
	await expect(newRoute.getByRole("button", { name: /Delivers to/ })).toContainText("Spare");
	await expect(newRoute.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Spare");
	await expect(page).toHaveURL(new RegExp("/projects/" + empty.id + "$"));
	await newRoute.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(newRoute).toHaveCount(0);

	// With the project already open, the command menu opens the same dialogs, every time.
	for (const name of ["New route", "New route", "New destination"]) {
		await page.keyboard.press("ControlOrMeta+k");
		const command = page.getByRole("dialog", { name: "Search pages and resources", exact: true });
		await command.getByRole("searchbox", { name: "Search pages and resources", exact: true }).fill(name);
		await command.getByRole("menuitem").filter({ hasText: name }).first().click();
		const dialog = page.getByRole("dialog", { name, exact: true });
		await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
		await expect(dialog).toHaveCount(0);
	}

	// Production fails over from a failing primary to a healthy backup; Laptop has a Crane that dropped.
	const production = await (await page.request.post("/api/v1/projects/" + seed.project.id + "/target-groups", { headers, data: { name: "Production", mode: "single" } })).json();

	const add = async (group: string, data: object) => {
		const response = await page.request.post("/api/v1/target-groups/" + group + "/targets", { headers, data });
		expect(response.status()).toBe(200);

		return (await response.json()) as { id: string };
	};

	const primary = await add(production.id, { name: "Primary app", deliveryUrl: process.env.PAB_TEST_HTTP_URL + "/delivery", position: 1 });
	await add(production.id, { name: "Backup app", deliveryUrl: process.env.PAB_TEST_HTTP_URL + "/backup", position: 2 });
	const laptop = await (await page.request.post("/api/v1/projects/" + seed.project.id + "/target-groups", { headers, data: { name: "Laptop", mode: "broadcast" } })).json();
	const office = await add(laptop.id, { kind: "crane", name: "Office laptop", position: 1 });
	const detail = await (await page.request.get("/api/v1/endpoints/" + seed.route.id)).json();
	expect((await page.request.patch("/api/v1/endpoints/" + seed.route.id, { headers: { ...headers, "if-match": '"' + detail.version + '"' }, data: { groupId: production.id } })).status()).toBe(200);
	const checkedAt = new Date().toISOString();
	await page.route("**/api/v1/projects/" + seed.project.id + "/target-groups", async (route) => {
		const response = await route.fetch();
		const groups = (await response.json()) as { targets: { name: string; health: object; crane?: object }[] }[];
		for (const target of groups.flatMap((group) => group.targets)) {
			if (target.name === "Primary app")
				target.health = {
					healthy: false,
					lastCheckedAt: checkedAt,
					lastStatus: 503,
					lastError: null,
				};
			if (target.name === "Backup app")
				target.health = {
					healthy: true,
					lastCheckedAt: checkedAt,
					lastStatus: 200,
					lastError: null,
				};
			if (target.name === "Office laptop") target.crane = { ...target.crane, state: "disconnected", lastSeenAt: checkedAt };
		}

		await route.fulfill({ response, json: groups });
	});
	await page.goto(targetsPage);
	await expect(page.getByText("Primary app is failing, so events go to Backup app until it recovers.", { exact: true })).toBeVisible();
	await expect(page.getByText(/^Office laptop is .+\. Its copies are retried for up to/)).toBeVisible();

	// The failing HTTP target's fix opens its editor, where the health check can move to its own URL.
	await page.getByRole("button", { name: "Edit target", exact: true }).click();
	const editor = page.getByRole("dialog", { name: "Edit target", exact: true });
	await expect(editor.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Primary app");
	await editor.getByRole("button", { name: "Health check and timeouts", exact: true }).click();
	await chooseOption(editor.getByRole("button", { name: /Health check$/ }), { value: "custom" });
	await editor.getByRole("textbox", { name: "Health check URL", exact: true }).fill(process.env.PAB_TEST_HTTP_URL + "/health");
	await editor.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(editor).toHaveCount(0);

	// The dropped Crane offers Reconnect and Connect; a failed connection retries from its toast.
	let connects = 0;
	await page.route("**/api/v1/projects/" + seed.project.id + "/crane-credentials", (route) => {
		if (route.request().method() !== "POST") return route.continue();
		connects++;

		return route.fulfill({ status: 503, json: outage });
	});
	await page.getByRole("button", { name: "Reconnect", exact: true }).click();
	const connect = page.getByRole("dialog", { name: /Connect Office laptop/ });
	await connect.getByRole("textbox", { name: /name/i }).fill("");
	await connect.getByRole("textbox", { name: /name/i }).fill("Desk");
	await connect.getByRole("button", { name: "Create token", exact: true }).click();
	await toastAction(page, "Couldn't connect Office laptop").click();
	await expect.poll(() => connects).toBe(2);
	await closeToasts(page);
	await connect.getByRole("button", { name: "Cancel", exact: true }).click();
	await page.getByRole("button", { name: "Connect", exact: true }).first().click();
	await connect.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(connect).toHaveCount(0);

	const act = async (subject: string, item: RegExp) => {
		await page.getByRole("button", { name: "Actions for " + subject, exact: true }).click();
		await page
			.getByRole("menu", { name: "Actions for " + subject, exact: true })
			.getByRole("menuitem", { name: item })
			.click();
	};

	// A test event: no answer, a failing answer and an outage each offer Try again, then it arrives.
	const answers = [
		{
			json: {
				delivered: false,
				status: null,
				durationMs: 15000,
				error: "timeout",
			},
		},
		{ json: { delivered: false, status: 500, durationMs: 20 } },
		{ status: 503, json: outage },
		{ json: { delivered: true, status: 200, durationMs: 12 } },
	];
	await page.route("**/api/v1/targets/" + primary.id + "/test", (route) => route.fulfill(answers.shift()!));
	await act("Primary app", /^Send test event/);
	await toastAction(page, "Primary app didn't answer").click();
	await toastAction(page, "Primary app answered HTTP 500").click();
	await toastAction(page, "Couldn't send the test event").click();
	await expect(page.getByText("Primary app answered HTTP 200", { exact: true })).toBeVisible();
	await closeToasts(page);

	// A failed health check and a failed switch each retry from their toast.
	let checks = 0;
	await page.route("**/api/v1/targets/" + primary.id + "/check", (route) => (++checks === 1 ? route.fulfill({ status: 503, json: outage }) : route.continue()));
	await act("Primary app", /^Check health now/);
	await toastAction(page, "Couldn't run the health check").click();
	await expect.poll(() => checks).toBe(2);
	await closeToasts(page);
	let switches = 0;
	await page.route("**/api/v1/targets/" + primary.id, (route) => (route.request().method() === "PATCH" && ++switches === 1 ? route.fulfill({ status: 503, json: outage }) : route.continue()));
	await act("Primary app", /^Turn off/);
	await toastAction(page, "Couldn't change Primary app").click();
	await toastAction(page, "Primary app turned off", "Undo").click();
	await closeToasts(page);

	// Removing the only healthy target names the state of the one left.
	await act("Backup app", /^Remove target/);
	const removal = page.getByRole("alertdialog", { name: "Remove Backup app?", exact: true });
	await expect(removal).toContainText("It's the only healthy target. The other one, Primary app, is failing");
	await removal.getByRole("button", { name: "Cancel", exact: true }).click();
	// A destination a route started using meanwhile can't be deleted, and the toast says why.
	await page.route("**/api/v1/target-groups/" + laptop.id, (route) => (route.request().method() === "DELETE" ? route.fulfill({ status: 409, json: { error: { code: "group_in_use", message: "In use", correlationId: "fixture" } } }) : route.continue()));
	await page.getByRole("button", { name: "Actions for Laptop", exact: true }).click();
	await page.getByRole("menuitem", { name: /^Delete/ }).click();
	const deletion = page.getByRole("alertdialog", { name: "Delete Laptop?", exact: true });
	await deletion.getByRole("button", { name: "Delete destination", exact: true }).click();
	await expect(page.getByText("A route still sends events to this destination. Point that route at another destination first.", { exact: true })).toBeVisible();
	await deletion.getByRole("button", { name: "Cancel", exact: true }).click();
	await closeToasts(page);
	// Routing rules open for the destination with the routes that use it.
	await page.getByRole("region", { name: "Routing rules for Production" }).getByRole("button", { name: "Add rule", exact: true }).click();
	await page.getByRole("dialog", { name: "Routing for Production" }).getByRole("button", { name: "Cancel", exact: true }).click();

	// Links open a target's editor, a Crane's connection, or highlight a destination's card.
	await page.goto(targetsPage + "?target=" + primary.id);
	await expect(editor.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Primary app");
	await page.goto(targetsPage + "?crane=" + office.id);
	await expect(connect).toBeVisible();
	await page.goto("/projects/" + seed.project.id);
	await page.goto(targetsPage + "#destination-" + laptop.id);
	const card = page.locator("#destination-" + laptop.id);
	await expect(card).toHaveClass(/ring-2/);
	await expect(card).not.toHaveClass(/ring-2/, { timeout: 5000 });
});

test("a held event resumes with retry, then its grouped attempts filter, page and show the delivery request", async ({ page }) => {
	test.setTimeout(90_000);
	const demo = await seedDemo(page);
	const copied = await recordClipboard(page);
	const events = await (await page.request.get("/api/v1/events?endpointId=" + demo.route.id)).json();
	const id = events.items[0].id as string;
	// Live updates would reload the event at random moments; the steps below reload it on purpose.
	await page.route(/\/api\/v1\/changes/, (route) => route.abort());
	let held = true;
	const started = Date.now() - 3600_000;

	const attemptId = (index: number) => "00000000-0000-4000-8000-0000000c000" + index;

	await page.route(new RegExp("/api/v1/events/" + id + "$"), async (route) => {
		const response = await route.fetch();
		const detail = await response.json();
		const execution = detail.executions[0];
		execution.state = held ? "queued" : "retry_wait";
		detail.routePaused = held;
		detail.nextAttemptAt = new Date(Date.now() + 600_000).toISOString();
		// Five failed attempts in a row, newest first, all to one target: they show as one group.
		detail.attempts = [0, 1, 2, 3, 4].map((index) => ({
			id: attemptId(index),
			execution_id: execution.id,
			operation_id: "deliver",
			target_name: "Fixture app",
			target_kind: "http",
			role: "primary",
			status_code: 500,
			network_error: null,
			started_at: new Date(started + (5 - index) * 60_000).toISOString(),
			ended_at: new Date(started + (5 - index) * 60_000 + 40).toISOString(),
			duration_ms: 40,
		}));
		detail.deliveryTargets = [
			{
				execution_id: execution.id,
				target_id: "00000000-0000-4000-8000-0000000d0001",
				target_name: "Fixture app",
				target_kind: "http",
				state: "retry_wait",
				attempts: 5,
				last_status: 500,
				last_error: null,
				final_reason: null,
			},
		];
		await route.fulfill({ response, json: detail });
	});
	let attemptLoads = 0;
	await page.route("**/api/v1/delivery-attempts/*", (route) => {
		// The first attempt detail fails to load; the next one opens.
		if (++attemptLoads === 1) return route.fulfill({ status: 503, json: outage });
		const attempt = route.request().url().split("/").pop();

		return route.fulfill({
			json: {
				id: attempt,
				operationId: "deliver",
				status: 500,
				networkError: null,
				durationMs: 40,
				responseBody: Buffer.from("upstream failed").toString("base64"),
				targetId: "00000000-0000-4000-8000-0000000d0001",
				url: "https://app.example.test/hooks",
				request: {
					method: "POST",
					contentType: "application/json",
					headers: { authorization: "Bearer fixture-secret", "content-type": "application/json" },
					body: Buffer.from('{"order":42}').toString("base64"),
				},
			},
		});
	});
	let resumes = 0;
	await page.route("**/api/v1/endpoints/" + demo.route.id + "/resume", (route) => {
		if (++resumes === 1) return route.fulfill({ status: 503, json: outage });
		held = false;

		return route.fulfill({ json: {} });
	});
	await page.goto("/events?event=" + id);
	const inspector = page.getByRole("region", { name: "Event", exact: true });
	await expect(inspector.getByText(/is paused$/)).toBeVisible();
	await inspector.getByRole("button", { name: "Resume delivery", exact: true }).click();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText("Delivery resumed", { exact: true })).toBeVisible();
	await closeToasts(page);
	await expect(inspector.getByText(/^Retrying: /)).toBeVisible();
	await inspector.getByRole("button", { name: "View attempts", exact: true }).click();

	const attempts = inspector.getByRole("list", { name: "Delivery attempts", exact: true });
	await expect(inspector.getByRole("list", { name: "Targets", exact: true })).toContainText("Fixture app");
	await attempts.getByRole("button", { name: "Show 2 earlier attempts", exact: true }).click();
	await expect(attempts.locator("button[aria-pressed]")).toHaveCount(5);
	const group = attempts.getByRole("button", { expanded: true });
	await group.click();
	await expect(attempts.getByRole("button", { expanded: false })).toBeVisible();
	await attempts.getByRole("button", { expanded: false }).click();
	await inspector.getByRole("tab", { name: /^Failed/ }).click();
	await inspector.getByRole("tab", { name: /^All/ }).click();

	const selected = inspector.getByRole("region", { name: "Selected delivery attempt", exact: true });
	await expect(selected).toContainText("Attempt 5");
	await selected.getByRole("button", { name: "Previous attempt", exact: true }).click();
	await expect(selected).toContainText("Attempt 4");
	await expect(selected.getByLabel("Delivery response body", { exact: true })).toContainText("upstream failed");
	await selected.getByRole("button", { name: "Next attempt", exact: true }).click();
	await selected.getByRole("button", { name: "Previous attempt", exact: true }).click();
	await selected.getByRole("tab", { name: "Request", exact: true }).click();
	const headersList = selected.getByLabel("Delivery request headers", { exact: true });
	await expect(headersList).not.toContainText("fixture-secret");
	await selected.getByRole("button", { name: "Show authorization", exact: true }).click();
	await expect(headersList).toContainText("Bearer fixture-secret");
	await selected.getByRole("button", { name: "Copy authorization", exact: true }).click();
	await expect(page.getByText("authorization copied", { exact: true })).toBeVisible();
	await selected.getByRole("button", { name: "Copy", exact: true }).click();
	await expect(page.getByText("Delivery request body copied", { exact: true })).toBeVisible();
	expect(await copied()).toEqual(["Bearer fixture-secret", '{"order":42}']);
});

test("a project without an app gets its first event through with the built-in test receiver", async ({ page }) => {
	test.setTimeout(120_000);
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Receiver workspace", slug: "receiver-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Receiver project", slug: "receiver-project" } })).json();
	await page.goto("/projects/" + project.id);
	const receiver = new URL(page.url()).origin + "/api/test-receiver";

	// The address answers everything with 200 and reflects nothing.
	for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
		const answer = await page.request.fetch(receiver, { method, ...(method === "GET" ? {} : { data: "synthetic-marker" }) });
		expect(answer.status()).toBe(200);
		expect(await answer.text()).toBe("Received by the Payload Bay test receiver. Nothing was kept.");
	}

	// First setup offers it as its own choice; the name leaves with the address and a typed one stays.
	await page.getByRole("button", { name: "Use a test receiver", exact: true }).click();
	const destination = page.getByRole("dialog", { name: "New destination", exact: true });
	const url = destination.getByRole("textbox", { name: "Your app's webhook URL", exact: true });
	const name = destination.getByRole("textbox", { name: "Name (optional)", exact: true });
	await expect(url).toHaveValue(receiver);
	await expect(name).toHaveValue("Test receiver");
	await expect(destination).toContainText("For testing only");
	await url.fill("https://app.example.test/hook");
	await expect(name).toHaveValue("");
	await name.fill("Production");
	await destination.getByRole("button", { name: "Use a test receiver", exact: true }).click();
	await expect(url).toHaveValue(receiver);
	await expect(name).toHaveValue("Production");
	await destination.getByRole("button", { name: "Create destination", exact: true }).click();
	const newRoute = page.getByRole("dialog", { name: "New route", exact: true });
	await newRoute.getByRole("textbox", { name: "Name", exact: true }).fill("Orders");
	await newRoute.getByRole("button", { name: "Create route", exact: true }).click();
	await expect(page).toHaveURL(/\/routes\/[0-9a-f-]{36}/);
	await expect(page.getByText("Test only", { exact: true })).toBeVisible();

	// Sending to it goes the same way as to any target. The worker's deliveries are covered in the forwarding suite.
	const destinations = await (await page.request.get("/api/v1/projects/" + project.id + "/target-groups")).json();
	const [receiverTarget] = destinations[0].targets as { id: string; deliveryUrl: string }[];
	expect(receiverTarget!.deliveryUrl).toBe(receiver);
	const sent = await page.request.post("/api/v1/targets/" + receiverTarget!.id + "/test", { headers });
	expect(await sent.json()).toMatchObject({ status: 200 });

	// The label stays on the destination, on phones too, whatever the target is called. Adding a target offers it as well.
	for (const width of [1440, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/projects/" + project.id + "/targets");
		await expect(page.getByText("Test only", { exact: true }).locator("visible=true")).toHaveCount(1);
		// The labels wrap under the name on a phone instead of cutting it off.
		const label = page.getByText("Production", { exact: true }).locator("visible=true").last();
		expect(await label.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
		await page.screenshot({ path: test.info().outputPath("test-receiver-" + width + ".png"), animations: "disabled" });
		await page.getByRole("button", { name: "Add target", exact: true }).first().click();
		const target = page.getByRole("dialog", { name: "Add target", exact: true });
		await target.getByRole("button", { name: "Use a test receiver", exact: true }).click();
		await expect(target.getByRole("textbox", { name: "Delivery URL", exact: true })).toHaveValue(receiver);
		await expect(target.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Test receiver");
		await page.screenshot({ path: test.info().outputPath("test-receiver-target-" + width + ".png"), animations: "disabled" });
		await target.getByRole("button", { name: "Cancel", exact: true }).click();
	}
});

test("unknown addresses show the not found page in the dashboard, while API and ingress addresses stay as they are", async ({ page }) => {
	await ensureBrowserOwner(page);
	const seed = await seedRoute(page, "Unknown");

	for (const width of [1440, 390]) {
		await page.setViewportSize({ width, height: 900 });
		const response = await page.goto("/projects/" + seed.project.id + "/nowhere");
		expect(response?.status()).toBe(404);
		// The dashboard frame arrives around the message, with the project's own navigation.
		await expect(page.getByRole("link", { name: "Back to overview", exact: true })).toBeVisible();
		await expect(page.getByRole("heading", { name: "This bay is empty", exact: true })).toBeVisible();
		await expect(page.getByRole("navigation", { name: "Breadcrumbs", exact: true })).toContainText("Unknown project");
		if (width === 1440) await expect(page.getByRole("link", { name: "Destinations", exact: true })).toBeVisible();
		await page.screenshot({ path: test.info().outputPath("not-found-" + width + ".png"), animations: "disabled" });
	}

	await page.getByRole("link", { name: "Back to overview", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();

	// Programs keep their answers: no dashboard, no redirect, the same status for every method.
	for (const address of ["/api/nowhere", "/api/v1/nowhere", "/ingress", "/ingress/a/b"]) {
		for (const method of ["GET", "POST", "DELETE"]) expect((await page.request.fetch(address, { method, maxRedirects: 0 })).status(), method + " " + address).toBe(404);
		// Leave the page before, so none of its own requests count.
		await page.goto("about:blank");
		const loaded: string[] = [];

		const record = (request: { url(): string }) => void loaded.push(new URL(request.url()).pathname);

		page.on("request", record);
		await page.goto(address);
		await expect(page.getByRole("link", { name: "Go to Payload Bay", exact: true })).toBeVisible();
		await page.waitForLoadState("networkidle");
		page.off("request", record);
		expect(loaded.filter((path) => path.startsWith("/api/v1/") && path !== address)).toEqual([]);
	}

	expect((await page.request.post("/ingress/unknown-key", { data: "{}" })).status()).toBe(404);

	// Signed out, the plain page stays: no frame and no detour to sign-in.
	await page.context().clearCookies();
	const signedOut = await page.goto("/projects/" + seed.project.id + "/nowhere");
	expect(signedOut?.status()).toBe(404);
	await page.waitForLoadState("networkidle");
	await expect(page.getByRole("link", { name: "Go to Payload Bay", exact: true })).toBeVisible();
	await expect(page.getByRole("navigation")).toHaveCount(0);
	await expect(page).toHaveURL(/\/nowhere$/);
});

test("the API takes no route code, and helper imports, message tests and chat URL checks answer through it", async ({ page }) => {
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const missing = "00000000-0000-4000-8000-0000000000f2";
	const { project, route } = await seedRoute(page, "Api paths");

	// Routes are built as flows: the API takes no route code, and a route publishes only with a saved flow.
	expect((await page.request.post("/api/v1/endpoints/" + route.id + "/test", { headers, data: {} })).status()).toBe(404);
	expect((await page.request.get("/api/v1/endpoints/" + route.id + "/tests")).status()).toBe(404);
	const draft = await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/ingress")).json();
	const coded = await page.request.patch("/api/v1/endpoints/" + route.id + "/drafts/ingress", { headers: { ...headers, "if-match": `"${draft.version}"` }, data: { body: "return ctx.complete();" } });
	expect(coded.status()).toBe(400);
	const unsaved = await createRoute(page, project.id, { name: "Unsaved flow", slug: "unsaved-flow" }, headers);
	const refused = await page.request.post("/api/v1/endpoints/" + unsaved.id + "/publications", { headers, data: { expectedVersion: unsaved.config_version, draftVersions: { ingress: 1, processing: 1 } } });
	expect(refused.status()).toBe(422);
	expect((await refused.json()).error.code).toBe("flow_required");

	// A shared helper is prepared for import into a body that does not have it yet.
	const helper = await (await page.request.post("/api/v1/shared-code", { headers, data: { scope: { type: "project", id: project.id }, name: "Greeting", source: 'export function greet(){return "hi";}' } })).json();
	const imported = await page.request.post("/api/v1/shared-code/" + helper.id + "/import", { headers, data: { scope: { type: "project", id: project.id }, body: "export const x = 1;", exports: ["greet"] } });
	expect(imported.status()).toBe(200);
	expect((await imported.json()).body).toContain("greet");
	expect((await page.request.post("/api/v1/shared-code/" + missing + "/import", { headers, data: { scope: { type: "project", id: project.id }, body: "", exports: ["greet"] } })).status()).toBe(404);

	// Chat URLs are checked before saving; only Discord can be asked without posting, so others are left unchecked.
	const check = "/api/v1/projects/" + project.id + "/alert-channels/check";
	const wrong = await (await page.request.post(check, { headers, data: { preset: "slack", url: "https://example.com/not-slack" } })).json();
	expect(wrong).toMatchObject({ state: "failed", name: null });
	expect(wrong.message).toBeTruthy();
	expect(await (await page.request.post(check, { headers, data: { preset: "slack", url: "https://hooks.slack.com/services/T000/B000/fixture" } })).json()).toEqual({ state: "unchecked", name: null, message: null });

	// A test message needs a connection the project still has.
	const message = await page.request.post("/api/v1/endpoints/" + route.id + "/flow/message-test", { headers, data: { connection: missing, text: "Hello" } });
	expect(message.status()).toBe(409);
	expect((await message.json()).error.code).toBe("connection_unavailable");
	expect((await page.request.post("/api/v1/endpoints/" + route.id + "/flow/message-test", { headers, data: { connection: missing, text: " " } })).status()).toBe(400);
});
