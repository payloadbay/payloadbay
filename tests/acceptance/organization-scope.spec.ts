import type { Page } from "@playwright/test";
import { test, expect } from "../helpers/browser-test.ts";
import { resetBrowserData } from "../helpers/browser-data.ts";
import { browserOrganization, commandHeaders, ensureBrowserOwner, joinBrowserUser } from "../helpers/browser-auth.ts";

test.beforeEach(resetBrowserData);

async function create(page: Page, kind: "organizations" | "workspaces" | "projects", parentId: string, name: string) {
	const response = await page.request.post("/api/v1/" + kind, { headers: commandHeaders(), data: { parentId, name, slug: name.toLowerCase().replaceAll(" ", "-") } });
	expect(response.status()).toBe(200);

	return (await response.json()) as { id: string };
}

/** "Aardvark" sorts first and holds one project; the organization from the setup holds two. */
async function seedOrganizations(page: Page) {
	await ensureBrowserOwner(page);
	const main = await browserOrganization(page);
	const mainName = ((await (await page.request.get("/api/v1/organizations")).json()) as { id: string; name: string }[])[0].name;
	const instance = (await (await page.request.get("/api/v1/me")).json()).instanceId;
	const mainWorkspace = await create(page, "workspaces", main, "Main space");
	const shop = await create(page, "projects", mainWorkspace.id, "Shop");
	await create(page, "projects", mainWorkspace.id, "Billing");
	const small = await create(page, "organizations", instance, "Aardvark");
	const smallWorkspace = await create(page, "workspaces", small.id, "Burrow");
	const ants = await create(page, "projects", smallWorkspace.id, "Ants");

	return {
		main,
		mainName,
		mainWorkspace: mainWorkspace.id,
		shop: shop.id,
		small: small.id,
		smallWorkspace: smallWorkspace.id,
		ants: ants.id,
		instance: instance as string,
	};
}

const sidebar = (page: Page) => page.getByRole("navigation", { name: /navigation$/ }).first();

test("Overview, Projects and Workspaces follow the organization selected at the top", async ({ page }) => {
	const seed = await seedOrganizations(page);
	await page.setViewportSize({ width: 1440, height: 900 });

	// A fresh browser starts where most projects are, not with the first name.
	const overview = page.waitForRequest((request) => request.url().includes("/api/v1/overview?"));
	await page.goto("/");
	expect(new URL((await overview).url()).searchParams.get("organizationId")).toBe(seed.main);
	await expect(page.getByText(`All projects in ${seed.mainName} · last 24 hours`, { exact: true })).toBeVisible();
	await expect(page.getByRole("list", { name: "Projects", exact: true }).getByRole("link", { name: /Shop/ })).toBeVisible();
	await expect(page.getByRole("list", { name: "Projects", exact: true }).getByRole("link", { name: /Ants/ })).toHaveCount(0);

	await page.goto("/projects");
	await expect(page.getByRole("row", { name: /Shop/ })).toBeVisible();
	await expect(page.getByRole("row", { name: /Ants/ })).toHaveCount(0);
	await expect(sidebar(page).getByRole("link", { name: /^Projects/ })).toContainText("2");

	// Switching stays on the page and changes it together with the sidebar counts.
	await page.getByRole("button", { name: "Switch organization", exact: true }).first().click();
	await page.getByRole("menuitem", { name: /^Aardvark/ }).click();
	await expect(page).toHaveURL(new RegExp(`/projects\\?organization=${seed.small}$`));
	await expect(page.getByRole("row", { name: /Ants/ })).toBeVisible();
	await expect(page.getByRole("row", { name: /Shop/ })).toHaveCount(0);
	await expect(sidebar(page).getByRole("link", { name: /^Projects/ })).toContainText("1");

	// The choice is remembered, and the dialogs start in it.
	await page.goto("/workspaces");
	await expect(page.getByRole("row", { name: /Burrow/ })).toBeVisible();
	await expect(page.getByRole("row", { name: /Main space/ })).toHaveCount(0);
	await page.getByRole("button", { name: "New workspace", exact: true }).click();
	await expect(page.getByRole("dialog").getByRole("button", { name: /Organization/ })).toContainText("Aardvark");
	await page.keyboard.press("Escape");
	await page.goto("/projects");
	await page.getByRole("button", { name: "New project", exact: true }).click();
	await expect(page.getByRole("dialog").getByRole("button", { name: /workspace/i })).toContainText("Burrow");
	await page.keyboard.press("Escape");

	// Links into the other organization switch to it.
	await page.goto("/projects?workspace=" + seed.mainWorkspace);
	await expect(page.getByRole("row", { name: /Shop/ })).toBeVisible();
	await page.goto("/projects/" + seed.ants);
	await expect(page.getByRole("heading", { name: "Ants", exact: true })).toBeVisible();
	await page.goto("/projects");
	await expect(page.getByRole("row", { name: /Ants/ })).toBeVisible();

	await page.goto("/projects?organization=00000000-0000-4000-8000-000000000000");
	await expect(page.getByRole("heading", { name: "Organization not found" })).toBeVisible();

	// An organization the person has left is forgotten.
	expect((await page.request.delete("/api/v1/organizations/" + seed.small, { headers: commandHeaders() })).status()).toBe(200);
	await page.goto("/projects");
	await expect(page.getByRole("row", { name: /Shop/ })).toBeVisible();

	// A new organization starts with its first workspace.
	const fresh = await create(page, "organizations", seed.instance, "Fresh");
	await page.goto("/?organization=" + fresh.id);
	await expect(page.getByText("Create the first workspace", { exact: true })).toBeVisible();
	await page.getByRole("link", { name: "Open workspaces", exact: true }).click();
	await expect(page.getByText("Create the first workspace", { exact: true })).toBeVisible();
	await page.goto("/projects");
	await expect(page.getByText("Create the first workspace", { exact: true })).toBeVisible();
});

test("organization and workspace overviews show their own numbers and link to their own events", async ({ page }) => {
	const seed = await seedOrganizations(page);
	const asked: string[] = [];
	await page.route(/\/api\/v1\/overview\?/, async (route) => {
		asked.push(new URL(route.request().url()).search);
		const response = await route.fetch();
		const data = await response.json();
		data.totals = {
			...data.totals,
			events: 10,
			eventsNeedingAttention: 8,
			eventsFailed: 8,
			eventsRetrying: 0,
		};
		await route.fulfill({ response, json: data });
	});

	for (const [path, query, filter, chip] of [
		[`/organizations/${seed.small}`, `?organizationId=${seed.small}`, `organization=${seed.small}`, ""],
		[`/workspaces/${seed.mainWorkspace}`, `?workspaceId=${seed.mainWorkspace}`, `workspace=${seed.mainWorkspace}`, "Workspace: Main space"],
	]) {
		for (const width of [390, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			await page.goto(path);
			await expect(page.getByText("Incoming requests", { exact: true }).first()).toBeVisible();
			expect(asked.at(-1)).toBe(query);
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		}

		await page.getByRole("link", { name: "Review failed events", exact: true }).click();
		await expect(page).toHaveURL(new RegExp(`/events\\?tab=attention&range=24h&${filter}`));
		if (!chip) {
			await expect(page.getByRole("button", { name: "Switch organization", exact: true }).first()).toBeVisible();
			continue;
		}

		await page.getByRole("button", { name: "Remove filter " + chip, exact: true }).click();
		await expect(page).not.toHaveURL(new RegExp(filter));
	}

	const both = await page.request.get(`/api/v1/overview?organizationId=${seed.main}&workspaceId=${seed.mainWorkspace}`);
	expect(both.status()).toBe(400);
	expect((await page.request.get(`/api/v1/events?organizationId=${seed.small}`)).status()).toBe(200);
	expect((await page.request.get(`/api/v1/events/replay-selection?organizationId=${seed.small}`)).status()).toBe(200);
	await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("Events follows the organization selected at the top", async ({ page }) => {
	const seed = await seedOrganizations(page);
	await page.setViewportSize({ width: 1440, height: 900 });
	const listed: URLSearchParams[] = [];
	page.on("request", (request) => {
		const url = new URL(request.url());
		if (url.pathname === "/api/v1/events") listed.push(url.searchParams);
	});

	await page.goto("/events?range=24h");
	await expect.poll(() => listed.at(-1)?.get("organizationId")).toBe(seed.main);
	await page.getByRole("button", { name: "Switch organization", exact: true }).first().click();
	await page.getByRole("menuitem", { name: /^Aardvark/ }).click();
	await expect(page).toHaveURL(new RegExp(`/events\\?organization=${seed.small}$`));
	await expect.poll(() => listed.at(-1)?.get("organizationId")).toBe(seed.small);

	// The choice is remembered, and a link to a project of the other organization selects that one.
	await page.goto("/events");
	await expect.poll(() => listed.at(-1)?.get("organizationId")).toBe(seed.small);
	await page.goto("/events?project=" + seed.shop);
	await expect.poll(() => listed.at(-1)?.get("projectId")).toBe(seed.shop);
	await page.getByRole("button", { name: "Remove filter Project: Shop", exact: true }).click();
	await expect.poll(() => listed.at(-1)?.get("organizationId")).toBe(seed.main);
});

test("someone invited to one project sees it on every page without an organization", async ({ page }) => {
	const seed = await seedOrganizations(page);
	const guest = await joinBrowserUser(page, { type: "project", id: seed.shop }, "guest@example.test", "viewer");

	await guest.goto("/");
	await expect(guest.getByText("Projects shared with you · last 24 hours", { exact: true })).toBeVisible();
	await expect(guest.getByRole("button", { name: "Switch organization" })).toHaveCount(0);
	await guest.goto("/projects");
	await expect(guest.getByRole("row", { name: /Shop/ })).toBeVisible();
	expect((await guest.request.get("/api/v1/overview?organizationId=" + seed.main)).status()).toBe(200);
	expect((await guest.request.get("/api/v1/overview?organizationId=" + seed.small)).status()).toBe(403);
	await guest.context().close();
});
