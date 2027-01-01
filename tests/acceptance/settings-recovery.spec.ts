import { planPresets, type OrganizationPlan } from "../../packages/contracts/src/plans.ts";
import { addFlowNode, chooseOption } from "../helpers/select-option.ts";
import { test, expect, settledClick } from "../helpers/browser-test.ts";
import type { Locator, Page } from "@playwright/test";
import { createRoute, ensureBrowserOwner, signInBrowser } from "../helpers/browser-auth.ts";
import { clearLoginCooldown, resetBrowserData } from "../helpers/browser-data.ts";
import { publishOpenedFlow, writeLegacyScripts } from "../helpers/legacy-route.ts";

test.beforeEach(resetBrowserData);
// Every test starts from a reset database, so Playwright may split the tests of this file across CI shards.
test.describe.configure({ mode: "parallel" });

test("UX41 organization creation preserves edits after a conflict and collection search follows the result", async ({ page }) => {
	const { commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const me = await (await page.request.get("/api/v1/me")).json();
	for (const index of [1, 2, 3, 4]) {
		const created = await page.request.post("/api/v1/organizations", { headers: commandHeaders(), data: { parentId: me.instanceId, name: "Filler organization " + index, slug: "filler-organization-" + index } });
		expect(created.status()).toBe(200);
	}

	await page.goto("/organizations");
	await page.getByRole("button", { name: "New organization", exact: true }).click();
	let dialog = page.getByRole("dialog", { name: "New organization" });
	await expect(dialog).toBeVisible();
	await dialog.getByLabel("Name", { exact: true }).fill("Cancelled organization");
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await page.getByRole("button", { name: "New organization", exact: true }).click();
	dialog = page.getByRole("dialog", { name: "New organization" });
	await dialog.getByLabel("Name", { exact: true }).fill("Review organization");
	await expect(dialog).toContainText("review-organization");
	await dialog.getByRole("button", { name: "Edit", exact: true }).click();
	await expect(dialog.getByLabel("URL name", { exact: true })).toHaveValue("review-organization");
	await dialog.getByLabel("URL name", { exact: true }).fill("review-company");
	await dialog.getByRole("button", { name: "Create organization", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page).toHaveURL(/\/organizations\/[0-9a-f-]+$/);
	await expect(page.getByRole("heading", { name: "Review organization", exact: true })).toBeVisible();
	await page.goto("/organizations");
	const collection = page.getByRole("grid", { name: "Organizations", exact: true });
	await expect(collection.getByRole("row").filter({ hasText: "Review organization" })).toContainText("0");
	await page.getByRole("button", { name: "New organization", exact: true }).click();
	dialog = page.getByRole("dialog", { name: "New organization" });
	await dialog.getByLabel("Name", { exact: true }).fill("Second organization");
	await dialog.getByRole("button", { name: "Edit", exact: true }).click();
	await dialog.getByLabel("URL name", { exact: true }).fill("review-company");
	await dialog.getByRole("button", { name: "Create organization", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "Couldn't create the organization" })).toBeVisible();
	await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Second organization");
	await dialog.getByLabel("URL name", { exact: true }).fill("second-company");
	await dialog.getByRole("button", { name: "Create organization", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Second organization", exact: true })).toBeVisible();
	await page.goto("/organizations");
	const search = page.getByRole("searchbox", { name: "Search organizations", exact: true });
	await search.fill("Second");
	await expect(collection.getByRole("row").filter({ hasText: "Second organization" })).toBeVisible();
	await expect(collection.getByRole("row").filter({ hasText: "Review organization" })).toHaveCount(0);
	await search.clear();
	await expect(collection.getByRole("row").filter({ hasText: "Review organization" })).toBeVisible();
});

test("UX42b notification modules recover from an unavailable list and explain the failure once", async ({ page }) => {
	await ensureBrowserOwner(page);
	let unavailable = true;
	await page.route("**/api/v1/notification-channels", async (route) => {
		if (unavailable) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "Synthetic module outage" } }) });
		else await route.continue();
	});
	await page.goto("/admin/notification-channels");
	await expect(page.getByText("Notification channels are unavailable.", { exact: true })).toBeVisible();
	await expect(page.getByRole("alertdialog")).toHaveCount(0);
	unavailable = false;
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByRole("grid", { name: "Notification channels", exact: true })).toBeVisible();
	await expect(page.getByText("Notification channels are unavailable.", { exact: true })).toHaveCount(0);
});

test("UX42 notification settings recover an unavailable channel catalog without changing subscriptions", async ({ page }) => {
	await ensureBrowserOwner(page);
	let unavailable = true;
	await page.route("**/api/v1/notification-channels", async (route) => {
		if (unavailable) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "Synthetic channel outage" } }) });
		else await route.continue();
	});
	await page.goto("/account/notifications");
	await expect(page.getByRole("heading", { name: "Notification preferences unavailable" })).toBeVisible();
	unavailable = false;
	await page.getByRole("button", { name: "Retry loading preferences", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Choose what should notify you", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Choose projects", exact: true }).click();
	await expect(page.getByRole("grid", { name: "Choose where to turn on alerts", exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Retry loading preferences", exact: true })).toHaveCount(0);
});

test("UX43 job administration retries a transient snapshot failure using the actual authorized API", async ({ page }) => {
	await ensureBrowserOwner(page);
	let unavailable = true;
	await page.route("**/api/v1/jobs", async (route) => {
		if (unavailable) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "Synthetic queue snapshot outage" } }) });
		else await route.continue();
	});
	await page.goto("/admin/jobs");
	await expect(page.getByText("Job status is unavailable.", { exact: true })).toBeVisible();
	unavailable = false;
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByRole("grid", { name: "Platform jobs", exact: true })).toBeVisible();
	await expect(page.getByText("Job status is unavailable.", { exact: true })).toHaveCount(0);
});

test("UX44 installation health recovers after an outage without exposing credentials", async ({ page }) => {
	await ensureBrowserOwner(page);
	let unavailable = true;
	await page.route("**/api/v1/installation/settings", async (route) => {
		if (unavailable) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "Synthetic installation outage" } }) });
		else await route.continue();
	});
	await page.goto("/admin/installation");
	await expect(page.getByText("Installation status is unavailable.", { exact: true })).toBeVisible();
	unavailable = false;
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByRole("heading", { name: "Service health", exact: true })).toBeVisible();
	await expect(page.locator("main")).not.toContainText(process.env.PAYLOADBAY_ENCRYPTION_KEY!);
});

test("UX45 audit inspection retries its first page and refreshes the real authorized history", async ({ page }) => {
	await ensureBrowserOwner(page);
	let unavailable = true;
	await page.route("**/api/v1/audit?*", async (route) => {
		if (unavailable) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "Synthetic audit outage" } }) });
		else await route.continue();
	});
	await page.goto("/admin/audit");
	await expect(page.getByText("Audit history is unavailable.", { exact: true })).toBeVisible();
	unavailable = false;
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByRole("grid", { name: "Audit log", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Refresh", exact: true }).click();
	await expect(page.getByRole("grid", { name: "Audit log", exact: true })).toBeVisible();
});

test("UX46 organization usage retries a failed window and switches its actual UTC query", async ({ page }) => {
	const { browserOrganization } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const id = await browserOrganization(page);
	let unavailable = true;
	await page.route("**/api/v1/organizations/" + id + "/usage?*", async (route) => {
		if (unavailable) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "Synthetic usage outage" } }) });
		else await route.continue();
	});
	await page.goto("/organizations/" + id + "/usage");
	await expect(page.getByText("Usage is unavailable.", { exact: true })).toBeVisible();
	unavailable = false;
	await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
	await expect(page.getByRole("heading", { name: "Limits", exact: true })).toBeVisible();
	const changed = page.waitForResponse((response) => response.url().includes("/organizations/" + id + "/usage?") && response.ok());
	await page.getByRole("tablist", { name: "Usage window", exact: true }).getByRole("tab", { name: "7 days", exact: true }).click();
	const query = new URL((await changed).url()).searchParams;
	expect(new Date(query.get("to")!).getTime() - new Date(query.get("from")!).getTime()).toBe(168 * 3600000);
	await expect(page.getByRole("heading", { name: "Limits", exact: true })).toBeVisible();
});

test("UX47 passkey list recovery leaves normal passwordless account settings available", async ({ page }) => {
	await ensureBrowserOwner(page);
	let unavailable = true;
	await page.route("**/api/auth/passkey/list-user-passkeys", async (route) => {
		if (unavailable) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "UNAVAILABLE", message: "Synthetic passkey catalog outage" }) });
		else await route.continue();
	});
	await page.goto("/account");
	await expect(page.getByText("Couldn't load your passkeys", { exact: true })).toBeVisible();
	unavailable = false;
	await page.getByRole("button", { name: "Retry loading passkeys", exact: true }).click();
	await expect(page.getByText("No passkeys registered yet.", { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Add passkey", exact: true })).toBeEnabled();
});

test("UX48 cancelling organization-scoped workspace creation leaves the collection unchanged", async ({ page }) => {
	const { browserOrganization } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const id = await browserOrganization(page);
	const before = await (await page.request.get("/api/v1/workspaces")).json();
	await page.goto("/organizations/" + id);
	await page.getByRole("button", { name: "New workspace", exact: true }).click();
	let dialog = page.getByRole("dialog", { name: "New workspace" });
	await dialog.getByLabel("Name", { exact: true }).fill("Cancelled workspace");
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await page.getByRole("button", { name: "New workspace", exact: true }).click();
	dialog = page.getByRole("dialog", { name: "New workspace" });
	await expect(dialog).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	const after = await (await page.request.get("/api/v1/workspaces")).json();
	expect(after.map((workspace: { id: string }) => workspace.id).sort()).toEqual(before.map((workspace: { id: string }) => workspace.id).sort());
});

test("UX49 hidden instance customization preserves current settings", async ({ page }) => {
	await ensureBrowserOwner(page);
	const before = await (await page.request.get("/api/v1/email-settings")).json();
	const response = await page.goto("/admin/email");
	expect(response?.status()).toBe(404);
	const after = await (await page.request.get("/api/v1/email-settings")).json();
	expect(after).toEqual(before);
});

test("UX50 resource collections create scoped projects and preserve their lists when creation is cancelled", async ({ page }) => {
	const { browserOrganization } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const organizationId = await browserOrganization(page);
	await page.goto("/workspaces");
	await page.getByRole("button", { name: "New workspace", exact: true }).click();
	let dialog = page.getByRole("dialog", { name: "New workspace", exact: true });
	await chooseOption(dialog.getByRole("button", { name: new RegExp("Organization") }), organizationId);
	await dialog.getByLabel("Name", { exact: true }).fill("Collection workspace");
	await expect(dialog).toContainText("collection-workspace");
	await dialog.getByRole("button", { name: "Edit", exact: true }).click();
	await dialog.getByLabel("URL name", { exact: true }).fill("collection-review");
	await dialog.getByRole("button", { name: "Create workspace", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Collection workspace", exact: true })).toBeVisible();
	const workspaces = await (await page.request.get("/api/v1/workspaces")).json();
	const workspace = workspaces.find((item: { name: string }) => item.name === "Collection workspace");
	expect(workspace.organization_id).toBe(organizationId);
	expect(workspace.slug).toBe("collection-review");
	await page.goto("/workspaces");
	await page.getByRole("button", { name: "New workspace", exact: true }).click();
	await expect(dialog).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await page.getByRole("button", { name: "New workspace", exact: true }).click();
	await chooseOption(dialog.getByRole("button", { name: new RegExp("Organization") }), organizationId);
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await page.goto("/projects");
	// The empty list repeats the header's New project button.
	await page.getByRole("button", { name: "New project", exact: true }).first().click();
	dialog = page.getByRole("dialog", { name: "New project", exact: true });
	await chooseOption(dialog.getByRole("button", { name: new RegExp("Project workspace") }), workspace.id);
	await dialog.getByLabel("Name", { exact: true }).fill("Collection project");
	await dialog.getByRole("button", { name: "Edit", exact: true }).click();
	await dialog.getByLabel("URL name", { exact: true }).fill("collection-project");
	await dialog.getByRole("button", { name: "Create project", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Collection project", exact: true })).toBeVisible();
	await page.goto("/projects?workspace=" + workspace.id);
	await page.getByRole("searchbox", { name: "Search projects", exact: true }).fill("Collection project");
	await expect(page.getByRole("grid", { name: "Projects", exact: true }).getByRole("row").filter({ hasText: "Collection project" })).toBeVisible();
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await expect(dialog).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	const projects = await (await page.request.get("/api/v1/projects")).json();
	const project = projects.find((item: { name: string }) => item.name === "Collection project");
	expect(project.workspace_id).toBe(workspace.id);
	expect(projects.filter((item: { name: string }) => item.name === "Collection project")).toHaveLength(1);
	await page.goto("/workspaces/" + workspace.id);
	await page.getByRole("button", { name: "New project", exact: true }).first().click();
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await page.getByRole("button", { name: "New project", exact: true }).first().click();
	await expect(dialog).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await page.goto("/projects/" + project.id);
	await page.getByRole("button", { name: "Add HTTP endpoint", exact: true }).click();
	dialog = page.getByRole("dialog", { name: "New destination", exact: true });
	await dialog.getByLabel("Name (optional)", { exact: true }).fill("Cancelled destination");
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await page.goto("/projects/" + project.id + "/targets");
	await page.getByRole("button", { name: "New destination", exact: true }).first().click();
	await expect(dialog).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	expect(await (await page.request.get("/api/v1/projects/" + project.id + "/target-groups")).json()).toEqual([]);
});

test("UX51 notification modules support catalog creation, keyboard publishing, pause and version activation", async ({ page }) => {
	await ensureBrowserOwner(page);
	await page.goto("/admin/notification-channels");
	const before = await (await page.request.get("/api/v1/notification-channels")).json();
	await page.getByRole("button", { name: "New channel", exact: true }).click();
	let dialog = page.getByRole("dialog", { name: "New channel", exact: true });
	await dialog.getByLabel("Name", { exact: true }).fill("Cancelled module");
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	expect(await (await page.request.get("/api/v1/notification-channels")).json()).toEqual(before);
	await page.getByRole("button", { name: "New channel", exact: true }).click();
	dialog = page.getByRole("dialog", { name: "New channel", exact: true });
	await dialog.getByLabel("Name", { exact: true }).fill("Lifecycle email");
	await dialog.getByText("Webhook", { exact: true }).click();
	await expect(dialog.getByRole("radio", { name: /^Webhook/ })).toBeChecked();
	await dialog.getByText("Email", { exact: true }).click();
	await expect(dialog.getByRole("radio", { name: "Email" })).toBeChecked();
	await dialog.getByRole("button", { name: "Open editor", exact: true }).click();
	await expect(page).toHaveURL(/\/admin\/notification-channels\/new\?/);
	const editor = page.getByRole("textbox", { name: "Notification channel source", exact: true });
	const firstPublish = page.waitForResponse((response) => response.url().endsWith("/api/v1/notification-channels") && response.request().method() === "POST");
	await editor.focus();
	await page.keyboard.press("ControlOrMeta+s");
	expect((await firstPublish).status()).toBe(200);
	await expect(page).toHaveURL(/\/admin\/notification-channels\/[0-9a-f-]{36}$/);
	const channelId = new URL(page.url()).pathname.split("/").at(-1)!;
	let saved = await (await page.request.get("/api/v1/notification-channels/" + channelId)).json();
	expect(saved.name).toBe("Lifecycle email");
	expect(saved.activeVersion).toBe(1);
	const firstRevision = saved.activeRevisionId;
	await page.getByRole("button", { name: "Pause", exact: true }).click();
	await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
	expect((await (await page.request.get("/api/v1/notification-channels/" + channelId)).json()).enabled).toBe(false);
	await page.getByRole("button", { name: "Resume", exact: true }).click();
	await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
	const details = page.getByRole("tablist", { name: "Channel details", exact: true });
	await details.getByRole("tab", { name: "Settings", exact: true }).click();
	await page.getByLabel("Name", { exact: true }).fill("Lifecycle email updated");
	const secondPublish = page.waitForResponse((response) => response.url().endsWith("/api/v1/notification-channels") && response.request().method() === "POST");
	await editor.focus();
	await page.keyboard.press("ControlOrMeta+s");
	expect((await secondPublish).status()).toBe(200);
	await details.getByRole("tab", { name: "Settings", exact: true }).click();
	await expect(page.getByRole("button", { name: /Channel version/ })).toContainText("v2 · Active · Latest");
	await chooseOption(page.getByRole("button", { name: /Channel version/ }), firstRevision);
	await expect(page.getByRole("button", { name: "Make active", exact: true })).toBeEnabled();
	await page.getByRole("button", { name: "Make active", exact: true }).click();
	await expect(page.getByRole("button", { name: /Channel version/ })).toContainText("v1 · Active");
	saved = await (await page.request.get("/api/v1/notification-channels/" + channelId)).json();
	expect(saved.activeRevisionId).toBe(firstRevision);
	expect(saved.revisions).toHaveLength(2);
	await details.getByRole("tab", { name: "Preview", exact: true }).click();
	await page.getByRole("button", { name: "Send test email", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "Test queued" })).toContainText("A real test email goes to");
	await page.goto("/admin/notification-channels");
	await expect(page.getByRole("grid", { name: "Notification channels", exact: true })).toContainText("Lifecycle email updated");
});

test("UX52 overview recovers a failed snapshot and exposes the hourly graph values on hover", async ({ page }) => {
	const { commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	// The traffic summary only shows once a project exists; an empty instance gets the first-run guide.
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	expect((await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId: workspace.id, name: "Traffic summary", slug: "traffic-summary" } })).status()).toBe(200);
	let unavailable = true;
	await page.route(/\/api\/v1\/overview(\?|$)/, async (route) => {
		if (unavailable) await route.fulfill({ status: 503, contentType: "text/html", body: "<html><body>Synthetic reverse proxy outage</body></html>" });
		else await route.continue();
	});
	await page.goto("/");
	const failure = page.getByRole("alert").filter({ hasText: "Traffic summary unavailable" });
	await expect(failure.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
	await expect(failure).toContainText("The server didn't respond as expected");
	unavailable = false;
	await settledClick(failure.getByRole("button", { name: "Try again", exact: true }));
	const graph = page.getByRole("img", { name: /^24-hour traffic: .*incoming request/ });
	await expect(graph).toBeVisible();
	await expect(failure).toHaveCount(0);
	await graph.hover({ position: { x: 120, y: 100 } });
	await expect(graph.locator(".recharts-tooltip-wrapper")).toContainText("Accepted");
	// Series without traffic in the window are left out, so the empty chart lists the two leading outcomes.
	await expect(graph.locator(".recharts-tooltip-wrapper")).toContainText("Response only");
});

test("UX53 restoring an older version keeps already queued events on theirs", async ({ page }) => {
	const { browserOrganization, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	expect(workspace.organization_id).toBe(await browserOrganization(page));
	const projectResponse = await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Version controls", slug: "version-controls" } });
	expect(projectResponse.status()).toBe(200);
	const project = await projectResponse.json();
	const route = await createRoute(page, project.id, { name: "Versioned route", slug: "versioned" }, headers);
	await writeLegacyScripts(route.id, { ingress: { body: 'export async function POST(ctx: IngressContext): Promise<IngressDecision> { return ctx.accept({event:{body:ctx.request.body,contentType:ctx.request.contentType},response:{status:202,body:"Accepted"}}); }' } });
	const firstResponse = await publishOpenedFlow(page, headers, route.id, route.config_version);
	expect(firstResponse.status()).toBe(200);
	const first = await firstResponse.json();
	await page.goto("/projects/" + project.id + "/routes/" + route.id);
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.getByRole("button", { name: "Copy receiving URL" }).click();
	const endpoint = await (await page.request.get("/api/v1/endpoints/" + route.id)).json();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(endpoint.ingressUrl);
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=flow");
	const settings = await addFlowNode(page, "Set fields", "Respond");
	await settings.getByRole("button", { name: /Add field$/ }).click();
	await settings.getByRole("textbox", { name: "Field name", exact: true }).fill("kind");
	await settings.getByRole("button", { name: "Close", exact: true }).click();
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/processing")).json()).body).toContain("kind");

	const draftVersion = async (stage: string) => (await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/" + stage)).json()).version as number;

	const secondResponse = await page.request.post("/api/v1/endpoints/" + route.id + "/publications", { headers, data: { expectedVersion: first.version, draftVersions: { ingress: await draftVersion("ingress"), processing: await draftVersion("processing") } } });
	expect(secondResponse.status()).toBe(200);
	const second = await secondResponse.json();
	expect((await page.request.post(endpoint.ingressUrl, { data: "queued version fixture" })).status()).toBe(202);
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=versions");
	// Creating the route published version 1, so the two made here are 2 and 3.
	const versions = page.getByRole("complementary", { name: "Versions", exact: true });
	await expect(versions.getByText("Current", { exact: true })).toHaveCount(1);
	await page.getByRole("button", { name: "Actions for version 2", exact: true }).click();
	await page.getByRole("menuitem", { name: "Restore to draft", exact: true }).click();
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/processing")).json()).body).not.toContain("kind");
	await page.getByRole("button", { name: "Publish", exact: true }).click();
	const publish = page.getByRole("dialog", { name: "Publish version 4", exact: true });
	await publish.getByRole("button", { name: "Publish version 4", exact: true }).click();
	await expect(publish).toHaveCount(0, { timeout: 20000 });
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + route.id)).json()).activePublicationId).not.toBe(second.id);
	const events = await (await page.request.get("/api/v1/projects/" + project.id + "/events")).json();
	expect(events.items).toHaveLength(1);
	const history = await (await page.request.get("/api/v1/events/" + events.items[0].id)).json();
	expect(history.publicationId).toBe(second.id);
	expect(history.executions[0].publication_id).toBe(second.id);
	expect(history.executions[0].state).toBe("queued");
});

test("UX64 mobile middleware handles reorder with touch and retain keyboard alternatives", async ({ page }) => {
	const { commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId: workspace.id, name: "Touch order", slug: "touch-order" } })).json();
	for (const [position, name] of ["First policy", "Second policy"].entries()) {
		const result = await page.request.post("/api/v1/middleware", {
			headers: commandHeaders(),
			data: {
				scope: { type: "project", id: project.id },
				stage: "ingress",
				name,
				body: "return ctx.continue();",
				position,
				failurePolicy: "required",
				overridePolicy: "allowed",
			},
		});
		expect(result.status()).toBe(200);
	}

	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
	await cdp.send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36", platform: "Linux armv8l" });
	await page.goto("/code/project/" + project.id);
	const handle = page.getByRole("button", { name: "Drag Second policy", exact: true });
	await handle.scrollIntoViewIfNeeded();
	const source = await handle.boundingBox();
	const target = await page.getByRole("button", { name: "Drag First policy", exact: true }).boundingBox();
	expect(source).toBeTruthy();
	expect(target).toBeTruthy();

	const x = source!.x + source!.width / 2;
	const start = source!.y + source!.height / 2;
	const end = target!.y + 3;

	const order = async () => (await (await page.request.get("/api/v1/middleware?scopeType=project&scopeId=" + project.id)).json()).map((item: { name: string }) => item.name);

	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: start }] });
	await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: end }] });
	await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
	await expect.poll(order).toEqual(["First policy", "Second policy"]);

	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: start }] });
	await page.waitForTimeout(900);
	for (let step = 1; step <= 12; step++) {
		await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: start + ((end - start) * step) / 12 }] });
		await page.waitForTimeout(40);
	}

	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

	await expect.poll(order).toEqual(["Second policy", "First policy"]);
	// The file entry opens the middleware, whose settings keep the keyboard Move up / Move down controls.
	await page.getByRole("button", { name: "2 First policy", exact: true }).click();
	await page.getByRole("button", { name: "Move First policy up", exact: true }).click();
	await expect.poll(order).toEqual(["First policy", "Second policy"]);
	await page.screenshot({ path: test.info().outputPath("middleware-touch-order-mobile.png") });
	await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
	await page.setViewportSize({ width: 1440, height: 1000 });
	const mouseSource = await handle.boundingBox();
	const mouseTarget = await page.getByRole("button", { name: "Drag First policy", exact: true }).boundingBox();
	await page.mouse.move(mouseSource!.x + mouseSource!.width / 2, mouseSource!.y + mouseSource!.height / 2);
	await page.mouse.down();
	await page.mouse.move(mouseTarget!.x + mouseTarget!.width / 2, mouseTarget!.y + 3, { steps: 12 });
	await page.mouse.up();
	await expect.poll(order).toEqual(["Second policy", "First policy"]);
	await page.screenshot({ path: test.info().outputPath("middleware-handle-order-desktop.png") });

	await cdp.detach();
});

/** Clicks a button that a toast may cover on a phone, closing toasts that arrive in the meantime. */
async function clickPastToasts(page: Page, button: Locator) {
	const toasts = page.getByRole("region", { name: /notifications?\.$/ }).getByRole("alertdialog");
	await expect(async () => {
		// Use the keyboard: the close button can sit under page content while the stack animates.
		for (let open = await toasts.count(); open > 0; open--) {
			await toasts.first().getByRole("button", { name: "Close", exact: true }).focus();
			await page.keyboard.press("Enter");
		}

		await expect(toasts).toHaveCount(0, { timeout: 1000 });
		await button.click({ timeout: 2000 });
	}).toPass();
}

test("UX65 secret rotation pins stages independently and cancelled forms discard plaintext", async ({ page }) => {
	const { commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId: workspace.id, name: "Secret rotation", slug: "secret-rotation" } })).json();
	const endpoint = await createRoute(page, project.id, { name: "Rotation route", slug: "rotation-route" }, commandHeaders());
	await page.goto("/projects/" + project.id + "/routes/" + endpoint.id + "?section=secrets");
	const create = page.getByRole("dialog", { name: "New secret", exact: true });
	for (const dismiss of ["cancel", "escape"]) {
		await page.getByRole("button", { name: "New secret", exact: true }).click();
		await expect(create.getByLabel("Secret value", { exact: true })).toHaveValue("");
		await create.getByLabel("Secret key", { exact: true }).fill("DISCARDED_KEY");
		await create.getByLabel("Secret value", { exact: true }).fill("discarded-synthetic-value");
		if (dismiss === "cancel") await create.getByRole("button", { name: "Cancel", exact: true }).click();
		else await page.keyboard.press("Escape");
		await expect(create).toHaveCount(0);
	}

	const environment = create;
	for (const dismiss of ["cancel", "escape"]) {
		await page.getByRole("button", { name: "New secret", exact: true }).click();
		await environment.getByRole("radio", { name: "From .env", exact: true }).click();
		await expect(environment.getByLabel("Environment text", { exact: true })).toHaveValue("");
		await environment.getByLabel("Environment text", { exact: true }).fill("DISCARDED_KEY=discarded-synthetic-value");
		await environment.getByRole("checkbox", { name: "Processing" }).press("Space");
		if (dismiss === "cancel") await environment.getByRole("button", { name: "Cancel", exact: true }).click();
		else await page.keyboard.press("Escape");
		await expect(environment).toHaveCount(0);
	}

	expect(await (await page.request.get("/api/v1/secrets?scopeType=project&scopeId=" + project.id)).json()).toEqual([]);

	const rowMenu = async (key: string) => {
		await page.getByRole("button", { name: "Actions for " + key, exact: true }).click();

		return page.getByRole("menu", { name: "Actions for " + key, exact: true });
	};

	await page.getByRole("button", { name: "New secret", exact: true }).click();
	await expect(create.getByLabel("Secret key", { exact: true })).toHaveValue("");
	await expect(create.getByLabel("Secret value", { exact: true })).toHaveValue("");
	await create.getByLabel("Secret key", { exact: true }).fill("SHARED_KEY");
	await create.getByLabel("Secret value", { exact: true }).fill("synthetic-version-1");
	await create.getByRole("checkbox", { name: "Processing" }).press("Space");
	await clickPastToasts(page, create.getByRole("button", { name: "Create secret", exact: true }));
	await expect(create).toHaveCount(0);
	await (await rowMenu("SHARED_KEY")).getByRole("menuitem", { name: /^Rotate value…/ }).click();
	const rotate = page.getByRole("dialog", { name: "Rotate SHARED_KEY", exact: true });
	await expect(rotate.getByLabel("New value", { exact: true })).toHaveValue("");
	await rotate.getByLabel("New value", { exact: true }).fill("synthetic-version-2");
	// Only the draft reads this secret, so nothing goes live and there is no old value to keep accepting.
	await expect(rotate.getByText("only its draft uses v1", { exact: false })).toBeVisible();
	await expect(rotate.getByRole("radiogroup", { name: "Keep accepting the old value" })).toHaveCount(0);
	await clickPastToasts(page, rotate.getByRole("button", { name: "Rotate and switch 1 route", exact: true }));
	await expect(rotate).toHaveCount(0);
	await expect(page.getByRole("alertdialog", { name: "SHARED_KEY v2 created" }).last()).toContainText("1 draft updated; live after you publish.");

	const versions = await (await page.request.get("/api/v1/secrets?scopeType=project&scopeId=" + project.id)).json();
	expect(versions).toHaveLength(2);
	expect(JSON.stringify(versions)).not.toContain("synthetic-version-");
	const second = versions.find((item: { version: number }) => item.version === 2);
	await (await rowMenu("SHARED_KEY")).getByRole("menuitem", { name: "Change availability…", exact: true }).click();
	const availability = page.getByRole("dialog", { name: "Change availability of SHARED_KEY", exact: true });
	await expect(availability.getByRole("checkbox", { name: "Ingress" })).toBeChecked();
	await expect(availability.getByRole("checkbox", { name: "Processing" })).not.toBeChecked();
	await availability.getByRole("checkbox", { name: "Processing" }).press("Space");
	await clickPastToasts(page, availability.getByRole("button", { name: "Save", exact: true }));
	await expect(availability).toHaveCount(0);

	await page.getByRole("button", { name: "New secret", exact: true }).click();
	await create.getByLabel("Secret key", { exact: true }).fill("LEGACY_KEY");
	await create.getByLabel("Secret value", { exact: true }).fill("synthetic-legacy-1");
	await clickPastToasts(page, create.getByRole("button", { name: "Create secret", exact: true }));
	await expect(create).toHaveCount(0);
	await (await rowMenu("LEGACY_KEY")).getByRole("menuitem", { name: /^Remove from this route/ }).click();
	// Unbound secrets show Add on the row instead of in the menu.
	await page.getByRole("button", { name: "Add LEGACY_KEY to this route", exact: true }).click();
	const add = page.getByRole("dialog", { name: "Add LEGACY_KEY to this route", exact: true });
	const ingress = add.getByRole("checkbox", { name: "Ingress" });
	await expect(ingress).toBeChecked();
	await ingress.press("Space");
	await expect(ingress).not.toBeChecked();
	// Each secret change on a route confirms with a toast, which can cover the dialog on a phone.
	await clickPastToasts(page, add.getByRole("button", { name: "Add to route", exact: true }));
	await expect(add).toHaveCount(0);
	const legacy = (await (await page.request.get("/api/v1/secrets?scopeType=project&scopeId=" + project.id)).json()).find((item: { name: string }) => item.name === "LEGACY_KEY");
	// Secret changes save into the draft at once; the footer lists them as unpublished.
	await expect(page.getByText(/unpublished change/)).toBeVisible();
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + endpoint.id + "/drafts/ingress")).json()).secret_bindings).toEqual({ SHARED_KEY: second.id });
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + endpoint.id + "/drafts/processing")).json()).secret_bindings).toEqual({ SHARED_KEY: second.id, LEGACY_KEY: legacy.id });
});

test("UX77 OAuth providers are edited in the dashboard while SMTP stays deployment-only", async ({ page }) => {
	await ensureBrowserOwner(page);
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto("/admin/installation");
	await page.getByRole("button", { name: "Add provider", exact: true }).click();
	let dialog = page.getByRole("dialog", { name: "Add provider", exact: true });
	await dialog.locator("[data-slot=select-trigger]").first().click();
	await page.getByRole("option", { name: "Discord", exact: true }).click();
	await expect(dialog.locator("[data-slot=select-trigger]").first()).toContainText("Discord");
	await dialog.locator("[data-slot=select-trigger]").first().click();
	await page.getByRole("option", { name: "Amazon Cognito", exact: true }).click();
	await expect(dialog.getByLabel("User pool ID", { exact: true })).toBeVisible();
	await dialog.getByLabel("Cognito domain", { exact: true }).fill("fixture.auth.us-east-1.amazoncognito.com");
	await dialog.locator("[data-slot=select-trigger]").first().click();
	await page.getByRole("option", { name: "Microsoft", exact: true }).click();
	await dialog.getByLabel("Tenant ID", { exact: true }).fill("organizations");
	await dialog.locator("[data-slot=select-trigger]").first().click();
	await page.getByRole("option", { name: "PayPal", exact: true }).click();
	await dialog.getByRole("button", { name: "Environment" }).click();
	await page.getByRole("option", { name: "Live", exact: true }).click();
	await dialog.locator("[data-slot=select-trigger]").first().click();
	await page.getByRole("option", { name: "Google", exact: true }).click();
	await dialog.getByLabel("Client ID", { exact: true }).fill("synthetic-review-client");
	await dialog.getByLabel("Client secret", { exact: true }).fill("synthetic-review-secret");
	await dialog.getByRole("button", { name: "Add provider", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole("list", { name: "Sign-in providers" })).toContainText("synthetic-review-client");
	await page.setViewportSize({ width: 390, height: 844 });
	await page.evaluate(() => window.scrollTo(0, 700));
	const chrome = page.getByRole("banner");
	await expect(chrome).toBeInViewport();
	const background = await chrome.locator(":scope > div").evaluate((element) => getComputedStyle(element).backgroundColor);
	expect(background).not.toBe("rgba(0, 0, 0, 0)");
	expect(background).not.toMatch(/\/\s*0?\.\d+\)/);
	await page.screenshot({ path: "/tmp/pab-mobile-review-header.png", animations: "disabled" });
	const settings = await (await page.request.get("/api/v1/installation/settings")).json();
	expect(JSON.stringify(settings)).not.toContain("synthetic-review-secret");
	expect(settings.configuration.settings.oauth.google.secretConfigured).toBe(true);
	expect(settings.configuration.settings.smtp).toBeUndefined();
	expect((await (await page.request.get("/api/v1/onboarding")).json()).oauthProviders).toEqual(["google"]);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole("button", { name: "Actions for Google", exact: true }).click();
	await page.getByRole("menu", { name: "Actions for Google", exact: true }).getByRole("menuitem", { name: "Edit provider", exact: true }).click();
	dialog = page.getByRole("dialog", { name: "Edit Google", exact: true });
	await expect(dialog.getByLabel("Client secret", { exact: true })).toHaveValue("");
	await expect(dialog).toBeInViewport();
	await page.screenshot({ path: "/tmp/pab-audit-oauth-mobile.png", animations: "disabled" });
	await dialog.getByRole("button", { name: "Save provider", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await page.getByRole("button", { name: "Actions for Google", exact: true }).click();
	await page.getByRole("menu", { name: "Actions for Google", exact: true }).getByRole("menuitem", { name: "Remove provider", exact: true }).click();
	await page.getByRole("alertdialog", { name: "Remove Google sign-in?" }).getByRole("button", { name: "Remove provider", exact: true }).click();
	await expect(page.getByText("None added", { exact: true })).toBeVisible();
});

// The switch saves on change and is disabled while the request is in flight, so only the completed PUT proves the policy was stored.
async function toggleSecurityPolicy(page: Page, organizationId: string) {
	const stored = page.waitForResponse((response) => response.url().endsWith("/api/v1/organizations/" + organizationId + "/security") && response.request().method() === "PUT");
	await page.getByText("Require a passkey", { exact: true }).click();
	expect((await stored).ok()).toBe(true);
	await expect(page.getByRole("switch", { name: /Require a passkey/ })).toBeEnabled();
}

test("UX79 organization owner can require passkeys after enrolling their device", async ({ page, context }) => {
	const { commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const client = await context.newCDPSession(page);
	await client.send("WebAuthn.enable");
	await client.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			transport: "internal",
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	await page.goto("/account");
	await page.getByRole("button", { name: "Add passkey", exact: true }).click();
	const enroll = page.getByRole("dialog", { name: "Add passkey", exact: true });
	await enroll.getByLabel("Passkey name", { exact: true }).fill("Organization device");
	await enroll.getByRole("button", { name: "Add passkey", exact: true }).click();
	await expect(enroll).toHaveCount(0);
	await expect(page.getByRole("list", { name: "Your passkeys" })).toContainText("Organization device");
	const organization = (await (await page.request.get("/api/v1/organizations")).json())[0];
	await page.setViewportSize({ width: 390, height: 844 });

	let unavailable = true;
	await page.route("**/api/v1/organizations/" + organization.id + "/security", (route) => (unavailable && route.request().method() === "GET" ? route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Synthetic settings outage" } } }) : route.continue()));
	await page.goto("/organizations/" + organization.id + "/security");
	await expect(page.getByRole("button", { name: "Retry security settings", exact: true })).toBeVisible();
	unavailable = false;
	await page.getByRole("button", { name: "Retry security settings", exact: true }).click();
	const breadcrumbs = page.getByRole("navigation", { name: "Breadcrumbs", exact: true });
	// Inside the organization scope its breadcrumb leads to the organization's overview.
	await expect(breadcrumbs.getByRole("link", { name: organization.name, exact: true })).toHaveAttribute("href", "/organizations/" + organization.id);
	await expect(page.getByRole("heading", { name: "Security", exact: true })).toBeVisible();

	const switchBox = await page.locator('[data-slot="switch-control"]').boundingBox();
	const labelBox = await page.getByText("Require a passkey", { exact: true }).boundingBox();
	expect(switchBox!.x).toBeGreaterThan(labelBox!.x + labelBox!.width);
	expect(Math.abs(switchBox!.y + switchBox!.height / 2 - (labelBox!.y + labelBox!.height / 2))).toBeLessThan(3);
	await toggleSecurityPolicy(page, organization.id);
	const saved = await (await page.request.get("/api/v1/organizations/" + organization.id + "/security")).json();
	expect(saved.requirePasskey).toBe(true);
	await page.screenshot({ path: "/tmp/pab-audit-passkey-mobile.png", fullPage: true, animations: "disabled" });
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.screenshot({ path: "/tmp/pab-mobile-review-passkey-desktop.png", animations: "disabled" });
	await page.setViewportSize({ width: 390, height: 844 });
	const keys = await (await page.request.get("/api/auth/passkey/list-user-passkeys")).json();
	const removed = await page.request.post("/api/auth/passkey/delete-passkey", { headers: commandHeaders(), data: { id: keys[0].id } });
	expect(removed.status()).toBe(400);
	expect((await removed.json()).message).toContain("requires at least one registered passkey");
	const still = await (await page.request.get("/api/auth/passkey/list-user-passkeys")).json();
	expect(still).toHaveLength(1);
	await toggleSecurityPolicy(page, organization.id);
	expect((await (await page.request.get("/api/v1/organizations/" + organization.id + "/security")).json()).requirePasskey).toBe(false);
});

test("UX85 installation editing persists policy, changes public onboarding and confirms retention", async ({ page }) => {
	await ensureBrowserOwner(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/admin/installation");
	await chooseOption(page.getByRole("button", { name: /Registration/ }), "organization");
	await expect.poll(async () => (await (await page.request.get("/api/v1/onboarding")).json()).registrationEnabled).toBe(true);
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	let dialog = page.getByRole("dialog", { name: "Edit limits and retention", exact: true });
	await dialog.getByRole("textbox", { name: "Maximum request size (KB)" }).fill("0.5");
	await dialog.getByRole("textbox", { name: "Time to accept a request (seconds)" }).fill("1.5");
	await dialog.getByRole("textbox", { name: "Default delivery attempts" }).fill("2");
	await dialog.getByRole("textbox", { name: "Keep completed events (days)" }).fill("30");
	await page.screenshot({ path: "/tmp/pab-settings-mobile-edit.png", animations: "disabled" });
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	dialog = page.getByRole("dialog", { name: "Delete old event history?", exact: true });
	await expect(dialog).toContainText("permanently deleted");
	await dialog.getByRole("button", { name: "Back to settings", exact: true }).click();
	await page.getByRole("dialog", { name: "Edit limits and retention", exact: true }).getByRole("button", { name: "Save", exact: true }).click();
	await page.getByRole("dialog", { name: "Delete old event history?", exact: true }).getByRole("button", { name: "Save and delete old events", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "Delete old event history?", exact: true })).toHaveCount(0);
	const saved = await (await page.request.get("/api/v1/installation/settings")).json();
	expect(saved.configuration.settings.bodyLimit).toBe(512);
	expect(saved.configuration.settings.maxAttempts).toBe(2);
	expect(saved.configuration.settings.ingressDeadlineMs).toBe(1500);
	expect((await (await page.request.get("/api/v1/onboarding")).json()).registrationEnabled).toBe(true);
	const { commandHeaders } = await import("../helpers/browser-auth.ts");
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Live settings", slug: "live-settings" } })).json();
	const endpoint = await createRoute(page, project.id, { name: "Bounded route", slug: "bounded-route" }, headers);
	expect(endpoint.ingress_key).toBeTruthy();
	const oversized = await page.request.post("/ingress/" + endpoint.ingress_key, { data: "x".repeat(600) });
	expect(oversized.status()).toBe(413);

	await page.reload();
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	dialog = page.getByRole("dialog", { name: "Edit limits and retention", exact: true });
	await expect(dialog.getByRole("textbox", { name: "Maximum request size (KB)" })).toHaveValue("0.5");
	await expect(dialog.getByText("SMTP", { exact: true })).toHaveCount(0);
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.screenshot({ path: "/tmp/pab-settings-desktop-edit.png", animations: "disabled" });
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("UX91 signing out of other devices asks first, keeps this device and recovers from a failure", async ({ page, browser }) => {
	await ensureBrowserOwner(page);
	const other = await browser.newContext({ baseURL: String(test.info().project.use.baseURL) });
	try {
		const otherPage = await other.newPage();
		await clearLoginCooldown();
		await signInBrowser(otherPage, "browser@example.test");
		expect((await otherPage.request.get("/api/v1/me")).status()).toBe(200);
		let failing = true;
		await page.route("**/api/auth/revoke-other-sessions", async (route) => {
			if (failing) await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Synthetic outage" }) });
			else await route.continue();
		});
		await page.goto("/account");
		await expect(page.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Sign out of all other devices", exact: true }).click();
		const dialog = page.getByRole("alertdialog", { name: "Sign out of all other devices?" });
		await expect(dialog).toBeVisible();
		await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		expect((await otherPage.request.get("/api/v1/me")).status()).toBe(200);
		await page.getByRole("button", { name: "Sign out of all other devices", exact: true }).click();
		await dialog.getByRole("button", { name: "Sign out other devices", exact: true }).click();
		await expect(page.getByRole("alertdialog", { name: "Couldn't sign out other devices" })).toContainText("You're still signed in on your devices.");
		await expect(dialog).toBeVisible();
		expect((await otherPage.request.get("/api/v1/me")).status()).toBe(200);
		failing = false;
		await dialog.getByRole("button", { name: "Sign out other devices", exact: true }).click();
		await expect(page.getByRole("alertdialog", { name: "Signed out of other devices" })).toContainText("You're still signed in here.");
		await expect(dialog).toHaveCount(0);
		expect((await otherPage.request.get("/api/v1/me")).status()).toBe(401);
		expect((await page.request.get("/api/v1/me")).status()).toBe(200);
		await expect(page.getByRole("heading", { name: "Account settings", exact: true })).toBeVisible();
	} finally {
		await other.close();
	}
});

test("UX92 signing out everywhere ends this session and returns to sign-in", async ({ page }) => {
	await ensureBrowserOwner(page);
	await page.goto("/account");
	await page.getByRole("button", { name: "Sign out everywhere", exact: true }).click();
	const dialog = page.getByRole("alertdialog", { name: "Sign out everywhere?" });
	await expect(dialog).toBeVisible();
	await dialog.getByRole("button", { name: "Sign out everywhere", exact: true }).click();
	await expect(page).toHaveURL(/\/login/);
	expect((await page.request.get("/api/v1/me")).status()).toBe(401);
});

test("UX93 usage shows used of limit for finite limits only, warns near the limit and keeps unlimited as text", async ({ page }) => {
	const { browserOrganization } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const id = await browserOrganization(page);
	const metrics = Object.fromEntries(["ingress.recorded", "ingress.accepted", "execution.created", "execution.replayed", "processing.attempt.started", "delivery.attempt.started", "execution.succeeded", "execution.failed"].map((metric) => [metric, { lifetime: "0", window: "0" }]));
	const compute = {
		runs: "0",
		cpuMs: "0",
		wallMs: "0",
		memoryMibMs: "0",
	};
	const window = { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" };
	let month: { used: string; extra: { limit: string | null } | null } = { used: "8500", extra: null };
	let plan: OrganizationPlan | null = null;
	let limits: { workspaces: number | null; projects: number | null; admission: unknown } = { workspaces: 5, projects: 2, admission: { limit: 100, ...window } };
	await page.route("**/api/v1/organizations/" + id + "/usage?*", async (route) => {
		await route.fulfill({
			contentType: "application/json",
			body: JSON.stringify({
				organizationId: id,
				from: window.from,
				to: window.to,
				metrics,
				compute: { lifetime: compute, window: compute },
				months: [],
				resources: { workspaces: 4, projects: 2 },
				admission: { ...window, used: "10" },
				currentMonth: { ...window, ...month },
			}),
		});
	});
	await page.route("**/api/v1/organizations/" + id + "/policy", async (route) => {
		await route.fulfill({
			contentType: "application/json",
			body: JSON.stringify({
				organizationId: id,
				deploymentMode: "self_hosted",
				version: 1,
				limits,
				processingConcurrency: 4,
				plan,
			}),
		});
	});
	await page.goto("/organizations/" + id + "/usage");
	const workspaces = page.getByRole("meter", { name: "Workspaces" });
	await expect(workspaces).toHaveAttribute("aria-valuenow", "4");
	await expect(workspaces).toHaveAttribute("aria-valuemax", "5");
	await expect(workspaces).toHaveAttribute("aria-valuetext", "4 of 5 workspaces, close to the limit");
	await expect(workspaces).toHaveClass(/meter--warning/);
	const projects = page.getByRole("meter", { name: "Projects" });
	await expect(projects).toHaveAttribute("aria-valuetext", "2 of 2 projects, limit reached");
	await expect(projects).toHaveClass(/meter--danger/);
	const accepted = page.getByRole("meter", { name: "Accepted requests in the configured window" });
	await expect(accepted).toHaveAttribute("aria-valuetext", "10 of 100 accepted requests");
	await expect(accepted).toHaveClass(/meter--accent/);
	await expect(page.getByText("4 of 5", { exact: true })).toBeVisible();
	limits = { workspaces: null, projects: null, admission: null };
	await page.reload();
	await expect(page.getByText("Unlimited", { exact: true })).toHaveCount(3);
	await expect(page.getByRole("meter")).toHaveCount(0);
	plan = planPresets.free;
	await page.reload();
	await expect(page.getByText("Free plan", { exact: true })).toBeVisible();
	const events = page.getByRole("meter", { name: "Events this month" });
	await expect(events).toHaveAttribute("aria-valuetext", "8,500 of 10,000 events, close to the limit");
	await expect(events).toHaveClass(/meter--warning/);
	await expect(page.getByText("Starts again on February 1 (UTC)", { exact: true })).toBeVisible();
	await expect(page.getByText("3 days", { exact: true })).toBeVisible();
	for (const [next, note, color] of [
		[{ used: "8500", extra: { limit: null } }, "after that, extra events are charged on top of the plan", "warning"],
		[{ used: "8500", extra: { limit: "5000" } }, "after that, up to 5,000 extra events are charged on top of the plan", "warning"],
		[{ used: "8500", extra: { limit: "0" } }, "extra events are turned off", "warning"],
		[{ used: "12000", extra: { limit: null } }, "2,000 extra events, charged on top of the plan", "warning"],
		[{ used: "15000", extra: { limit: "5000" } }, "5,000 of 5,000 allowed extra events, charged on top of the plan", "danger"],
	] as const) {
		month = next;
		await page.reload();
		await expect(page.getByText(`Starts again on February 1 (UTC) · ${note}`, { exact: true })).toBeVisible();
		await expect(events).toHaveClass(new RegExp(`meter--${color}`));
	}
});

test("UX94 table loading shows a labelled placeholder that stays still for reduced motion", async ({ page }) => {
	await ensureBrowserOwner(page);
	await page.emulateMedia({ reducedMotion: "reduce" });

	let release: () => void = () => {};

	const gate = new Promise<void>((resolve) => (release = resolve));
	await page.route("**/api/v1/events?*", async (route) => {
		await gate;
		await route.continue();
	});
	await page.goto("/events");
	const status = page.getByRole("status").filter({ hasText: "Loading stored events…", visible: true });
	await expect(status).toBeVisible();
	await expect(status).toHaveAttribute("aria-busy", "true");
	const skeleton = status.locator(".skeleton").first();
	await expect(skeleton).toBeVisible();
	expect(await skeleton.evaluate((element) => getComputedStyle(element, "::after").animationName)).toBe("none");
	release();
	await expect(status).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Events", exact: true })).toBeVisible();
});
