import type { LicenseState } from "../../packages/contracts/src/editions.ts";
import { developmentLicenses } from "../../packages/domain/src/ee/development-licenses.ts";
import { browserOrganization, commandHeaders, ensureBrowserOwner } from "../helpers/browser-auth.ts";
import { resetBrowserData } from "../helpers/browser-data.ts";
import { expect, test } from "../helpers/browser-test.ts";

test.beforeEach(resetBrowserData);

test("ED10 an owner sees what Free leaves out, activates a license and removes it again", async ({ page }) => {
	await ensureBrowserOwner(page);
	expect((await page.request.delete("/api/v1/installation/license", { headers: commandHeaders() })).status()).toBe(200);
	const organization = await browserOrganization(page);

	for (const [name, viewport] of [
		["desktop", { width: 1280, height: 900 }],
		["mobile", { width: 390, height: 844 }],
	] as const) {
		await page.setViewportSize(viewport);
		await page.goto("/admin/audit");
		await expect(page.getByText("The audit log needs a free Registered license")).toBeVisible();
		await page.screenshot({ path: test.info().outputPath(`audit-free-${name}.png`) });

		await page.goto(`/organizations/${organization}/security`);
		await expect(page.getByRole("switch")).toBeDisabled();
		await expect(page.getByText("Requiring passkeys needs a free Registered license.")).toBeVisible();
		await expect(page.getByRole("link", { name: "Enter a license" })).toHaveAttribute("href", "/admin/installation");
		await page.screenshot({ path: test.info().outputPath(`security-free-${name}.png`) });

		await page.goto(`/organizations/${organization}/members`);
		await page
			.getByRole("button", { name: /^Invite/ })
			.first()
			.click();
		const invite = page.getByRole("dialog");
		await expect(invite.getByRole("radio")).toHaveCount(1);
		await expect(invite.getByText("Admin, Operator and Viewer need a Business license.")).toBeVisible();
		await page.screenshot({ path: test.info().outputPath(`invite-free-${name}.png`) });

		await page.goto("/admin/installation");
		await expect(page.getByText("No license. All events, routes and projects are included.")).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
		await page.getByText("No license. All events").scrollIntoViewIfNeeded();
		await page.screenshot({ path: test.info().outputPath(`license-free-${name}.png`) });
	}

	await page.setViewportSize({ width: 1280, height: 900 });
	await page.getByRole("button", { name: "Enter license" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("License key").fill("not a key");
	await dialog.getByRole("button", { name: "Activate" }).click();
	await expect(dialog.getByText("This license key is not valid. Check that you copied all of it")).toBeVisible();
	await page.screenshot({ path: test.info().outputPath("license-invalid.png") });
	await dialog.getByLabel("License key").fill(developmentLicenses.business);
	await dialog.getByRole("button", { name: "Activate" }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText(/^Licensed to Example GmbH until .*2090/)).toBeVisible();
	await page.screenshot({ path: test.info().outputPath("license-business.png") });

	await page.goto("/admin/audit");
	await expect(page.getByText("The audit log needs a free Registered license")).toHaveCount(0);
	await expect(page.getByRole("row", { name: "License activated" })).toBeVisible();

	await page.goto(`/organizations/${organization}/members`);
	await page
		.getByRole("button", { name: /^Invite/ })
		.first()
		.click();
	await expect(page.getByRole("dialog").getByRole("radio")).toHaveCount(4);
	await expect(page.getByRole("dialog").getByText("Custom permissions need an Enterprise license.")).toBeVisible();

	await page.goto("/admin/installation");
	await page.getByRole("button", { name: "License actions" }).click();
	await page.getByRole("menuitem", { name: "Remove license" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Remove license" }).click();
	await expect(page.getByText("No license. All events, routes and projects are included.")).toBeVisible();
});

test("ED12 the License card says what an online license is worth right now, and a registration shows a week of the audit log", async ({ page }) => {
	await ensureBrowserOwner(page);
	const day = 86_400_000;

	const online = (edition: "registered" | "business", days: number, ended = false): LicenseState => {
		const expired = ended || days > 14;

		return {
			edition: expired ? "free" : edition,
			license: {
				edition,
				holder: null,
				expiresAt: null,
				expired,
				online: {
					checkedAt: new Date(Date.now() - days * day).toISOString(),
					worksUntil: new Date(Date.now() + (14 - days) * day).toISOString(),
					ended,
				},
			},
		};
	};

	let state = online("registered", 0);
	await page.route("**/api/v1/installation/license", (route) => route.fulfill({ json: state }));

	for (const [name, next, text] of [
		["registered", online("registered", 0), /^Free registration\. Last confirmed /],
		["paid", online("business", 0), /^Active while the subscription is paid\. Last confirmed /],
		["unconfirmed", online("business", 5), /^The license couldn't be confirmed since .* It works until .*licenses\.payloadbay\.dev\.$/],
		["paused", online("business", 20), /^The Business license couldn't be confirmed since .* It comes back once /],
		["ended", online("business", 0, true), /^The Business license has ended\. Existing access stays\.$/],
	] as const) {
		state = next;
		await page.goto("/admin/installation");
		await expect(page.getByText(text)).toBeVisible();
		await page.getByText(text).scrollIntoViewIfNeeded();
		await page.screenshot({ path: test.info().outputPath(`license-online-${name}.png`) });
	}

	await page.route("**/api/v1/me", async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), edition: "registered" } });
	});
	for (const [name, viewport] of [
		["desktop", { width: 1280, height: 900 }],
		["mobile", { width: 390, height: 844 }],
	] as const) {
		await page.setViewportSize(viewport);
		await page.goto("/admin/audit");
		await expect(page.getByText("Shows the last 7 days. The whole history needs a Business license.")).toBeVisible();
		await page.screenshot({ path: test.info().outputPath(`audit-registered-${name}.png`) });
	}
});
