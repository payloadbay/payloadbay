import { chooseOption } from "../helpers/select-option.ts";
import { test, expect } from "../helpers/browser-test.ts";
import type { Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { resetBrowserData } from "../helpers/browser-data.ts";

test.beforeEach(resetBrowserData);

async function revealedKey(page: Page) {
	const label = await page.getByRole("dialog", { name: "Save your API key", exact: true }).locator('[aria-label^="API key: "]').getAttribute("aria-label");

	return label!.slice("API key: ".length);
}

async function confirmKeySaved(page: Page) {
	const dialog = page.getByRole("dialog", { name: "Save your API key", exact: true });
	await dialog.getByRole("button", { name: "I saved this API key", exact: true }).click();
	await expect(dialog).toHaveCount(0);
}

test("U156a API reference renders using installation-local assets and specification", async ({ page, baseURL }) => {
	const remote: string[] = [];
	const origin = new URL(baseURL!).origin;
	page.on("request", (request) => {
		if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== origin) remote.push(new URL(request.url()).origin);
	});
	const specification = page.waitForResponse((response) => response.url().endsWith("/api/openapi.json"));
	const response = await page.goto("/docs/api");
	expect(response?.status()).toBe(200);
	await expect(page.getByRole("region", { name: "Introduction", exact: true }).getByRole("heading", { name: "Payload Bay API", exact: true })).toBeVisible();
	expect((await specification).status()).toBe(200);
	expect(remote).toEqual([]);
	const controls = await page.locator("body").ariaSnapshot();
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.getByRole("region", { name: "Introduction", exact: true }).getByRole("heading", { name: "Payload Bay API", exact: true })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.screenshot({ path: test.info().outputPath("api-reference-mobile.png"), animations: "disabled" });
	await writeFile(test.info().outputPath("api-reference-controls.txt"), controls);
	const longHeading = page.getByRole("heading", { name: "Get organization request protection", exact: true });
	await longHeading.scrollIntoViewIfNeeded();
	const headingBounds = await longHeading.boundingBox();
	expect(headingBounds!.x).toBeGreaterThanOrEqual(0);
	expect(headingBounds!.x + headingBounds!.width).toBeLessThanOrEqual(390);
	expect(await longHeading.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
	await page.screenshot({ path: test.info().outputPath("api-reference-long-heading-mobile.png"), animations: "disabled" });
});

test("U156b Scalar sends real scoped Bearer requests and rejects the same token after revocation", async ({ page, browser, baseURL }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];

	const create = async (name: string, slug: string) => {
		const response = await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId: workspace.id, name, slug } });
		expect(response.status()).toBe(200);

		return response.json();
	};

	const visible = await create("API token project", "api-token-project");
	await create("Hidden from API token", "hidden-from-api-token");
	const created = await page.request.post("/api/v1/tokens", {
		headers: commandHeaders(),
		data: {
			scope: { type: "project", id: visible.id },
			name: "Synthetic docs review",
			permissions: ["metadata.read"],
			expiresAt: new Date(Date.now() + 86400000).toISOString(),
		},
	});
	expect(created.status()).toBe(200);
	const credential = await created.json();
	expect(typeof credential.secret === "string").toBe(true);
	const owner = await browser.newContext({ baseURL, storageState: await page.context().storageState() });
	await page.context().clearCookies();
	try {
		await page.goto("/docs/api");
		await page.getByRole("textbox", { name: "Bearer Token", exact: true }).fill(credential.secret);
		await page.getByRole("complementary", { name: "Sidebar for Payload Bay API" }).getByRole("link", { name: "Projects", exact: true }).click();
		await page.getByRole("complementary", { name: "Sidebar for Payload Bay API" }).getByRole("link", { name: "List projects HTTP Method: GET", exact: true }).click();
		await page.getByRole("button", { name: "Test Request (get /api/v1/projects)", exact: true }).click();

		const send = async () => {
			const [response] = await Promise.all([page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/projects" && response.request().method() === "GET"), page.getByRole("button", { name: /^Send get request to / }).click()]);

			return response;
		};

		const result = await send();
		expect(result.status()).toBe(200);
		expect(result.request().headers().authorization === "Bearer " + credential.secret).toBe(true);
		expect((await result.json()).map((project: { name: string }) => project.name)).toEqual(["API token project"]);
		expect(await page.evaluate((secret) => Object.values(localStorage).some((value) => value.includes(secret)), credential.secret)).toBe(false);
		const revoked = await owner.request.delete("/api/v1/tokens", { headers: commandHeaders(), data: { scope: { type: "project", id: visible.id }, id: credential.id } });
		expect(revoked.status()).toBe(204);
		expect((await send()).status()).toBe(401);
	} finally {
		await owner.close();
	}
});

test("U156c mobile account help opens the local reference and returns to the signed-in overview", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId: workspace.id, name: "Docs navigation", slug: "docs-navigation" } });
	expect(project.status()).toBe(200);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/");
	await page.getByRole("button", { name: "Toggle navigation", exact: true }).click();
	await page.getByRole("button", { name: "Account menu", exact: true }).click();
	const menu = page.getByRole("menu", { name: "Account menu", exact: true });
	await expect(menu).toBeVisible();
	await expect(menu.getByRole("menuitem", { name: "API documentation", exact: true })).toHaveCount(1);
	await menu.getByRole("menuitem", { name: "API documentation", exact: true }).click();
	await expect(page.getByRole("region", { name: "Introduction", exact: true }).getByRole("heading", { name: "Payload Bay API", exact: true })).toBeVisible();
	await page.getByRole("link", { name: "Open Payload Bay", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
	await expect(page.getByRole("list", { name: "Projects", exact: true })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("K01 personal settings creates a show-once API key and revokes it", async ({ page, request }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.goto("/account");
	await page.getByRole("link", { name: "Manage personal API keys", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Personal API keys", exact: true })).toBeVisible();
	await expect(page.getByLabel("Key scope", { exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "New API key", exact: true }).click();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog", { name: "New API key", exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "New API key", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "New API key", exact: true });
	await dialog.getByLabel("Name", { exact: true }).fill("Review automation");
	await chooseOption(dialog.getByRole("button", { name: /Expires/ }), "7");
	await dialog.getByText("Read only", { exact: true }).click();
	await expect(dialog.getByRole("radio", { name: /^Read only/ })).toBeChecked();
	await dialog.getByRole("button", { name: "Create API key", exact: true }).click();
	const secret = await revealedKey(page);
	expect(/^pb_[A-Za-z0-9_-]{43}$/.test(secret)).toBe(true);
	const response = await request.get("/api/v1/projects", { headers: { authorization: "Bearer " + secret } });
	expect(response.status()).toBe(200);
	await confirmKeySaved(page);
	const row = page.getByRole("row").filter({ hasText: "Review automation" });
	await expect(row).toBeVisible();
	await expect(row).toContainText("pb_…" + secret.slice(-4));
	await page.reload();
	await expect(row).toContainText("pb_…" + secret.slice(-4));
	await expect(row).not.toContainText("Never");
	await expect(page.getByRole("columnheader", { name: "Last used", exact: true })).toBeVisible();
	const keys = await (await page.request.get("/api/v1/tokens?scopeType=personal")).json();
	const saved = keys.find((key: { name: string }) => key.name === "Review automation");
	const remaining = new Date(saved.expires_at).getTime() - Date.now();
	expect(remaining).toBeGreaterThan(6.9 * 86400000);
	expect(remaining).toBeLessThanOrEqual(7 * 86400000);

	const openRevoke = async () => {
		await row.getByRole("button", { name: "Actions for Review automation", exact: true }).click();
		await page.getByRole("menu", { name: "Actions for Review automation", exact: true }).getByRole("menuitem", { name: "Revoke key" }).click();
	};

	const confirm = page.getByRole("alertdialog", { name: "Revoke Review automation?", exact: true });
	await openRevoke();
	await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
	expect((await request.get("/api/v1/projects", { headers: { authorization: "Bearer " + secret } })).status()).toBe(200);
	await openRevoke();
	await page.keyboard.press("Escape");
	await expect(confirm).toHaveCount(0);
	await openRevoke();
	await confirm.getByRole("button", { name: "Revoke key", exact: true }).click();
	await expect(confirm).toHaveCount(0);
	await expect(row).toHaveCount(0);
	await page.getByRole("button", { name: "Show 1 revoked key", exact: true }).click();
	await expect(row).toContainText("Revoked");
	expect((await request.get("/api/v1/projects", { headers: { authorization: "Bearer " + secret } })).status()).toBe(401);
	await page.setViewportSize({ width: 390, height: 844 });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("K01b keys without a stored identifier or use say so, also on phones", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const key = {
		permissions: ["metadata.read"],
		workspace_ids: null,
		expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
		revoked_at: null,
		created_at: new Date().toISOString(),
	};
	await page.route(/\/api\/v1\/tokens\?/, (route) =>
		route.fulfill({
			json: [
				{
					...key,
					id: "a",
					name: "Older key",
					key_prefix: null,
					key_last_four: null,
					last_used_at: null,
				},
				{
					...key,
					id: "b",
					name: "Unused key",
					key_prefix: "pb_",
					key_last_four: "a1b2",
					last_used_at: null,
				},
				{
					...key,
					id: "c",
					name: "Busy key",
					key_prefix: "pb_",
					key_last_four: "c3d4",
					last_used_at: new Date(Date.now() - 2 * 3600000).toISOString(),
				},
			],
		}),
	);
	await page.goto("/account/api-keys");

	const row = (name: string) => page.getByRole("row").filter({ hasText: name });

	await expect(row("Older key").getByText("Not recorded", { exact: true })).toHaveCount(2);
	await expect(row("Unused key")).toContainText("pb_…a1b2");
	await expect(row("Unused key")).toContainText("Never");
	await expect(row("Busy key")).toContainText("pb_…c3d4");
	await expect(row("Busy key")).toContainText("2 hr");

	await page.setViewportSize({ width: 390, height: 844 });

	const card = (name: string) => page.getByRole("listitem").filter({ hasText: name });

	await expect(card("Older key")).toContainText("Key end not recorded");
	await expect(card("Older key")).toContainText("Last use not recorded");
	await expect(card("Unused key")).toContainText("Never used");
	await expect(card("Busy key")).toContainText("pb_…c3d4");
	await expect(card("Busy key")).toContainText("Used 2 hr");
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("K02 organization settings automatically scopes a key to that organization", async ({ page, request }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const organization = (await (await page.request.get("/api/v1/organizations")).json())[0];
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const otherOrganizationResponse = await page.request.post("/api/v1/organizations", { headers: commandHeaders(), data: { parentId: (await (await page.request.get("/api/v1/me")).json()).instanceId, name: "Other company", slug: "other-company" } });
	expect(otherOrganizationResponse.status()).toBe(200);
	const otherOrganization = await otherOrganizationResponse.json();
	const hiddenResponse = await page.request.post("/api/v1/workspaces", { headers: commandHeaders(), data: { parentId: otherOrganization.id, name: "Excluded workspace", slug: "excluded-workspace" } });
	expect(hiddenResponse.status()).toBe(200);
	const hidden = await hiddenResponse.json();

	const createProject = async (parentId: string, name: string, slug: string) => {
		const result = await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId, name, slug } });
		expect(result.status()).toBe(200);

		return result.json();
	};

	const visible = await createProject(workspace.id, "Allowed integration", "allowed-integration");
	await createProject(hidden.id, "Excluded integration", "excluded-integration");
	await page.goto(`/organizations/${organization.id}`);
	await page.getByRole("link", { name: "API keys", exact: true }).click();
	await expect(page.getByRole("heading", { name: "API keys", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "New API key", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "New API key", exact: true });
	await dialog.getByLabel("Name", { exact: true }).fill("Workspace integration");
	await expect(dialog.getByLabel("Key scope", { exact: true })).toHaveCount(0);
	await dialog.getByText("Read only", { exact: true }).click();
	await expect(dialog.getByRole("radio", { name: /^Read only/ })).toBeChecked();
	await dialog.getByRole("button", { name: "Create API key", exact: true }).click();
	const secret = await revealedKey(page);
	const headers = { authorization: "Bearer " + secret };
	const projects = await request.get("/api/v1/projects", { headers });
	expect(projects.status()).toBe(200);
	expect((await projects.json()).map((item: { id: string }) => item.id)).toEqual([visible.id]);
	expect(await (await request.get(`/api/v1/projects?workspaceId=${hidden.id}`, { headers })).json()).toEqual([]);
	await confirmKeySaved(page);
	await expect(page.getByRole("row").filter({ hasText: "Workspace integration" })).toBeVisible();
});

for (const level of ["workspace", "project"] as const) {
	test("K03 " + level + " keys automatically stay inside their creation context", async ({ page, request }) => {
		const { ensureBrowserOwner, commandHeaders, browserOrganization } = await import("../helpers/browser-auth.ts");
		await ensureBrowserOwner(page);
		const headers = commandHeaders();
		const organizationId = await browserOrganization(page);
		const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: organizationId, name: "Scoped key workspace", slug: "scoped-key-workspace" } })).json();
		const other = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: organizationId, name: "Outside key workspace", slug: "outside-key-workspace" } })).json();
		const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Key project", slug: "key-project" } })).json();
		const sibling = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Sibling project", slug: "sibling-project" } })).json();
		await page.request.post("/api/v1/projects", { headers, data: { parentId: other.id, name: "Outside project", slug: "outside-project" } });
		await page.goto(level === "workspace" ? "/workspaces/" + workspace.id + "/api-keys" : "/projects/" + project.id + "/api-keys");
		await page.getByRole("button", { name: "New API key", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "New API key", exact: true });
		await expect(dialog.getByLabel("Key scope", { exact: true })).toHaveCount(0);
		await dialog.getByLabel("Name", { exact: true }).fill("Context automation");
		await dialog.getByText("Read only", { exact: true }).click();
		await expect(dialog.getByRole("radio", { name: /^Read only/ })).toBeChecked();
		await dialog.getByRole("button", { name: "Create API key", exact: true }).click();
		const secret = await revealedKey(page);
		const authorization = { authorization: "Bearer " + secret };
		const response = await request.get("/api/v1/projects", { headers: authorization });
		expect(response.status()).toBe(200);
		expect((await response.json()).map((item: { id: string }) => item.id).sort()).toEqual((level === "workspace" ? [project.id, sibling.id] : [project.id]).sort());
		expect(await (await request.get("/api/v1/projects?workspaceId=" + other.id, { headers: authorization })).json()).toEqual([]);
	});
}

test("K04 a custom personal key enforces its reduced permissions without changing the account", async ({ page, request }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const projectResponse = await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId: workspace.id, name: "Custom key project", slug: "custom-key-project" } });
	expect(projectResponse.status()).toBe(200);
	const project = await projectResponse.json();
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/account/api-keys");
	await page.getByRole("button", { name: "New API key", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "New API key", exact: true });
	await dialog.getByLabel("Name", { exact: true }).fill("Custom review access");
	// The presets fill in the permissions; Custom opens them for editing.
	await dialog.getByText("Full access", { exact: true }).click();
	await expect(dialog.getByRole("radio", { name: "Full access", exact: true })).toBeChecked();
	await dialog.getByText("Custom", { exact: true }).click();
	await expect(dialog.getByRole("radio", { name: /^Custom/ })).toBeChecked();
	const replay = dialog.getByRole("checkbox", { name: "Replay events", exact: true });
	await expect(replay).toBeChecked();
	await dialog.getByText("Read only", { exact: true }).click();
	await expect(dialog.getByRole("radio", { name: /^Read only/ })).toBeChecked();
	await expect(replay).not.toBeChecked();
	const permission = dialog.getByRole("checkbox", { name: "View events and configuration", exact: true });
	await expect(permission).toBeChecked();
	// Editing a single permission makes the choice Custom.
	await dialog.getByRole("group", { name: "Events", exact: true }).getByText("View events and configuration", { exact: true }).click();
	await expect(permission).not.toBeChecked();
	await expect(dialog.getByRole("radio", { name: /^Custom/ })).toBeChecked();
	await dialog.getByRole("group", { name: "Events", exact: true }).getByText("View events and configuration", { exact: true }).click();
	await expect(permission).toBeChecked();
	await permission.press("Space");
	await expect(permission).not.toBeChecked();
	await dialog.getByRole("button", { name: "Create API key", exact: true }).click();
	const secret = await revealedKey(page);
	const restricted = { authorization: "Bearer " + secret };
	const visible = await request.get("/api/v1/projects", { headers: restricted });
	expect(visible.status()).toBe(200);
	expect(await visible.json()).toEqual([]);
	expect((await request.get("/api/v1/projects/" + project.id, { headers: restricted })).status()).toBe(403);
	expect((await page.request.get("/api/v1/projects")).status()).toBe(200);
	const saved = (await (await page.request.get("/api/v1/tokens?scopeType=personal")).json()).find((item: { name: string; permissions: string[] }) => item.name === "Custom review access");
	expect(saved.permissions).not.toContain("metadata.read");
	const me = await (await page.request.get("/api/v1/me")).json();
	const forbiddenScope = await page.request.post("/api/v1/tokens", {
		headers: commandHeaders(),
		data: {
			scope: { type: "instance", id: me.instanceId },
			name: "Unsupported instance key",
			permissions: ["metadata.read"],
			expiresAt: new Date(Date.now() + 86400000).toISOString(),
		},
	});
	expect(forbiddenScope.status()).toBe(400);
	await confirmKeySaved(page);
});
