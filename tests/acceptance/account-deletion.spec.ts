import type { Browser, Page } from "@playwright/test";
import { test, expect } from "../helpers/browser-test.ts";
import { clearLoginCooldown, resetBrowserData } from "../helpers/browser-data.ts";
import { browserOrganization, commandHeaders, ensureBrowserOwner, signInBrowser } from "../helpers/browser-auth.ts";
import { rolePermissions } from "../../packages/domain/src/authorization.ts";

test.beforeEach(resetBrowserData);

const leaver = "leaver@example.test";

/** Invites `email` as another owner of the organization and accepts with a session of its own. */
async function joinAsOwner(page: Page, browser: Browser, organizationId: string, email: string) {
	const scope = { type: "organization", id: organizationId };
	const invited = await page.request.post("/api/v1/invitations", { headers: commandHeaders(), data: { scope, email, grants: [{ scope, role: "owner", permissions: rolePermissions.owner }] } });
	expect(invited.status()).toBe(200);
	const token = ((await invited.json()).url as string).match(/[A-Za-z0-9_-]{43}/)![0];
	const context = await browser.newContext({ baseURL: String(test.info().project.use.baseURL) });
	const other = await context.newPage();
	await signInBrowser(other, email);
	expect((await other.request.post("/api/v1/invitations/accept", { headers: commandHeaders(), data: { token } })).status()).toBe(200);

	return other;
}

test("a person deletes their account, their work stays as Deleted user and the address can join again", async ({ page, browser }) => {
	await ensureBrowserOwner(page);
	const organization = await browserOrganization(page);
	const other = await joinAsOwner(page, browser, organization, leaver);
	const headers = commandHeaders();
	const key = await other.request.post("/api/v1/tokens", {
		headers,
		data: {
			scope: { type: "organization", id: organization },
			name: "Deploy key",
			permissions: ["metadata.read"],
			expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
		},
	});
	expect(key.ok()).toBe(true);

	await other.goto("/account");
	const open = other.getByRole("button", { name: "Delete account", exact: true });
	const dialog = other.getByRole("alertdialog", { name: "Delete your account?", exact: true });
	for (const width of [390, 1440]) {
		await other.setViewportSize({ width, height: 900 });
		await open.click();
		await expect(dialog.getByRole("list", { name: "Stops working" })).toContainText("Deploy key · API key in");
		await expect(dialog).toContainText("What you made stays");
		expect(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await other.screenshot({ path: test.info().outputPath(`delete-account-${width}.png`), animations: "disabled" });
		await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
		await expect(dialog).toHaveCount(0);
	}

	await open.click();
	await dialog.getByRole("button", { name: "Delete account", exact: true }).click();
	await expect(other).toHaveURL(/\/login$/);
	await expect(other.getByText("Your account was deleted", { exact: true })).toBeVisible();
	expect((await other.request.get("/api/v1/me")).status()).toBe(401);
	await other.context().close();

	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(`/organizations/${organization}/audit?operation=membership.removed`);
	await expect(page.getByRole("row", { name: "Membership removed" })).toContainText("Deleted user");
	await page.getByRole("button", { name: /Actor$/ }).click();
	await expect(page.getByRole("option", { name: /^Deleted user \(…/ })).toBeVisible();
	await page.keyboard.press("Escape");

	await clearLoginCooldown();
	const again = await joinAsOwner(page, browser, organization, leaver);
	const tokens = await (await again.request.get("/api/v1/tokens?scopeType=personal")).json();
	expect(tokens).toEqual([]);
	await again.context().close();
});

test("the only owner sees which places need another owner and gets there with one click", async ({ page }) => {
	await ensureBrowserOwner(page);
	const organization = await browserOrganization(page);
	const name = ((await (await page.request.get("/api/v1/organizations")).json()) as { id: string; name: string }[]).find((item) => item.id === organization)!.name;
	expect((await page.request.delete("/api/v1/me", { headers: commandHeaders() })).status()).toBe(409);

	for (const width of [390, 1440]) {
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/account");
		await page.getByRole("button", { name: "Delete account", exact: true }).click();
		const dialog = page.getByRole("alertdialog", { name: "Your account can't be deleted yet", exact: true });
		await expect(dialog.getByRole("link", { name: "Open members of This instance", exact: true })).toHaveAttribute("href", "/admin/members");
		await expect(dialog.getByRole("button", { name: "Delete account", exact: true })).toBeDisabled();
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await page.screenshot({ path: test.info().outputPath(`delete-account-blocked-${width}.png`), animations: "disabled" });
		await dialog.getByRole("link", { name: "Open members of " + name, exact: true }).click();
		await expect(page).toHaveURL(new RegExp(`/organizations/${organization}/members$`));
	}
});

test("the dialog recovers from failures and asks for a fresh sign-in", async ({ page }) => {
	await ensureBrowserOwner(page);
	const answer = {
		signedInRecently: true,
		blockedBy: [],
		apiKeys: Array.from({ length: 7 }, (_, index) => ({ id: `key-${index}`, name: `Key ${index + 1}`, scope: { type: "project", id: "project", name: "Shop" } })),
		cranes: [{ id: "crane", name: null, project: { id: "project", name: "Shop" } }],
	};
	let loads = 0;
	await page.route("**/api/v1/me/deletion", (route) => (++loads === 1 ? route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Temporarily unavailable", correlationId: "fixture" } } }) : route.fulfill({ json: answer })));
	await page.route("**/api/v1/me", (route) => {
		if (route.request().method() !== "DELETE") return route.fallback();
		answer.signedInRecently = false;

		return route.fulfill({ status: 403, json: { error: { code: "fresh_sign_in_required", message: "Sign in again before deleting your account", correlationId: "fixture" } } });
	});

	await page.goto("/account");
	await page.getByRole("button", { name: "Delete account", exact: true }).click();
	const dialog = page.getByRole("alertdialog", { name: "Delete your account?", exact: true });
	await expect(dialog.getByRole("button", { name: "Delete account", exact: true })).toBeDisabled();
	await dialog.getByRole("button", { name: "Try again", exact: true }).click();
	await expect(dialog.getByRole("listitem")).toHaveCount(6);
	await expect(dialog).toContainText("and 3 more");

	// The sign-in got too old while the dialog was open: the refusal turns the action into a fresh sign-in.
	await dialog.getByRole("button", { name: "Delete account", exact: true }).click();
	await expect(page.getByText("Couldn't delete your account", { exact: true })).toBeVisible();
	await expect(dialog.getByText("Sign in again to continue", { exact: true })).toBeVisible();

	let signOuts = 0;
	await page.route("**/api/auth/sign-out", (route) => (++signOuts === 1 ? route.fulfill({ status: 503, json: { message: "Temporarily unavailable" } }) : route.fallback()));
	await dialog.getByRole("button", { name: "Sign in again", exact: true }).click();
	await expect(page.getByText("Couldn't restart sign-in", { exact: true })).toBeVisible();
	await dialog.getByRole("button", { name: "Sign in again", exact: true }).click();
	await expect(page).toHaveURL(/\/login\?returnTo=\/account$/);
	await page.unrouteAll({ behavior: "ignoreErrors" });
});
