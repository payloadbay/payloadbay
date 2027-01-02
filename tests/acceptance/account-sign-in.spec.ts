import { test, expect } from "../helpers/browser-test.ts";
import { resetBrowserData } from "../helpers/browser-data.ts";
import { ensureBrowserInstallation, ensureBrowserOwner } from "../helpers/browser-auth.ts";

test.beforeEach(resetBrowserData);

test("customers manage connected sign-in methods and restart authentication on desktop and mobile", async ({ page }) => {
	await ensureBrowserOwner(page);
	let unavailable = true;
	let connected = true;
	let needsLogin = false;
	const connections: { provider: string; callbackURL: string }[] = [];
	await page.route("**/api/v1/onboarding", (route) => route.fulfill(unavailable ? { status: 503, json: { error: { message: "Temporarily unavailable" } } } : { json: { registrationEnabled: false, oauthProviders: ["google", "github"] } }));
	await page.route("**/api/auth/list-accounts", (route) => route.fulfill({ json: connected ? [{ id: "synthetic-github-account", providerId: "github", accountId: "synthetic-subject" }] : [] }));
	await page.route("**/api/auth/link-social", async (route) => {
		connections.push(route.request().postDataJSON());
		await route.fulfill(needsLogin ? { status: 401, json: { message: "Sign in again before linking an identity provider" } } : { json: { url: "", redirect: false } });
	});
	await page.route("**/api/auth/unlink-account", async (route) => {
		expect(route.request().postDataJSON()).toEqual({ accountId: "synthetic-github-account" });
		connected = false;
		await route.fulfill({ json: { status: true } });
	});
	await page.goto("/account");
	await expect(page.getByRole("button", { name: "Retry loading sign-in methods", exact: true })).toBeVisible();
	unavailable = false;
	await page.getByRole("button", { name: "Retry loading sign-in methods", exact: true }).click();
	const githubActions = page.getByRole("button", { name: "Actions for GitHub", exact: true });
	await expect(githubActions).toBeVisible();
	for (const width of [390, 1440]) {
		await page.setViewportSize({ width, height: 1000 });
		await expect(githubActions).toBeVisible();
		await expect(page.getByText("Connected", { exact: true })).toBeVisible();
		await expect(page.getByRole("button", { name: "Connect Google", exact: true })).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await page.evaluate(() => window.scrollTo(0, 0));
		expect((await page.getByRole("banner").boundingBox())?.y).toBe(0);
		await page.screenshot({ path: test.info().outputPath(`connected-sign-in-${width}.png`), fullPage: true, animations: "disabled" });
	}

	await page.getByRole("button", { name: "Connect Google", exact: true }).click();
	await expect.poll(() => connections.length).toBe(1);
	expect(connections[0]).toEqual({ provider: "google", callbackURL: new URL("/account", page.url()).href });
	await githubActions.click();
	await page.getByRole("menuitem", { name: "Disconnect", exact: true }).click();
	const disconnect = page.getByRole("alertdialog", { name: "Disconnect GitHub?", exact: true });
	await disconnect.getByRole("button", { name: "Disconnect", exact: true }).click();
	await expect(disconnect).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Connect GitHub", exact: true })).toBeVisible();
	needsLogin = true;
	await page.getByRole("button", { name: "Connect Google", exact: true }).click();
	await expect(page.getByRole("button", { name: "Sign in again to connect Google", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Sign in again to connect Google", exact: true }).click();
	await expect(page).toHaveURL(/\/login\?returnTo=\/account$/);
	await expect(page.getByLabel("Email address")).toBeVisible();
});

test("the sign-in form keeps the address out of the URL before its script has loaded", async ({ page: setup, browser }) => {
	await ensureBrowserInstallation(setup);
	const visitor = await browser.newContext({ baseURL: String(test.info().project.use.baseURL), javaScriptEnabled: false });
	try {
		const page = await visitor.newPage();
		await page.goto("/login");
		await page.getByLabel("Email address").fill("early@example.test");
		const [submitted] = await Promise.all([page.waitForRequest((request) => request.isNavigationRequest() && request.method() === "POST"), page.getByRole("button", { name: "Send sign-in code", exact: true }).click()]);
		expect(submitted.url()).not.toContain("early");
		await expect(page.getByRole("heading", { name: "Sign in to Payload Bay", exact: true })).toBeVisible();
		expect(page.url()).not.toContain("early");
	} finally {
		await visitor.close();
	}
});
