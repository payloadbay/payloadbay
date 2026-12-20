import { test, expect, settledClick } from "../helpers/browser-test.ts";
import type { Page } from "@playwright/test";
import { browserOrganization, commandHeaders, createRoute, ensureBrowserOwner } from "../helpers/browser-auth.ts";
import { resetBrowserData } from "../helpers/browser-data.ts";
import { chooseOption } from "../helpers/select-option.ts";

test.beforeEach(resetBrowserData);

async function seedProject(page: Page) {
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Targets workspace", slug: "targets-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Targets project", slug: "targets-project" } })).json();

	return project.id as string;
}

async function seedGroup(page: Page, projectId: string, mode: "single" | "broadcast" = "single") {
	const headers = commandHeaders();
	const group = await (await page.request.post("/api/v1/projects/" + projectId + "/target-groups", { headers, data: { name: "Production", mode } })).json();
	const http = await page.request.post("/api/v1/target-groups/" + group.id + "/targets", {
		headers,
		data: {
			name: "Primary app",
			deliveryUrl: process.env.PAB_TEST_HTTP_URL + "/delivery",
			healthUrl: process.env.PAB_TEST_HTTP_URL + "/health",
			position: 1,
		},
	});
	expect(http.status()).toBe(200);
	const crane = await page.request.post("/api/v1/target-groups/" + group.id + "/targets", { headers, data: { kind: "crane", name: "Office laptop", position: 2 } });
	expect(crane.status()).toBe(200);

	return { groupId: group.id as string, httpId: (await http.json()).id as string, craneId: (await crane.json()).id as string };
}

async function chooseAction(page: Page, subject: string, item: RegExp) {
	await page.getByRole("button", { name: "Actions for " + subject, exact: true }).click();
	await page
		.getByRole("menu", { name: "Actions for " + subject, exact: true })
		.getByRole("menuitem", { name: item })
		.click();
}

async function revealedToken(page: Page, name: string) {
	const label = await page
		.getByRole("dialog", { name: "Connect " + name, exact: true })
		.locator('[aria-label^="Crane token: "]')
		.getAttribute("aria-label");

	return label!.slice("Crane token: ".length);
}

async function closeToken(page: Page, name: string) {
	const dialog = page.getByRole("dialog", { name: "Connect " + name, exact: true });
	await dialog.getByRole("button", { name: "I saved this Crane token", exact: true }).click();
	await expect(dialog).toHaveCount(0);
}

test("DT01 target groups list their targets in priority order with kind, state and mode", async ({ page }) => {
	const projectId = await seedProject(page);
	await page.goto("/projects/" + projectId + "/targets");
	await expect(page.getByRole("heading", { name: "Destinations", level: 1 })).toBeVisible();
	await expect(page.getByText("No destinations yet")).toBeVisible();
	await expect(page.getByRole("navigation", { name: "Breadcrumbs" }).getByText("Destinations")).toBeVisible();

	await seedGroup(page, projectId);
	await page.reload();
	await expect(page.getByRole("heading", { name: "Production", level: 2 })).toBeVisible();
	await expect(page.getByText("Failover", { exact: true }).first()).toBeVisible();
	await expect(page.getByText(/^Gives up after /).first()).toBeVisible();
	const grid = page.getByRole("grid", { name: "Targets in Production" });
	const rows = grid.getByRole("row");
	await expect(rows.nth(1)).toContainText("Primary app");
	await expect(rows.nth(1)).toContainText("HTTP");
	await expect(rows.nth(1)).toContainText("Not checked yet");
	await expect(rows.nth(2)).toContainText("Office laptop");
	await expect(rows.nth(2)).toContainText("Crane");
	await expect(rows.nth(2)).toContainText("Not connected yet");
	await expect(rows.nth(2)).toContainText("n/a");
	await expect(page.getByText(/^Not used by a route/)).toBeVisible();

	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.getByRole("button", { name: "New destination" })).toBeVisible();
	await expect(page.getByRole("list", { name: "Targets in Production" }).getByRole("listitem")).toHaveCount(2);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("DT02 a broadcast group with an HTTP target and a Crane target is created from the dashboard", async ({ page, context }) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	const projectId = await seedProject(page);
	await page.goto("/projects/" + projectId + "/targets");

	await page.getByRole("button", { name: "New destination" }).first().click();
	const groupDialog = page.getByRole("dialog", { name: "New destination" });
	// One dialog creates the destination with its first HTTP target; the strategy waits under More options.
	await groupDialog.getByLabel("Your app's webhook URL", { exact: true }).fill(process.env.PAB_TEST_HTTP_URL + "/delivery");
	await groupDialog.getByLabel("Name (optional)", { exact: true }).fill("Everywhere");
	await groupDialog.getByRole("button", { name: "More options" }).click();
	await expect(groupDialog.getByRole("radio", { name: /^Failover/ })).toBeChecked();
	await groupDialog.getByText("Send to all", { exact: true }).click();
	await expect(groupDialog.getByRole("radio", { name: /^Send to all/ })).toBeChecked();
	await groupDialog.getByRole("button", { name: "Create destination" }).click();
	await expect(page.getByRole("heading", { name: "Everywhere", level: 2 })).toBeVisible();
	await expect(page.getByText("Send to all", { exact: true }).first()).toBeVisible();

	await page.getByRole("button", { name: "Add target" }).first().click();
	const http = page.getByRole("dialog", { name: "Add target" });
	await http.getByLabel("Name", { exact: true }).fill("Web app");
	await http.getByRole("textbox", { name: "Delivery URL" }).fill(process.env.PAB_TEST_HTTP_URL + "/delivery");
	await chooseOption(http.getByRole("button", { name: /Authentication/ }), { label: "Bearer token" });
	await http.getByLabel("Token", { exact: true }).fill("secret-value");
	await http.getByRole("button", { name: "Add target", exact: true }).click();
	await expect(http).toHaveCount(0);
	const grid = page.getByRole("grid", { name: "Targets in Everywhere" });
	await expect(grid.getByRole("row", { name: /Web app/ })).toBeVisible();

	await page.getByRole("button", { name: "Add target" }).first().click();
	const crane = page.getByRole("dialog", { name: "Add target" });
	await crane.getByText("Crane", { exact: true }).click();
	await expect(crane.getByRole("radio", { name: /^Crane/ })).toBeChecked();
	await expect(crane.getByRole("textbox", { name: "Delivery URL" })).toHaveCount(0);
	await crane.getByLabel("Name", { exact: true }).fill("Laptop");
	await crane.getByLabel("Local URL").fill("http://127.0.0.1:3000/webhooks");
	await expect(crane.getByLabel("Crane name")).toHaveValue("My laptop");
	await crane.getByRole("button", { name: "Add and get token" }).click();

	const token = page.getByRole("dialog", { name: "Connect My laptop" });
	const value = await revealedToken(page, "My laptop");
	expect(value).toMatch(/^pabc_[a-f0-9]{64}$/);
	await token.getByRole("button", { name: /^Copy crane token$/i }).click();
	await expect(page.getByText(/^Crane token copied$/i)).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value);
	await expect(token).toContainText("brew install payloadbay/tap/crane");
	await expect(token).not.toContainText("PAYLOADBAY_URL=http://localhost");
	await expect(token.getByText("Waiting for the Crane to connect…")).toBeVisible();
	await expect(token.getByRole("link", { name: "Crane guide" })).toHaveAttribute("href", /docs\/crane\/README\.md/);
	await closeToken(page, "My laptop");
	await expect(grid.getByRole("row", { name: /Laptop/ })).toContainText("Not connected yet");
	await expect(page.getByRole("grid", { name: "Cranes" }).getByRole("row", { name: /My laptop/ })).toBeVisible();
	await expect(page.getByText(value)).toHaveCount(0);

	// The Crane's page replaces the token: the old one stops, the targets stay.
	await chooseAction(page, "Laptop", /^Open Crane/);
	await expect(page.getByRole("heading", { name: "My laptop", level: 1 })).toBeVisible();
	await expect(page.getByRole("grid", { name: "Targets served by My laptop" }).getByRole("row", { name: /Laptop/ })).toBeVisible();
	await chooseAction(page, "My laptop", /^Replace token/);
	await page.getByRole("alertdialog", { name: "Replace the token of My laptop?" }).getByRole("button", { name: "Replace token" }).click();
	const rotatedDialog = page.getByRole("dialog", { name: "New token for My laptop" });
	const rotated = (await rotatedDialog.locator('[aria-label^="Crane token: "]').getAttribute("aria-label"))!.slice("Crane token: ".length);
	expect(rotated).toMatch(/^pabc_/);
	expect(rotated).not.toBe(value);
	await rotatedDialog.getByRole("button", { name: "I saved this Crane token", exact: true }).click();
	await expect(page.getByRole("heading", { name: "My laptop", level: 1 })).toBeVisible();
	const cranes = (await (await page.request.get("/api/v1/projects/" + projectId + "/crane-credentials")).json()).credentials;
	expect(cranes).toHaveLength(1);
	expect(cranes[0]).toMatchObject({ name: "My laptop", state: "never_connected" });
	await page.goto("/projects/" + projectId + "/targets");

	await chooseAction(page, "Laptop", /^Edit target/);
	const edit = page.getByRole("dialog", { name: "Edit target" });
	await expect(edit.getByLabel("Local URL")).toHaveValue("http://127.0.0.1:3000/webhooks");
	await edit.getByLabel("Local URL").fill("http://receiver:9000/a");
	await edit.getByRole("button", { name: "Save target" }).click();
	await expect(edit).toHaveCount(0);

	const groups = await (await page.request.get("/api/v1/projects/" + projectId + "/target-groups")).json();
	expect(groups[0].mode).toBe("broadcast");
	expect(groups[0].targets).toHaveLength(3);
	expect(groups[0].targets).toMatchObject([
		{ name: "Everywhere", kind: "http", hasDeliveryHeaders: false },
		{ name: "Web app", kind: "http", hasDeliveryHeaders: true },
		{
			name: "Laptop",
			kind: "crane",
			deliveryUrl: "http://receiver:9000/a",
			hasDeliveryHeaders: false,
		},
	]);
});

test("DT03 groups and targets are edited, headers stay hidden and duplicate names show on the field", async ({ page }) => {
	const projectId = await seedProject(page);
	await seedGroup(page, projectId);
	await page.goto("/projects/" + projectId + "/targets");

	await chooseAction(page, "Production", /^Edit destination/);
	const group = page.getByRole("dialog", { name: "Edit destination" });
	await group.getByLabel("Name", { exact: true }).fill("Staging");
	await group.getByText("Send to all", { exact: true }).click();
	await expect(group.getByRole("radio", { name: /^Send to all/ })).toBeChecked();
	await chooseOption(group.getByRole("button", { name: /Give up after unit/ }), { label: "hour" });
	await group.getByRole("textbox", { name: "Give up after" }).fill("48");
	await group.getByRole("textbox", { name: "Give up after" }).press("Tab");
	await group.getByRole("button", { name: "Save destination" }).click();
	await expect(page.getByRole("heading", { name: "Staging", level: 2 })).toBeVisible();
	await expect(page.getByText("Gives up after 2 days")).toBeVisible();
	await expect.poll(async () => (await (await page.request.get("/api/v1/projects/" + projectId + "/target-groups")).json())[0].maxWaitSeconds).toBe(172800);
	await expect(page.getByText("Send to all", { exact: true }).first()).toBeVisible();

	await chooseAction(page, "Primary app", /^Edit target/);
	const edit = page.getByRole("dialog", { name: "Edit target" });
	await expect(edit.getByRole("radio")).toHaveCount(0);
	await edit.getByLabel("Name", { exact: true }).fill("Office laptop");
	await edit.getByRole("button", { name: "Save target" }).click();
	await expect(edit.getByText("A target with this name already exists in this destination.")).toBeVisible();
	await expect(edit.getByLabel("Name", { exact: true })).toHaveAttribute("aria-invalid", "true");
	await edit.getByLabel("Name", { exact: true }).fill("Main app");
	await chooseOption(edit.getByRole("button", { name: /Priority/ }), { label: "2 · after Office laptop" });
	await chooseOption(edit.getByRole("button", { name: /Authentication/ }), { label: "Custom headers" });
	await edit.getByLabel("Headers", { exact: true }).fill("not a header");
	await edit.getByRole("button", { name: "Save target" }).click();
	await expect(edit.getByText(/Line 1 needs a header name/)).toBeVisible();
	await edit.getByLabel("Headers", { exact: true }).fill("X-Env: preview");
	await edit.getByRole("button", { name: "Save target" }).click();
	await expect(edit).toHaveCount(0);
	const grid = page.getByRole("grid", { name: "Targets in Staging" });
	await expect(grid.getByRole("row").nth(1)).toContainText("Office laptop");
	await expect(grid.getByRole("row").nth(2)).toContainText("Main app");
	await expect(page.getByText("X-Env")).toHaveCount(0);

	await chooseAction(page, "Main app", /^Edit target/);
	// Saved headers stay hidden; the dialog offers to keep them.
	await expect(page.getByRole("dialog", { name: "Edit target" }).getByRole("button", { name: /Authentication/ })).toContainText("Keep the saved headers");
});

test("DT04 deleting targets, revoking a Crane token and deleting a group each ask first", async ({ page }) => {
	const projectId = await seedProject(page);
	const seeded = await seedGroup(page, projectId);
	const token = await page.request.post("/api/v1/targets/" + seeded.craneId + "/crane", { headers: commandHeaders() });
	expect(token.status()).toBe(200);
	await page.goto("/projects/" + projectId + "/targets");

	await chooseAction(page, "Office laptop", /^Open Crane/);
	await chooseAction(page, "Crane for Office laptop", /^Revoke token/);
	const revoke = page.getByRole("alertdialog", { name: "Revoke the token of Crane for Office laptop?" });
	await revoke.getByRole("button", { name: "Cancel" }).click();
	await expect(revoke).toHaveCount(0);
	await chooseAction(page, "Crane for Office laptop", /^Revoke token/);
	await revoke.getByRole("button", { name: "Revoke token" }).click();
	await expect(page.getByRole("heading", { name: "Destinations", level: 1 })).toBeVisible();
	await expect.poll(async () => (await (await page.request.get("/api/v1/target-groups/" + seeded.groupId)).json()).targets[1].crane.hasCredential).toBe(false);

	await chooseAction(page, "Primary app", /^Remove target/);
	await page.getByRole("alertdialog", { name: "Remove Primary app?" }).getByRole("button", { name: "Remove target" }).click();
	await expect(page.getByRole("row", { name: /Primary app/ })).toHaveCount(0);

	await chooseAction(page, "Production", /^Delete destination/);
	await page.getByRole("alertdialog", { name: "Delete Production?" }).getByRole("button", { name: "Delete destination" }).click();
	await expect(page.getByText("No destinations yet")).toBeVisible();
});

test("DT05 a failed load offers retry and a missing permission is explained without retry", async ({ page }) => {
	const projectId = await seedProject(page);
	await seedGroup(page, projectId);
	let failing = true;
	await page.route("**/api/v1/projects/" + projectId + "/target-groups", async (route) => {
		if (failing) await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "Something went wrong" } }) });
		else await route.continue();
	});
	await page.goto("/projects/" + projectId + "/targets");
	await expect(page.getByRole("alert").filter({ hasText: "Couldn't load destinations" })).toBeVisible();
	failing = false;
	await settledClick(page.getByRole("button", { name: "Try again" }));
	await expect(page.getByRole("heading", { name: "Production", level: 2 })).toBeVisible();

	await page.unroute("**/api/v1/projects/" + projectId + "/target-groups");
	await page.route("**/api/v1/projects/" + projectId + "/target-groups", (route) => route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: { code: "forbidden", message: "Not allowed" } }) }));
	await page.reload();
	await expect(page.getByText("You can't view destinations")).toBeVisible();
	await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("DT06 a route can forward to a target group and the group lists the route that uses it", async ({ page }) => {
	const projectId = await seedProject(page);
	const seeded = await seedGroup(page, projectId);
	await page.goto("/projects/" + projectId);
	await page.getByRole("button", { name: "New route", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "New route" });
	await dialog.getByLabel("Name", { exact: true }).fill("Orders");
	await chooseOption(dialog.getByRole("button", { name: /Delivers to/ }), { value: seeded.groupId });
	await dialog.getByRole("button", { name: "Create route", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Orders", level: 1 })).toBeVisible();
	await expect(page.getByRole("link", { name: "Production", exact: true }).first()).toBeVisible();

	await page.goto("/projects/" + projectId);
	const routes = page.getByRole("grid", { name: "Routes", exact: true });
	await expect(routes.getByRole("row", { name: /Orders/ })).toContainText("Production");

	await page.goto("/projects/" + projectId + "/targets");
	await expect(page.getByText(/^Used by Orders/)).toBeVisible();
	await expect(page.getByRole("link", { name: "Orders", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Actions for Production", exact: true }).click();
	const remove = page.getByRole("menu", { name: "Actions for Production", exact: true }).getByRole("menuitem", { name: /^Delete destination/ });
	await expect(remove).toBeDisabled();
	await expect(remove).toContainText("Used by Orders. Point it elsewhere first.");
	await page.keyboard.press("Escape");
	expect((await page.request.get("/api/v1/target-groups/" + seeded.groupId)).status()).toBe(200);
});

test("DT07 routing rules are edited in order, saved, shown in plain language and kept after a reload", async ({ page }) => {
	const projectId = await seedProject(page);
	const seeded = await seedGroup(page, projectId);
	await page.goto("/projects/" + projectId + "/targets");
	await expect(page.getByRole("region", { name: "Routing rules for Production" })).toContainText("None. Every event follows the failover order above.");

	await chooseAction(page, "Production", /^Routing rules/);
	const dialog = page.getByRole("dialog", { name: "Routing for Production" });
	await expect(dialog.getByText("No rules yet.")).toBeVisible();
	await dialog.getByRole("button", { name: "Add rule" }).click();
	await dialog.getByLabel("Name (optional)").fill("Preview 42");
	await dialog.getByRole("textbox", { name: "Header name" }).fill("x-preview");
	await dialog.getByRole("textbox", { name: "Value" }).fill("42");
	await chooseOption(dialog.getByRole("group", { name: "Rule 1" }).getByRole("button", { name: /Then/ }), "primary_copy");
	await expect(dialog.getByRole("checkbox", { name: "Office laptop (Crane)" })).toBeVisible();
	await dialog.getByRole("checkbox", { name: "Office laptop (Crane)" }).check();

	await dialog.getByRole("button", { name: "Add rule" }).click();
	await chooseOption(dialog.getByRole("group", { name: "Rule 2" }).getByRole("button", { name: /When/ }), "body");
	await dialog.getByRole("textbox", { name: "Field path" }).fill("pull_request.number");
	await chooseOption(dialog.getByRole("group", { name: "Rule 2" }).getByRole("button", { name: /Condition/ }), "exists");
	await expect(dialog.getByRole("textbox", { name: "Value" })).toHaveCount(1);
	await dialog.getByRole("button", { name: "Move rule 2 up" }).click();
	await expect(dialog.getByRole("group", { name: "Rule 1" }).getByRole("textbox", { name: "Field path" })).toBeVisible();
	await dialog.getByRole("button", { name: "Move rule 1 down" }).click();
	await expect(dialog.getByRole("group", { name: "Rule 1" }).getByRole("textbox", { name: "Header name" })).toBeVisible();

	await chooseOption(dialog.getByRole("group", { name: "When no rule matches" }).getByRole("button", { name: /Then/ }), "first_healthy");
	await chooseOption(dialog.getByRole("group", { name: "When no rule matches" }).getByRole("button", { name: /Try first/ }), "crane");
	await dialog.getByRole("button", { name: "Save routing" }).click();
	await expect(dialog).toHaveCount(0);

	const overview = page.getByRole("region", { name: "Routing rules for Production" });
	await expect(overview).toContainText("Preview 42");
	await expect(overview).toContainText('If the header x-preview is "42", send to Primary app and a copy to Office laptop.');
	await expect(overview).toContainText("If the body field pull_request.number is present");
	await expect(overview).toContainText("Otherwise: send to the first healthy target, Crane targets first.");

	const saved = await (await page.request.get("/api/v1/target-groups/" + seeded.groupId)).json();
	expect(saved.routingRules).toHaveLength(2);
	expect(saved.routingRules[0].then).toEqual({ type: "primary_copy", primary: seeded.httpId, copies: [seeded.craneId] });
	expect(saved.defaultAction).toEqual({ type: "first_healthy", preferKind: "crane" });

	await page.reload();
	await expect(page.getByRole("region", { name: "Routing rules for Production" })).toContainText("Preview 42");
	await chooseAction(page, "Office laptop", /^Remove target/);
	await page.getByRole("alertdialog").getByRole("button", { name: "Remove target" }).click();
	await expect(page.getByText("A routing rule still uses this target. Remove it from the rules first.")).toBeVisible();

	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
	await page.getByRole("region", { name: "Routing rules for Production" }).getByRole("button", { name: "Edit rules" }).click();
	await expect(page.getByRole("dialog", { name: "Routing for Production" }).getByRole("button", { name: "Save routing" })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("DT08 the event inspector shows which rule matched and which targets were chosen, and replay offers to choose again", async ({ page }) => {
	const projectId = await seedProject(page);
	const seeded = await seedGroup(page, projectId);
	const headers = commandHeaders();
	const patched = await page.request.patch("/api/v1/target-groups/" + seeded.groupId, {
		headers,
		data: {
			routingRules: [
				{
					name: "Preview 42",
					when: {
						source: "header",
						field: "x-preview",
						operator: "equals",
						value: "42",
					},
					then: { type: "primary_copy", primary: seeded.httpId, copies: [seeded.craneId] },
				},
			],
		},
	});
	expect(patched.status()).toBe(200);
	const route = await (await page.request.post("/api/v1/projects/" + projectId + "/forward-endpoints", { headers, data: { name: "Orders", slug: "orders", groupId: seeded.groupId } })).json();
	expect((await page.request.post("/ingress/" + route.ingressKey, { headers: { "x-preview": "42" }, data: { id: 1 } })).status()).toBe(200);

	await page.goto("/projects/" + projectId + "/events");
	await expect(page.getByRole("grid", { name: "Stored events" }).getByRole("row")).toHaveCount(2);
	const entry = (await (await page.request.get("/api/v1/projects/" + projectId + "/events")).json()).items[0];
	await page.goto("/projects/" + projectId + "/events?event=" + entry.id);
	const inspector = page.getByRole("region", { name: "Event", exact: true });
	await inspector.getByRole("tab", { name: "Outgoing", exact: true }).click();
	const routing = inspector.getByRole("region", { name: "Routing decision" });
	// Before the first attempt the sentence reads "Will be sent to"; afterwards "Sent to".
	await expect(routing).toContainText(/Rule 1 "Preview 42" matched\. (Will be sent|Sent) to Primary app, with a copy to Office laptop\./);
	await expect(routing.getByRole("list", { name: "Copies" })).toContainText("Office laptop");
	await inspector.getByRole("button", { name: "Replay…" }).click();
	const replay = page.getByRole("dialog", { name: "Replay event" });
	await expect(replay.getByRole("switch", { name: /Pick targets again with current routing rules/ })).not.toBeChecked();
});

test("DT09 Crane targets get a local URL in the dashboard and share one Crane without target variables", async ({ page }) => {
	const projectId = await seedProject(page);
	const seeded = await seedGroup(page, projectId);
	const headers = commandHeaders();
	const second = await page.request.post("/api/v1/target-groups/" + seeded.groupId + "/targets", {
		headers,
		data: {
			kind: "crane",
			name: "Payments box",
			deliveryUrl: "http://app:3000/payment/creem",
			position: 3,
		},
	});
	expect(second.status()).toBe(200);
	const third = await page.request.post("/api/v1/target-groups/" + seeded.groupId + "/targets", {
		headers,
		data: {
			kind: "crane",
			name: "Twitch box",
			deliveryUrl: "http://app:3000/twitch/eventsub",
			position: 4,
		},
	});
	expect(third.status()).toBe(200);
	await page.goto("/projects/" + projectId + "/targets");

	// A target without a local URL can't join a Crane that serves several targets.
	await chooseAction(page, "Payments box", /^Connect to a Crane/);
	const first = page.getByRole("dialog", { name: "Connect Payments box" });
	await first.getByLabel("Crane name").fill("App server");
	await first.getByRole("button", { name: "Create token" }).click();
	const token = page.getByRole("dialog", { name: "Connect App server" });
	await expect(token).toContainText("PAYLOADBAY_CRANE_TOKEN");
	await expect(token).not.toContainText("PAYLOADBAY_CRANE_TARGET");
	await token.getByRole("button", { name: "I saved this Crane token", exact: true }).click();

	await chooseAction(page, "Office laptop", /^Connect to a Crane/);
	const join = page.getByRole("dialog", { name: "Connect Office laptop" });
	await expect(join.getByRole("button", { name: "Add to App server" })).toBeVisible();
	await join.getByRole("button", { name: "Add to App server" }).click();
	await expect(page.getByText(/Couldn't connect Office laptop/)).toBeVisible();
	await join.getByRole("button", { name: "Cancel" }).click();

	await chooseAction(page, "Office laptop", /^Edit target/);
	const edit = page.getByRole("dialog", { name: "Edit target" });
	await edit.getByLabel("Local URL").fill("ftp://app/hook");
	await edit.getByRole("button", { name: "Save target" }).click();
	await expect(edit.getByText("Enter a URL that starts with http:// or https://.")).toBeVisible();
	await edit.getByLabel("Local URL").fill("http://app:3000/payment/stripe");
	await edit.getByRole("button", { name: "Save target" }).click();
	await expect(edit).toHaveCount(0);

	// An existing Crane is the default: the target joins without a new token.
	await chooseAction(page, "Office laptop", /^Connect to a Crane/);
	await page.getByRole("dialog", { name: "Connect Office laptop" }).getByRole("button", { name: "Add to App server" }).click();
	await expect(page.getByText("Office laptop added to App server")).toBeVisible();

	const credentials = await (await page.request.get("/api/v1/projects/" + projectId + "/crane-credentials")).json();
	expect(credentials.credentials).toHaveLength(1);
	expect(credentials.credentials[0].targets.map((target: { deliveryUrl: string }) => target.deliveryUrl).sort()).toEqual(["http://app:3000/payment/creem", "http://app:3000/payment/stripe"]);

	// The Crane's page adds and removes targets without a new token.
	await chooseAction(page, "Office laptop", /^Open Crane/);
	await expect(page.getByRole("heading", { name: "App server", level: 1 })).toBeVisible();
	await page.getByRole("button", { name: "Add targets" }).click();
	const add = page.getByRole("dialog", { name: "Add targets to App server" });
	const twitch = add.getByRole("checkbox", { name: /^Twitch box/ });
	// The label also names the destination: "Twitch box · Production".
	await add.getByText(/^Twitch box ·/).click();
	await expect(twitch).toBeChecked();
	await add.getByRole("button", { name: "Add 1 target" }).click();
	const served = page.getByRole("grid", { name: "Targets served by App server" });
	await expect(served.getByRole("row", { name: /Twitch box/ })).toBeVisible();
	await chooseAction(page, "Twitch box", /^Remove from this Crane/);
	await page.getByRole("alertdialog", { name: "Remove Twitch box from App server?" }).getByRole("button", { name: "Remove target" }).click();
	await expect(served.getByRole("row", { name: /Twitch box/ })).toHaveCount(0);
	await expect.poll(async () => (await (await page.request.get("/api/v1/projects/" + projectId + "/crane-credentials")).json()).credentials[0].targets.length).toBe(2);

	await chooseAction(page, "App server", /^Revoke token/);
	await page.getByRole("alertdialog", { name: "Revoke the token of App server?" }).getByRole("button", { name: "Revoke token" }).click();
	await expect.poll(async () => (await (await page.request.get("/api/v1/projects/" + projectId + "/crane-credentials")).json()).credentials.length).toBe(0);
});

/** Answers the first matching request with an API error, then lets later ones through. */
async function failOnce(page: Page, url: string, method: string, error: { status?: number; code?: string; message?: string } = {}) {
	let failing = true;
	await page.route(url, async (route) => {
		if (failing && route.request().method() === method) {
			failing = false;
			await route.fulfill({ status: error.status ?? 503, json: { error: { code: error.code ?? "unavailable", message: error.message ?? "Synthetic outage", correlationId: "fixture" } } });
		} else await route.continue();
	});
}

test("DT10 connecting a Crane checks every app, recovers from failures, creates routes and sends a test event", async ({ page }) => {
	const projectId = await seedProject(page);
	const seeded = await seedGroup(page, projectId);
	const headers = commandHeaders();
	expect((await page.request.post("/api/v1/projects/" + projectId + "/target-groups", { headers, data: { name: "Stripe handler", mode: "single" } })).status()).toBe(200);
	// Takes the slug a route named after the Production destination would get.
	await createRoute(page, projectId, { name: "Production", slug: "production" }, headers);

	await failOnce(page, "**/api/v1/projects/" + projectId + "/endpoints", "GET");
	await page.goto("/projects/" + projectId + "/targets/cranes/new");
	await expect(page.getByText("Couldn't load the project")).toBeVisible();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByRole("heading", { name: "Connect a Crane", level: 1 })).toBeVisible();

	const apps = page.getByRole("group", { name: "Apps it delivers to" });

	const app = (index: number) => apps.getByRole("listitem").nth(index);

	await page.getByLabel("Crane name", { exact: true }).fill("");
	await page.getByRole("button", { name: "Continue", exact: true }).click();
	await expect(page.getByText("Enter a name.")).toHaveCount(2);
	await expect(page.getByText("Enter the local URL of your app.")).toBeVisible();
	await page.getByLabel("Crane name", { exact: true }).fill("Build box");
	await app(0).getByLabel("Name", { exact: true }).fill("Stripe handler");
	await app(0).getByLabel("Local URL", { exact: true }).fill("ftp://localhost/hook");
	await page.getByRole("button", { name: "Continue", exact: true }).click();
	await expect(app(0).getByText("Enter a URL that starts with http:// or https://.")).toBeVisible();
	await app(0).getByLabel("Local URL", { exact: true }).fill("http://localhost:3000/stripe");

	await page.getByRole("button", { name: "Add another app", exact: true }).click();
	await page.getByRole("button", { name: "Add another app", exact: true }).click();
	await expect(apps.getByRole("listitem")).toHaveCount(3);
	await page.getByRole("button", { name: "Remove app 3", exact: true }).click();
	await expect(apps.getByRole("listitem")).toHaveCount(2);
	await app(1).getByLabel("Name", { exact: true }).fill("stripe handler");
	await app(1).getByLabel("Local URL", { exact: true }).fill("http://localhost:3000/billing");
	await page.getByRole("button", { name: "Continue", exact: true }).click();
	await expect(app(1).getByText("Give each app its own name.")).toBeVisible();
	await app(1).getByLabel("Name", { exact: true }).fill("Billing");
	await chooseOption(app(1).getByRole("button", { name: /Destination/ }), { label: "Production" });

	// A new destination can't take the name of an existing one.
	await page.getByRole("button", { name: "Continue", exact: true }).click();
	await expect(app(0).getByText("A destination with this name exists. Choose it under Destination.")).toBeVisible();
	await app(0).getByLabel("Name", { exact: true }).fill("Stripe app");

	// Saved apps aren't created twice when the token fails and the user tries again.
	await failOnce(page, "**/api/v1/projects/" + projectId + "/crane-credentials", "POST");
	await page.getByRole("button", { name: "Continue", exact: true }).click();
	await expect(page.getByText("Couldn't connect the Crane")).toBeVisible();
	await expect(app(0).getByLabel("Name", { exact: true })).toBeDisabled();
	await expect(page.getByRole("button", { name: "Remove app 1" })).toHaveCount(0);
	await page.getByRole("button", { name: "Continue", exact: true }).click();
	await expect(page.getByText("You won't see this Crane token again")).toBeVisible();
	await expect(page.getByText("PAYLOADBAY_CRANE_TOKEN").first()).toBeVisible();
	const credentials = (await (await page.request.get("/api/v1/projects/" + projectId + "/crane-credentials")).json()).credentials;
	expect(credentials).toHaveLength(1);
	expect(credentials[0].targets.map((target: { name: string }) => target.name).sort()).toEqual(["Billing", "Stripe app"]);
	const production = await (await page.request.get("/api/v1/target-groups/" + seeded.groupId)).json();
	expect(production.targets.map((target: { name: string; position: number }) => [target.name, target.position])).toContainEqual(["Billing", 3]);

	await page.getByRole("button", { name: "I saved this Crane token", exact: true }).click();
	const productionRoutes = page.getByRole("region", { name: "Production", exact: true });
	await expect(page.getByRole("region", { name: "Stripe app", exact: true }).getByLabel("Route name", { exact: true })).toHaveValue("Stripe app");
	await productionRoutes.getByRole("button", { name: "Create route", exact: true }).click();
	await expect(productionRoutes.getByText("Another route has a similar name. Choose another one.")).toBeVisible();
	await productionRoutes.getByLabel("Route name", { exact: true }).fill(" ");
	await productionRoutes.getByRole("button", { name: "Create route", exact: true }).click();
	await expect(productionRoutes.getByText("Enter a name.")).toBeVisible();
	await productionRoutes.getByLabel("Route name", { exact: true }).fill("Production hooks");
	await productionRoutes.getByRole("button", { name: "Create route", exact: true }).click();
	await expect(productionRoutes.getByRole("link", { name: "Production hooks", exact: true })).toBeVisible();
	const send = productionRoutes.getByRole("button", { name: "Send test event", exact: true });
	await expect(send).toBeVisible();

	// Nothing serves the destination yet, so the event isn't sent.
	let ingressCalls = 0;
	await page.route(
		(url) => url.pathname.startsWith("/ingress/"),
		(route) => {
			ingressCalls += 1;
			if (ingressCalls === 1) return route.fulfill({ status: 500, body: "fixture" });
			if (ingressCalls === 2) return route.abort("connectionrefused");

			return route.fulfill({ status: 202, json: { accepted: true } });
		},
	);
	await send.click();
	await expect(page.getByText("No Crane connected yet")).toBeVisible();
	expect(ingressCalls).toBe(0);
	await settledClick(page.getByRole("alertdialog").filter({ hasText: "No Crane connected yet" }).getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByText("No Crane connected yet")).toHaveCount(2);

	await page.route("**/api/v1/target-groups/" + seeded.groupId, async (route) => {
		const response = await route.fetch();
		const group = await response.json();
		for (const target of group.targets) if (target.kind === "crane") target.crane = { ...target.crane, state: "connected" };
		await route.fulfill({ response, json: group });
	});
	const eventId = "00000000-0000-4000-8000-000000000001";
	await page.route(
		(url) => url.pathname === "/api/v1/projects/" + projectId + "/events" && url.searchParams.get("limit") === "1",
		(route) =>
			route.fulfill({
				json: {
					items: [
						{
							id: eventId,
							receivedAt: new Date().toISOString(),
							state: "processed",
							deliveryState: "delivered",
							status: "delivered",
						},
					],
				},
			}),
	);
	await send.click();
	await expect(page.getByText("The route didn't accept the test event")).toBeVisible();
	await expect(page.getByText("It answered HTTP 500.")).toBeVisible();
	await send.click();
	const failed = page.getByRole("alertdialog").filter({ hasText: "Couldn't send the test event" });
	await expect(failed).toBeVisible();
	await settledClick(failed.getByRole("button", { name: "Try again", exact: true }));
	await expect(productionRoutes.getByRole("link", { name: "Open event", exact: true })).toHaveAttribute("href", "/projects/" + projectId + "/events?event=" + eventId);
	expect(ingressCalls).toBe(3);

	await expect(page.getByRole("link", { name: "Open Build box", exact: true })).toHaveAttribute("href", "/projects/" + projectId + "/targets/cranes/" + credentials[0].id);
});

test("DT11 a Crane's page recovers from a failed load and reports failed renames, additions, removals and token changes", async ({ page }) => {
	const projectId = await seedProject(page);
	const seeded = await seedGroup(page, projectId);
	const headers = commandHeaders();

	const target = async (name: string, position: number) => {
		const response = await page.request.post("/api/v1/target-groups/" + seeded.groupId + "/targets", {
			headers,
			data: {
				kind: "crane",
				name,
				deliveryUrl: "http://app:3000/" + position,
				position,
			},
		});
		expect(response.status()).toBe(200);

		return (await response.json()).id as string;
	};

	const payments = await target("Payments box", 3);
	const twitch = await target("Twitch box", 4);

	const crane = async (name: string, targetIds: string[]) => (await (await page.request.post("/api/v1/projects/" + projectId + "/crane-credentials", { headers, data: { name, targetIds } })).json()).id as string;

	const craneId = await crane("App server", [payments]);
	await crane("Spare box", [twitch]);

	await failOnce(page, "**/api/v1/crane-credentials/" + craneId, "GET");
	await page.goto("/projects/" + projectId + "/targets/cranes/" + craneId);
	await expect(page.getByText("Couldn't load the Crane")).toBeVisible();
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByRole("heading", { name: "App server", level: 1 })).toBeVisible();

	const rename = page.getByRole("dialog", { name: "Rename Crane", exact: true });
	await chooseAction(page, "App server", /^Rename/);
	await rename.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(rename).toHaveCount(0);
	await chooseAction(page, "App server", /^Rename/);
	await rename.getByLabel("Name", { exact: true }).fill("");
	await rename.getByRole("button", { name: "Save name", exact: true }).click();
	await expect(rename.getByText("Enter a name.")).toBeVisible();
	await rename.getByLabel("Name", { exact: true }).fill("Build server");
	await failOnce(page, "**/api/v1/crane-credentials/" + craneId, "PATCH");
	await rename.getByRole("button", { name: "Save name", exact: true }).click();
	await expect(page.getByText("Couldn't rename the Crane")).toBeVisible();
	await rename.getByRole("button", { name: "Save name", exact: true }).click();
	await expect(rename).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Build server", level: 1 })).toBeVisible();

	// A target served by another Crane says it moves here, and a refused move is explained.
	await page.getByRole("button", { name: "Add targets", exact: true }).click();
	const add = page.getByRole("dialog", { name: "Add targets to Build server", exact: true });
	await expect(add.getByText("Moves here from Spare box")).toBeVisible();
	await add.getByText(/^Twitch box ·/).click();
	await expect(add.getByText("Spare box stops serving the moved targets. A Crane left with no target is revoked.")).toBeVisible();
	await failOnce(page, "**/api/v1/crane-credentials/" + craneId + "/targets", "POST", { status: 409, code: "crane_url_required" });
	await add.getByRole("button", { name: "Add 1 target", exact: true }).click();
	await expect(page.getByText("Every target on a Crane with several targets needs a local URL. Edit the target and add one.")).toBeVisible();
	await add.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(add).toHaveCount(0);
	await page.getByRole("button", { name: "Add targets", exact: true }).click();
	await add.getByText(/^Twitch box ·/).click();
	await add.getByRole("button", { name: "Add 1 target", exact: true }).click();
	const served = page.getByRole("grid", { name: "Targets served by Build server" });
	await expect(served.getByRole("row", { name: /Twitch box/ })).toBeVisible();

	await failOnce(page, "**/api/v1/crane-credentials/" + craneId + "/targets/" + twitch, "DELETE");
	await chooseAction(page, "Twitch box", /^Remove from this Crane/);
	const remove = page.getByRole("alertdialog", { name: "Remove Twitch box from Build server?" });
	await remove.getByRole("button", { name: "Remove target", exact: true }).click();
	await expect(page.getByText("Couldn't remove Twitch box")).toBeVisible();
	await remove.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(served.getByRole("row", { name: /Twitch box/ })).toBeVisible();

	await failOnce(page, "**/api/v1/projects/" + projectId + "/crane-credentials", "POST");
	await chooseAction(page, "Build server", /^Replace token/);
	const replace = page.getByRole("alertdialog", { name: "Replace the token of Build server?" });
	await replace.getByRole("button", { name: "Replace token", exact: true }).click();
	await expect(page.getByText("Couldn't replace the token")).toBeVisible();
	await replace.getByRole("button", { name: "Cancel", exact: true }).click();

	await failOnce(page, "**/api/v1/crane-credentials/" + craneId, "DELETE");
	await chooseAction(page, "Build server", /^Revoke token/);
	const revoke = page.getByRole("alertdialog", { name: "Revoke the token of Build server?" });
	await revoke.getByRole("button", { name: "Revoke token", exact: true }).click();
	await expect(page.getByText("Couldn't revoke the token")).toBeVisible();
	await revoke.getByRole("button", { name: "Cancel", exact: true }).click();
	const credentials = (await (await page.request.get("/api/v1/projects/" + projectId + "/crane-credentials")).json()).credentials;
	expect(credentials.find((item: { id: string }) => item.id === craneId)).toMatchObject({ name: "Build server" });
});
