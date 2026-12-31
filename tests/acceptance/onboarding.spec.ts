import { saveInstallationConfiguration } from "../../packages/domain/src/installation-configuration.ts";
import { test as base, expect, captureBrowserCoverage, settledClick } from "../helpers/browser-test.ts";
import type { Page } from "@playwright/test";
import { nextFixture } from "../helpers/next-fixture.ts";
import { identity, setupSecret, fixtureConfig } from "../helpers/auth-fixtures.ts";
import { bootstrapOwner } from "../../packages/domain/src/bootstrap.ts";
import { runOnce } from "../../apps/worker/node_modules/graphile-worker/dist/index.js";
import { platformJobTask } from "../../apps/worker/src/tasks/platform-job.ts";

const test = base.extend<{ installation: Parameters<Parameters<typeof nextFixture>[0]>[0] & { page: Page } }>({
	installation: [
		async ({ page }, use) => {
			await nextFixture(async (f) => use({ ...f, page }));
		},
		{ timeout: 120000 },
	],
});

test("FT06b a verified new customer creates an organization through the mobile setup flow", async ({ installation: f }) => {
	const { page } = f;
	try {
		await identity(f.db, "operator");
		await bootstrapOwner(f.pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		const installation = (await f.db.query("SELECT id FROM payloadbay.installation WHERE singleton")).rows[0];
		await saveInstallationConfiguration(f.pool, { userId: "operator" }, installation.id, fixtureConfig(f), { version: 0, settings: { registrationPolicy: "organization" } });
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(f.url + "/login");
		await expect(page.getByRole("heading", { name: "Sign in to Payload Bay" })).toBeVisible();
		await page.getByLabel("Email address").fill("customer-browser@example.test");
		await page.getByRole("button", { name: "Send sign-in code", exact: true }).click();
		await expect(page.getByLabel("Sign-in code")).toBeVisible();
		await runOnce({
			pgPool: f.pool,
			noHandleSignals: true,
			concurrency: 1,
			taskList: { platform_job: platformJobTask(f.pool, fixtureConfig(f)) },
		});
		const messages = await (await fetch(f.mailUrl + "/api/v1/messages")).json();
		const message = await (await fetch(f.mailUrl + "/api/v1/message/" + messages.messages[0].ID)).json();
		const otp = message.Text.match(/\b\d{6}\b/)?.[0];
		expect(otp).toBeTruthy();
		await page.getByLabel("Sign-in code").fill(otp!);
		await page.getByRole("button", { name: "Sign in", exact: true }).click();
		await expect(page).toHaveURL(f.url + "/onboarding");
		// Somebody who was invited but has no access yet can still start an organization of their own.
		await f.db.query("INSERT INTO payloadbay.admission(installation_id,user_id) SELECT $1,id FROM auth.\"user\" WHERE email='customer-browser@example.test'", [installation.id]);
		await page.goto(f.url + "/");
		await expect(page.getByText("No projects shared with you", { exact: true })).toBeVisible();
		await page.getByRole("link", { name: "Create organization", exact: true }).click();
		await expect(page).toHaveURL(f.url + "/onboarding");
		let onboardingUnavailable = true;
		await page.route("**/api/v1/onboarding", async (route) => {
			if (onboardingUnavailable && route.request().method() === "GET") await route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Temporary setup outage" } } });
			else await route.continue();
		});
		await page.reload();
		await expect(page.getByRole("heading", { name: "Organization setup unavailable", exact: true })).toBeVisible();
		await captureBrowserCoverage(page);
		onboardingUnavailable = false;
		await settledClick(page.getByRole("button", { name: "Try again", exact: true }));
		await page.getByLabel("Organization name").fill("Customer company");
		await page.getByRole("button", { name: "Create organization", exact: true }).click();
		await expect(page).toHaveURL(f.url + "/");
		await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
		const me = await (await page.request.get(f.url + "/api/v1/me")).json();
		expect(me.permissions).toEqual([]);
		const organizations = await (await page.request.get(f.url + "/api/v1/organizations")).json();
		expect(organizations.map((organization: { name: string }) => organization.name)).toEqual(["Customer company"]);
		await expect(page.getByRole("button", { name: "New project", exact: true })).toBeVisible();
		await page.getByRole("button", { name: "New project", exact: true }).click();
		const newProject = page.getByRole("dialog", { name: "New project", exact: true });
		await newProject.getByLabel("Name", { exact: true }).fill("First project");
		await newProject.getByRole("button", { name: "Create project", exact: true }).click();
		await expect(page).toHaveURL(/\/projects\/[0-9a-f-]+$/);
		await expect(page.getByRole("heading", { name: "First project", exact: true })).toBeVisible();
		// The setup checklist starts with the destination: the app's URL in one dialog, then the New route dialog follows with it chosen.
		await expect(page.getByText("Get your first event through", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Add HTTP endpoint", exact: true }).click();
		const newDestination = page.getByRole("dialog", { name: "New destination", exact: true });
		await newDestination.getByLabel("Your app's webhook URL", { exact: true }).fill("https://app.example.test/webhooks");
		await newDestination.getByLabel("Name (optional)", { exact: true }).fill("Customer app");
		await newDestination.getByRole("button", { name: "Create destination", exact: true }).click();
		await expect(newDestination).toHaveCount(0);
		const newRoute = page.getByRole("dialog", { name: "New route", exact: true });
		await expect(newRoute).toContainText("Customer app");
		await newRoute.getByLabel("Name", { exact: true }).fill("First webhook");
		await newRoute.getByRole("button", { name: "Create route", exact: true }).click();
		await expect(page).toHaveURL(/\/projects\/[0-9a-f-]+\/routes\/[0-9a-f-]+$/);
		await expect(page.getByRole("heading", { name: "First webhook", exact: true })).toBeVisible();
		await page.screenshot({
			path: test.info().outputPath("customer-workspace-mobile.png"),
			fullPage: true,
			animations: "disabled",
			timeout: 5000,
		});
	} finally {
		await page.goto("about:blank");
	}
});
