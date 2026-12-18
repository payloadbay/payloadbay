import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { test, expect, settledClick } from "../helpers/browser-test.ts";
import { browserOrganization, commandHeaders, ensureBrowserOwner } from "../helpers/browser-auth.ts";
import { resetBrowserData } from "../helpers/browser-data.ts";

test.beforeEach(resetBrowserData);

/** A local service that takes alerts; `status` is what it answers next. */
async function receiver() {
	const alerts: { subject: string; test: boolean; ruleId: string | null }[] = [];
	const state = { status: 200 };
	const server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			alerts.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
			response.writeHead(state.status).end();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/alerts`;

	const close = async () => {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	};

	return {
		alerts,
		state,
		url,
		close,
	};
}

async function seedProject(page: Page, label: string) {
	const headers = commandHeaders();
	const slug = label.toLowerCase().replaceAll(" ", "-");
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: label + " workspace", slug: slug + "-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: label + " project", slug: slug + "-project" } })).json();

	return { headers, workspace: workspace as { id: string }, project: project as { id: string } };
}

async function menuAction(page: Page, menu: string | RegExp, item: string) {
	await page.getByRole("button", { name: menu }).click();
	await page.getByRole("menuitem", { name: item, exact: true }).click();
}

/** No sideways scrolling at the current width. */
async function expectFits(page: Page) {
	expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

for (const width of [1280, 390]) {
	test(`channels are added, tested, renamed, replaced and removed at ${width} px`, async ({ page }) => {
		const service = await receiver();
		try {
			await page.setViewportSize({ width, height: 844 });
			await ensureBrowserOwner(page);
			const { project } = await seedProject(page, "Channels");
			await page.goto("/projects/" + project.id + "/notifications");
			await expect(page.getByText("No channels yet", { exact: true })).toBeVisible();
			await expectFits(page);

			await page.getByRole("button", { name: "Add channel", exact: true }).click();
			const add = page.getByRole("dialog", { name: "Add channel", exact: true });
			const name = add.getByRole("textbox", { name: "Name" });
			const url = add.getByRole("textbox", { name: "Webhook URL" });
			const submit = add.getByRole("button", { name: "Add channel", exact: true });
			await expect(name).toHaveValue("Slack");
			await submit.click();
			await expect(add.getByText("Paste a webhook URL.", { exact: true })).toBeVisible();
			await url.fill("https://example.com/hook");
			await submit.click();
			await expect(add.getByText(/^Paste a Slack incoming webhook URL/)).toBeVisible();
			await add.getByText("Webhook", { exact: true }).click();
			await expect(name).toHaveValue("Webhook");
			await name.fill("");
			await url.fill(service.url);
			await submit.click();
			await expect(add.getByText("Enter a name.", { exact: true })).toBeVisible();
			await name.fill("On call");
			await page.screenshot({ path: test.info().outputPath(`add-channel-${width}.png`) });
			await submit.click();
			await expect(add).toHaveCount(0);

			const channels = page.getByRole(width < 768 ? "list" : "grid", { name: "Channels", exact: true });
			await expect(channels.getByText("On call", { exact: true })).toBeVisible();
			await expect(channels.getByText(/Not used yet/)).toBeVisible();
			await expectFits(page);
			await page.screenshot({ path: test.info().outputPath(`channels-${width}.png`), fullPage: true });

			await page.getByRole("button", { name: "Add channel", exact: true }).click();
			await add.getByText("Webhook", { exact: true }).click();
			await name.fill("on call");
			await url.fill(service.url);
			await submit.click();
			await expect(add.getByText(/already/)).toBeVisible();
			await add.getByRole("button", { name: "Cancel", exact: true }).click();

			await menuAction(page, "Actions for On call", "Send test alert");
			await expect(page.getByText("Test alert sent to On call", { exact: true })).toBeVisible();
			expect(service.alerts).toHaveLength(1);
			expect(service.alerts[0].test).toBe(true);
			expect(service.alerts[0].subject).toMatch(/^Test alert: Channels project: /);

			service.state.status = 404;
			await menuAction(page, "Actions for On call", "Send test alert");
			const failed = page.getByRole("alertdialog", { name: "Couldn't send to On call" });
			await expect(failed).toContainText("HTTP 404");
			service.state.status = 200;
			await settledClick(failed.getByRole("button", { name: "Try again", exact: true }));
			await expect.poll(() => service.alerts.length).toBe(3);

			await menuAction(page, "Actions for On call", "Rename");
			const rename = page.getByRole("dialog", { name: "Rename channel", exact: true });
			await expect(rename.getByRole("textbox", { name: "Webhook URL" })).toHaveCount(0);
			await rename.getByRole("textbox", { name: "Name" }).fill("Night shift");
			await rename.getByRole("button", { name: "Rename channel", exact: true }).click();
			await expect(channels.getByText("Night shift", { exact: true })).toBeVisible();

			await menuAction(page, "Actions for Night shift", "Replace URL");
			const replace = page.getByRole("dialog", { name: "Replace the URL of Night shift", exact: true });
			await expect(replace.getByRole("textbox", { name: "Webhook URL" })).toHaveValue("");
			await replace.getByRole("textbox", { name: "Webhook URL" }).fill(service.url + "/new");
			await replace.getByRole("button", { name: "Replace URL", exact: true }).click();
			await expect(replace).toHaveCount(0);

			await menuAction(page, "Actions for Night shift", "Remove channel");
			const remove = page.getByRole("alertdialog", { name: "Remove Night shift?", exact: true });
			await expect(remove).toContainText("No rule uses this channel.");
			await remove.getByRole("button", { name: "Remove channel", exact: true }).click();
			await expect(page.getByText("No channels yet", { exact: true })).toBeVisible();
		} finally {
			await service.close();
		}
	});

	test(`a rule gets a channel, a test alert and is removed at ${width} px`, async ({ page }) => {
		const service = await receiver();
		try {
			await page.setViewportSize({ width, height: 844 });
			await ensureBrowserOwner(page);
			const { project, workspace, headers } = await seedProject(page, "Alerts");
			const shared = await page.request.post("/api/v1/workspaces/" + workspace.id + "/alert-channels", { headers, data: { preset: "webhook", name: "Company wide", url: service.url } });
			expect(shared.status()).toBe(200);
			await page.goto("/projects/" + project.id + "/notifications");

			await menuAction(page, /^Actions for 5 operations fail/, "Edit rule");
			const dialog = page.getByRole("dialog", { name: "Edit notification rule", exact: true });
			await expect(dialog.getByRole("checkbox", { name: /^Email/ })).toBeChecked();
			const company = dialog.getByRole("checkbox", { name: /^Company wide/ });
			await expect(company).not.toBeChecked();
			await dialog.getByRole("button", { name: "Add channel", exact: true }).click();
			const add = page.getByRole("dialog", { name: "Add channel", exact: true });
			await add.getByText("Webhook", { exact: true }).click();
			await add.getByRole("textbox", { name: "Name" }).fill("Team room");
			await add.getByRole("textbox", { name: "Webhook URL" }).fill(service.url);
			await add.getByRole("button", { name: "Add channel", exact: true }).click();
			await expect(add).toHaveCount(0);
			await expect(dialog.getByRole("checkbox", { name: /^Team room/ })).toBeChecked();
			await company.press("Space");
			await expect(company).toBeChecked();

			await dialog.getByRole("button", { name: "Send test alert", exact: true }).click();
			const results = dialog.getByRole("list", { name: "Test results", exact: true });
			await expect(results.getByRole("listitem")).toHaveCount(3);
			await expect(results.getByText("Sent", { exact: true })).toHaveCount(3);
			// The dialog scrolls the results into view itself, or it looks as if nothing happened.
			await expect(results).toBeInViewport();
			await page.screenshot({ path: test.info().outputPath(`rule-dialog-${width}.png`) });
			expect(service.alerts).toHaveLength(2);
			await dialog.getByRole("button", { name: "Save rule", exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await page.screenshot({ path: test.info().outputPath(`rules-${width}.png`), fullPage: true });
			await expectFits(page);

			await menuAction(page, /^Actions for 5 operations fail/, "Send test alert");
			const tester = page.getByRole("dialog", { name: "Send test alert", exact: true });
			await expect(tester).toContainText("Email, ");
			await expect(tester).toContainText("Team room");
			service.state.status = 500;
			await tester.getByRole("button", { name: "Send test alert", exact: true }).click();
			await expect(tester.getByText("Failed", { exact: true })).toHaveCount(2);
			await expect(tester.getByText("The service answered with HTTP 500.", { exact: true })).toHaveCount(2);
			await page.screenshot({ path: test.info().outputPath(`test-alert-${width}.png`) });
			for (let sent = 2; sent < 5; sent++) {
				const answer = page.waitForResponse("**/notification-rules/test");
				await tester.getByRole("button", { name: "Send again", exact: true }).click();
				expect((await answer).status()).toBe(200);
				await expect(tester.getByRole("button", { name: "Send again", exact: true })).toBeEnabled();
			}

			await tester.getByRole("button", { name: "Send again", exact: true }).click();
			await expect(tester.getByText(/^Couldn't send the test alert\. Wait a minute/)).toBeVisible();
			await tester.getByRole("button", { name: "Close", exact: true }).last().click();
			await expect(tester).toHaveCount(0);

			const incidents = await (await page.request.get("/api/v1/notifications")).json();
			expect(JSON.stringify(incidents)).not.toContain("delivery.failure-threshold");

			await menuAction(page, "Actions for Team room", "Remove channel");
			const remove = page.getByRole("alertdialog", { name: "Remove Team room?", exact: true });
			await expect(remove.getByRole("list", { name: "Rules that use this channel" })).toContainText("5 operations fail within 15 minutes in Alerts project");
			await page.screenshot({ path: test.info().outputPath(`remove-channel-${width}.png`) });
			await remove.getByRole("button", { name: "Remove channel", exact: true }).click();
			await expect(remove).toHaveCount(0);
			const rules = await (await page.request.get("/api/v1/projects/" + project.id + "/notification-rules")).json();
			expect(rules[0].enabled).toBe(true);
			expect(rules[0].alertChannelIds).toEqual([(await shared.json()).id]);

			await menuAction(page, /^Actions for 5 operations fail/, "Remove rule");
			const removeRule = page.getByRole("alertdialog", { name: "Remove this rule?", exact: true });
			await removeRule.getByRole("button", { name: "Remove rule", exact: true }).click();
			await expect(page.getByRole("heading", { name: "Recommended rule", exact: true })).toBeVisible();
		} finally {
			await service.close();
		}
	});
}

test("channel and rule changes report a failed request and keep the dialog open", async ({ page }) => {
	await ensureBrowserOwner(page);
	const { project, headers } = await seedProject(page, "Outage");
	const created = await page.request.post("/api/v1/projects/" + project.id + "/alert-channels", { headers, data: { preset: "webhook", name: "Pager", url: "https://example.com/alerts" } });
	expect(created.status()).toBe(200);
	const outage = { error: { code: "unavailable", message: "Synthetic outage", correlationId: "fixture" } };
	let listFails = true;
	await page.route("**/api/v1/projects/*/alert-channels", (route) => (listFails || route.request().method() === "POST" ? route.fulfill({ status: 503, json: outage }) : route.continue()));
	await page.route("**/api/v1/alert-channels/**", (route) => route.fulfill({ status: 503, json: outage }));
	await page.route("**/api/v1/notification-rules/*", (route) => (route.request().method() === "DELETE" ? route.fulfill({ status: 503, json: outage }) : route.continue()));
	await page.goto("/projects/" + project.id + "/notifications");
	await expect(page.getByText("Channels are unavailable.", { exact: true })).toBeVisible();
	listFails = false;
	await page.getByRole("button", { name: "Retry loading channels", exact: true }).click();

	await page.getByRole("button", { name: "Add channel", exact: true }).click();
	const add = page.getByRole("dialog", { name: "Add channel", exact: true });
	await add.getByRole("textbox", { name: "Webhook URL" }).fill("https://hooks.slack.com/services/T0/B0/fixture");
	await add.getByRole("button", { name: "Add channel", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "Couldn't add the channel" })).toContainText("Synthetic outage");
	await add.getByRole("button", { name: "Cancel", exact: true }).click();

	await menuAction(page, "Actions for Pager", "Rename");
	const rename = page.getByRole("dialog", { name: "Rename channel", exact: true });
	await rename.getByRole("button", { name: "Rename channel", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "Couldn't rename the channel" })).toBeVisible();
	await rename.getByRole("button", { name: "Cancel", exact: true }).click();

	await menuAction(page, "Actions for Pager", "Replace URL");
	const replace = page.getByRole("dialog", { name: "Replace the URL of Pager", exact: true });
	await replace.getByRole("textbox", { name: "Webhook URL" }).fill("https://example.com/new");
	await replace.getByRole("button", { name: "Replace URL", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "Couldn't replace the URL" })).toBeVisible();
	await replace.getByRole("button", { name: "Cancel", exact: true }).click();

	await menuAction(page, "Actions for Pager", "Send test alert");
	await expect(page.getByRole("alertdialog", { name: "Couldn't send the test alert" })).toBeVisible();

	await menuAction(page, "Actions for Pager", "Remove channel");
	const remove = page.getByRole("alertdialog", { name: "Remove Pager?", exact: true });
	await remove.getByRole("button", { name: "Remove channel", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "Couldn't remove the channel" })).toBeVisible();
	await remove.getByRole("button", { name: "Cancel", exact: true }).click();

	await menuAction(page, /^Actions for 5 operations fail/, "Remove rule");
	const removeRule = page.getByRole("alertdialog", { name: "Remove this rule?", exact: true });
	await removeRule.getByRole("button", { name: "Remove rule", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "Couldn't remove the rule" })).toBeVisible();
	await expect(removeRule).toBeVisible();
	await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("alert channel API answers for workspaces and projects and never returns the URL", async ({ page }) => {
	await ensureBrowserOwner(page);
	const { workspace, project, headers } = await seedProject(page, "Channel API");
	const secret = "https://hooks.slack.com/services/T0/B0/fixture";
	const created = await page.request.post("/api/v1/workspaces/" + workspace.id + "/alert-channels", { headers, data: { preset: "slack", name: "Team", url: secret } });
	expect(created.status()).toBe(200);
	const channel = await created.json();
	expect(channel).toMatchObject({
		name: "Team",
		preset: "slack",
		host: "hooks.slack.com",
		canManage: true,
	});
	expect(JSON.stringify(channel)).not.toContain("fixture");

	const inherited = await (await page.request.get("/api/v1/projects/" + project.id + "/alert-channels")).json();
	expect(inherited.map((item: { id: string }) => item.id)).toEqual([channel.id]);
	expect(inherited[0].scope).toEqual({ type: "workspace", id: workspace.id });

	const invalid = await page.request.post("/api/v1/projects/" + project.id + "/alert-channels", { headers, data: { preset: "teams", name: "Old", url: "https://fixture.webhook.office.com/webhookb2/1" } });
	expect(invalid.status()).toBe(400);
	const nothing = await page.request.post("/api/v1/workspaces/" + workspace.id + "/notification-rules/test", {
		headers,
		data: {
			count: 1,
			windowSeconds: 60,
			severity: "info",
			channels: [],
			alertChannelIds: [],
		},
	});
	expect(nothing.status()).toBe(400);
	const missing = await page.request.post("/api/v1/alert-channels/" + project.id + "/test", { headers });
	expect(missing.status()).toBe(404);

	const renamed = await page.request.patch("/api/v1/alert-channels/" + channel.id, { headers, data: { name: "Everyone" } });
	expect((await renamed.json()).name).toBe("Everyone");
	const removed = await page.request.delete("/api/v1/alert-channels/" + channel.id, { headers });
	expect(await removed.json()).toEqual({ removed: true, rules: [] });
	expect(await (await page.request.get("/api/v1/workspaces/" + workspace.id + "/alert-channels")).json()).toEqual([]);
});

test("a workspace whose projects bring their own rule gets no recommendation", async ({ page }) => {
	await ensureBrowserOwner(page);
	const { workspace, project, headers } = await seedProject(page, "Covered");
	const setup = page.getByRole("list", { name: "Workspace setup", exact: true });
	await page.goto("/workspaces/" + workspace.id);
	await expect(setup.getByRole("link", { name: /^Notification rules/ })).toContainText("None");
	await expect(setup.getByText("Recommended", { exact: true })).toHaveCount(0);
	await page.goto("/workspaces/" + workspace.id + "/notifications");
	await expect(page.getByText("No workspace rules yet", { exact: true })).toBeVisible();

	const [rule] = await (await page.request.get("/api/v1/projects/" + project.id + "/notification-rules")).json();
	expect((await page.request.delete("/api/v1/notification-rules/" + rule.id, { headers })).status()).toBe(200);
	await page.goto("/workspaces/" + workspace.id);
	await expect(setup.getByText("Recommended", { exact: true })).toBeVisible();
	await page.goto("/workspaces/" + workspace.id + "/notifications");
	await expect(page.getByRole("heading", { name: "Recommended rule", exact: true })).toBeVisible();
});
