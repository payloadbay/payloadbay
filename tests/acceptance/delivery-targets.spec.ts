import { test, expect } from "../helpers/browser-test.ts";
import type { Page } from "@playwright/test";
import { browserOrganization, commandHeaders, ensureBrowserOwner } from "../helpers/browser-auth.ts";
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
	const runner = await page.request.post("/api/v1/target-groups/" + group.id + "/targets", { headers, data: { kind: "runner", name: "Office laptop", position: 2 } });
	expect(runner.status()).toBe(200);

	return { groupId: group.id as string, httpId: (await http.json()).id as string, runnerId: (await runner.json()).id as string };
}

test("DT01 target groups list their targets in priority order with kind, state and mode", async ({ page }) => {
	const projectId = await seedProject(page);
	await page.goto("/projects/" + projectId + "/targets");
	await expect(page.getByRole("heading", { name: "Delivery targets", level: 1 })).toBeVisible();
	await expect(page.getByText("No target groups yet")).toBeVisible();
	await expect(page.getByRole("navigation", { name: /breadcrumb/i }).getByText("Delivery targets")).toBeVisible();

	await seedGroup(page, projectId);
	await page.reload();
	await expect(page.getByRole("heading", { name: "Production", level: 2 })).toBeVisible();
	await expect(page.getByText("Deliver to the first healthy target.")).toBeVisible();
	const grid = page.getByRole("grid", { name: "Targets in Production" });
	const rows = grid.getByRole("row");
	await expect(rows.nth(1)).toContainText("Primary app");
	await expect(rows.nth(1)).toContainText("HTTP");
	await expect(rows.nth(1)).toContainText("Unhealthy");
	await expect(rows.nth(2)).toContainText("Office laptop");
	await expect(rows.nth(2)).toContainText("Runner");
	await expect(rows.nth(2)).toContainText("Not connected yet");
	await expect(rows.nth(2)).toContainText("Not checked yet");
	await expect(page.getByText("No route sends events to this group yet.")).toBeVisible();

	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.getByRole("button", { name: "New group" })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("DT02 a broadcast group with an HTTP target and a Runner target is created from the dashboard", async ({ page, context }) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	const projectId = await seedProject(page);
	await page.goto("/projects/" + projectId + "/targets");

	await page.getByRole("button", { name: "New group" }).first().click();
	const groupDialog = page.getByRole("dialog", { name: "New group" });
	await groupDialog.getByLabel("Group name").fill("Everywhere");
	await expect(groupDialog.getByRole("radio", { name: "Deliver to the first healthy target" })).toBeChecked();
	await groupDialog.getByText("Deliver to every target", { exact: true }).click();
	await expect(groupDialog.getByRole("radio", { name: "Deliver to every target" })).toBeChecked();
	await groupDialog.getByRole("button", { name: "Create group" }).click();
	await expect(page.getByRole("heading", { name: "Everywhere", level: 2 })).toBeVisible();
	await expect(page.getByText("Deliver to every target.")).toBeVisible();
	await expect(page.getByText("No targets in this group")).toBeVisible();

	await page.getByRole("button", { name: "Add target" }).first().click();
	const http = page.getByRole("dialog", { name: "New target" });
	await http.getByLabel("Name", { exact: true }).fill("Web app");
	await http.getByLabel("Address that receives events").fill(process.env.PAB_TEST_HTTP_URL + "/delivery");
	await http.getByLabel("Headers sent with events").fill("Authorization: Bearer secret-value");
	await http.getByRole("button", { name: "Create target" }).click();
	const grid = page.getByRole("grid", { name: "Targets in Everywhere" });
	await expect(grid.getByRole("row", { name: /Web app/ })).toBeVisible();

	await page.getByRole("button", { name: "Add target" }).first().click();
	const runner = page.getByRole("dialog", { name: "New target" });
	await runner.getByText("Application on a private computer", { exact: true }).click();
	await expect(runner.getByRole("radio", { name: "Application on a private computer" })).toBeChecked();
	await expect(runner.getByLabel("Address that receives events")).toHaveCount(0);
	await runner.getByLabel("Name", { exact: true }).fill("Laptop");
	await runner.getByRole("button", { name: "Create and get token" }).click();

	const token = page.getByRole("dialog", { name: "Your Runner token" });
	const value = await token.getByLabel("Runner token").inputValue();
	expect(value).toMatch(/^pabr_[a-f0-9]{64}$/);
	await token.getByRole("button", { name: "Copy token" }).click();
	await expect(token.getByRole("button", { name: "Token copied" })).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value);
	await expect(token.getByRole("link", { name: "Read the Runner guide" })).toHaveAttribute("href", /docs\/runner\/forwarding-target\.md/);
	await token.getByRole("button", { name: "Done" }).click();
	await expect(token).toHaveCount(0);
	await expect(grid.getByRole("row", { name: /Laptop/ })).toContainText("Not connected yet");
	await expect(page.getByText(value)).toHaveCount(0);

	await page.getByRole("button", { name: "Runner token for Laptop" }).click();
	const again = page.getByRole("dialog", { name: "Runner for Laptop" });
	await expect(again.getByText("Not connected yet")).toBeVisible();
	await expect(again.getByLabel("Runner token")).toHaveCount(0);
	await again.getByRole("button", { name: "Generate new token" }).click();
	const rotated = await page.getByRole("dialog", { name: "Your Runner token" }).getByLabel("Runner token").inputValue();
	expect(rotated).toMatch(/^pabr_/);
	expect(rotated).not.toBe(value);
	await page.getByRole("button", { name: "Done" }).click();

	const groups = await (await page.request.get("/api/v1/projects/" + projectId + "/target-groups")).json();
	expect(groups[0].mode).toBe("broadcast");
	expect(groups[0].targets.map((item: { name: string; kind: string; hasDeliveryHeaders: boolean }) => [item.name, item.kind, item.hasDeliveryHeaders])).toEqual([
		["Web app", "http", true],
		["Laptop", "runner", false],
	]);
});

test("DT03 groups and targets are edited, headers stay hidden and duplicate names show on the field", async ({ page }) => {
	const projectId = await seedProject(page);
	await seedGroup(page, projectId);
	await page.goto("/projects/" + projectId + "/targets");

	await page.getByRole("button", { name: "Edit group Production" }).click();
	const group = page.getByRole("dialog", { name: "Edit group" });
	await group.getByLabel("Group name").fill("Staging");
	await group.getByText("Deliver to every target", { exact: true }).click();
	await expect(group.getByRole("radio", { name: "Deliver to every target" })).toBeChecked();
	await chooseOption(group.getByRole("button", { name: /Longest wait for a target unit/ }), { label: "hours" });
	await group.getByRole("textbox", { name: "Longest wait for a target" }).fill("48");
	await group.getByRole("textbox", { name: "Longest wait for a target" }).press("Tab");
	await group.getByRole("button", { name: "Save group" }).click();
	await expect(page.getByRole("heading", { name: "Staging", level: 2 })).toBeVisible();
	await expect(page.getByText("Waits up to 2 days")).toBeVisible();
	await expect.poll(async () => (await (await page.request.get("/api/v1/projects/" + projectId + "/target-groups")).json())[0].maxWaitSeconds).toBe(172800);
	await expect(page.getByText("Deliver to every target.")).toBeVisible();

	await page.getByRole("button", { name: "Edit target Primary app" }).click();
	const edit = page.getByRole("dialog", { name: "Edit target" });
	await expect(edit.getByRole("radio")).toHaveCount(0);
	await edit.getByLabel("Name", { exact: true }).fill("Office laptop");
	await edit.getByRole("button", { name: "Save target" }).click();
	await expect(edit.getByText("A target with this name already exists in the group.")).toBeVisible();
	await expect(edit.getByLabel("Name", { exact: true })).toHaveAttribute("aria-invalid", "true");
	await edit.getByLabel("Name", { exact: true }).fill("Main app");
	await edit.getByRole("textbox", { name: "Priority" }).fill("3");
	await edit.getByLabel("Headers sent with events").fill("not a header");
	await edit.getByRole("button", { name: "Save target" }).click();
	await expect(edit.getByText(/Line 1 needs a header name/)).toBeVisible();
	await edit.getByLabel("Headers sent with events").fill("X-Env: preview");
	await edit.getByRole("button", { name: "Save target" }).click();
	const grid = page.getByRole("grid", { name: "Targets in Staging" });
	await expect(grid.getByRole("row").nth(1)).toContainText("Office laptop");
	await expect(grid.getByRole("row").nth(2)).toContainText("Main app");
	await expect(page.getByText("X-Env")).toHaveCount(0);

	await page.getByRole("button", { name: "Edit target Main app" }).click();
	await expect(page.getByRole("dialog", { name: "Edit target" }).getByLabel("Headers sent with events")).toHaveValue("");
	await expect(page.getByRole("dialog", { name: "Edit target" }).getByRole("checkbox", { name: "Remove the saved headers" })).toBeVisible();
});

test("DT04 deleting targets, revoking a Runner token and deleting a group each ask first", async ({ page }) => {
	const projectId = await seedProject(page);
	const seeded = await seedGroup(page, projectId);
	const token = await page.request.post("/api/v1/targets/" + seeded.runnerId + "/runner", { headers: commandHeaders() });
	expect(token.status()).toBe(200);
	await page.goto("/projects/" + projectId + "/targets");

	await page.getByRole("button", { name: "Runner token for Office laptop" }).click();
	await page.getByRole("dialog", { name: "Runner for Office laptop" }).getByRole("button", { name: "Revoke token" }).click();
	const revoke = page.getByRole("alertdialog", { name: "Revoke the token for Office laptop?" });
	await revoke.getByRole("button", { name: "Cancel" }).click();
	await expect(revoke).toHaveCount(0);
	await page.getByRole("button", { name: "Runner token for Office laptop" }).click();
	await page.getByRole("dialog", { name: "Runner for Office laptop" }).getByRole("button", { name: "Revoke token" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Revoke token" }).click();
	await expect.poll(async () => (await (await page.request.get("/api/v1/target-groups/" + seeded.groupId)).json()).targets[1].runner.hasCredential).toBe(false);

	await page.getByRole("button", { name: "Delete target Primary app" }).click();
	await page.getByRole("alertdialog", { name: "Delete Primary app?" }).getByRole("button", { name: "Delete target" }).click();
	await expect(page.getByRole("row", { name: /Primary app/ })).toHaveCount(0);

	await page.getByRole("button", { name: "Delete group Production" }).click();
	await page.getByRole("alertdialog", { name: "Delete Production?" }).getByRole("button", { name: "Delete group" }).click();
	await expect(page.getByText("No target groups yet")).toBeVisible();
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
	await expect(page.getByRole("alert").filter({ hasText: "Delivery targets unavailable" })).toBeVisible();
	failing = false;
	await page.getByRole("button", { name: "Retry" }).click();
	await expect(page.getByRole("heading", { name: "Production", level: 2 })).toBeVisible();

	await page.unroute("**/api/v1/projects/" + projectId + "/target-groups");
	await page.route("**/api/v1/projects/" + projectId + "/target-groups", (route) => route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: { code: "forbidden", message: "Not allowed" } }) }));
	await page.reload();
	await expect(page.getByText("You cannot view delivery targets")).toBeVisible();
	await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
});

test("DT06 a route can forward to a target group and the group lists the route that uses it", async ({ page }) => {
	const projectId = await seedProject(page);
	const seeded = await seedGroup(page, projectId);
	await page.goto("/projects/" + projectId);
	await page.getByRole("button", { name: "Add ingress route", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "New ingress route" });
	await dialog.getByLabel("Name", { exact: true }).fill("Orders");
	await chooseOption(dialog.getByRole("button", { name: /Deliver events to/ }), { label: "Target group: Production" });
	await dialog.getByRole("button", { name: "Create ingress route", exact: true }).click();
	const routes = page.getByRole("grid", { name: "Ingress routes", exact: true });
	await expect(routes.getByRole("row", { name: /Orders/ })).toContainText("Forwards to Production");

	await routes.getByRole("row", { name: /Orders/ }).click();
	await expect(page.getByRole("link", { name: "Forwards to Production" })).toBeVisible();

	await page.goto("/projects/" + projectId + "/targets");
	await expect(page.getByText("Used by Orders")).toBeVisible();
	await page.getByRole("button", { name: "Delete group Production" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Delete group" }).click();
	await expect(page.getByText("A route still sends events to this group.")).toBeVisible();
	expect((await page.request.get("/api/v1/target-groups/" + seeded.groupId)).status()).toBe(200);
});

test("DT07 routing rules are edited in order, saved, shown in plain language and kept after a reload", async ({ page }) => {
	const projectId = await seedProject(page);
	const seeded = await seedGroup(page, projectId);
	await page.goto("/projects/" + projectId + "/targets");
	await expect(page.getByRole("region", { name: "Routing rules for Production" })).toContainText("No rules.");

	await page.getByRole("button", { name: "Edit routing" }).click();
	const dialog = page.getByRole("dialog", { name: "Routing for Production" });
	await expect(dialog.getByText("No rules yet.")).toBeVisible();
	await dialog.getByRole("button", { name: "Add rule" }).click();
	await dialog.getByLabel("Name (optional)").fill("Preview 42");
	await dialog.getByRole("textbox", { name: "Header name" }).fill("x-preview");
	await dialog.getByRole("textbox", { name: "Value" }).fill("42");
	await chooseOption(dialog.getByRole("group", { name: "Rule 1" }).getByRole("button", { name: /Then/ }), "primary_copy");
	await expect(dialog.getByRole("checkbox", { name: "Office laptop" })).toBeVisible();
	await dialog.getByRole("checkbox", { name: "Office laptop" }).check();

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
	await chooseOption(dialog.getByRole("group", { name: "When no rule matches" }).getByRole("button", { name: /Try first/ }), "runner");
	await dialog.getByRole("button", { name: "Save routing" }).click();
	await expect(dialog).toHaveCount(0);

	const overview = page.getByRole("region", { name: "Routing rules for Production" });
	await expect(overview).toContainText("Preview 42");
	await expect(overview).toContainText('If the header x-preview is "42", send to Primary app and a copy to Office laptop.');
	await expect(overview).toContainText("If the body field pull_request.number is present");
	await expect(overview).toContainText("Otherwise: send to the first healthy target, Runner targets first.");

	const saved = await (await page.request.get("/api/v1/target-groups/" + seeded.groupId)).json();
	expect(saved.routingRules).toHaveLength(2);
	expect(saved.routingRules[0].then).toEqual({ type: "primary_copy", primary: seeded.httpId, copies: [seeded.runnerId] });
	expect(saved.defaultAction).toEqual({ type: "first_healthy", preferKind: "runner" });

	await page.reload();
	await expect(page.getByRole("region", { name: "Routing rules for Production" })).toContainText("Preview 42");
	await page.getByRole("button", { name: "Delete target Office laptop" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Delete target" }).click();
	await expect(page.getByText("A routing rule still uses this target. Remove it from the rules first.")).toBeVisible();

	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole("button", { name: "Cancel" }).click();
	await page.getByRole("button", { name: "Edit routing" }).click();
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
					then: { type: "primary_copy", primary: seeded.httpId, copies: [seeded.runnerId] },
				},
			],
		},
	});
	expect(patched.status()).toBe(200);
	const route = await (await page.request.post("/api/v1/projects/" + projectId + "/forward-endpoints", { headers, data: { name: "Orders", slug: "orders", groupId: seeded.groupId } })).json();
	expect((await page.request.post("/ingress/" + route.ingressKey, { headers: { "x-preview": "42" }, data: { id: 1 } })).status()).toBe(200);

	await page.goto("/projects/" + projectId + "/events");
	await page.getByRole("button", { name: /Inspect event/ }).click();
	const inspector = page.getByRole("dialog", { name: "Event inspection", exact: true });
	await inspector.getByRole("tab", { name: "Outgoing", exact: true }).click();
	const routing = inspector.getByRole("region", { name: "Routing decision" });
	await expect(routing).toContainText('Rule 1 "Preview 42" matched. Sent to Primary app, with a copy to Office laptop.');
	await expect(routing.getByRole("list", { name: "Copies" })).toContainText("Office laptop");
	await expect(routing).not.toContainText("A copy never changes whether this event counts as delivered.");
	await expect(inspector.getByRole("checkbox", { name: /Choose the targets again/ })).not.toBeChecked();
});
