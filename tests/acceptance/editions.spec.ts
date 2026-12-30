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
		await expect(page.getByText("The audit log needs a Business license")).toBeVisible();
		await page.screenshot({ path: test.info().outputPath(`audit-free-${name}.png`) });

		await page.goto(`/organizations/${organization}/security`);
		await expect(page.getByRole("switch")).toBeDisabled();
		await expect(page.getByText("Requiring passkeys needs a Business license.")).toBeVisible();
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
	await expect(page.getByText("The audit log needs a Business license")).toHaveCount(0);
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
