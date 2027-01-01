import type { Page } from "@playwright/test";
import type { BillingCommand, BillingState } from "../../packages/contracts/src/billing.ts";
import { planPresets } from "../../packages/contracts/src/plans.ts";
import { browserOrganization, commandHeaders, ensureBrowserOwner } from "../helpers/browser-auth.ts";
import { resetBrowserData } from "../helpers/browser-data.ts";
import { expect, test } from "../helpers/browser-test.ts";

test.beforeEach(resetBrowserData);

const free: BillingState = {
	plan: planPresets.free,
	subscriptions: [],
	prices: {
		starter: {
			amount: 1900,
			currency: "EUR",
			taxIncluded: false,
			extraEvent: 0.003,
		},
		business: {
			amount: 7900,
			currency: "EUR",
			taxIncluded: false,
			extraEvent: 0.002,
		},
	},
	supportEmail: "support@example.test",
};

const starter: BillingState = {
	...free,
	plan: planPresets.starter,
	subscriptions: [
		{
			id: "sub_1",
			plan: "starter",
			status: "active",
			currentPeriodEnd: "2027-02-03T12:00:00.000Z",
			kept: null,
			extraEvents: { used: 0, since: "2027-01-03T12:00:00.000Z", limit: null },
		},
	],
};

/** The shared server sells nothing, so the page gets its answers here; the service itself is tested against a fake provider. */
async function sell(page: Page, organization: string, initial: BillingState, answer: (command: BillingCommand) => BillingState | { url: string } | undefined) {
	let state = initial;
	const commands: BillingCommand[] = [];
	await page.route("**/api/v1/me", async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), billing: true } });
	});
	await page.route(`**/api/v1/organizations/${organization}/billing`, async (route) => {
		if (route.request().method() === "GET") return route.fulfill({ json: state });
		const command = route.request().postDataJSON() as BillingCommand;
		commands.push(command);
		const next = answer(command);
		if (!next) return route.fulfill({ status: 409, json: { error: { code: "billing_rejected", message: "The payment wasn't accepted. Check the payment method and try again.", correlationId: "fixture" } } });
		if ("url" in next) return route.fulfill({ json: next });
		state = next;

		return route.fulfill({ json: {} });
	});

	return commands;
}

const viewports = [
	["desktop", { width: 1280, height: 900 }],
	["mobile", { width: 390, height: 844 }],
] as const;

async function picture(page: Page, name: string) {
	for (const [size, viewport] of viewports) {
		await page.setViewportSize(viewport);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
		await page.screenshot({ path: test.info().outputPath(`${name}-${size}.png`), fullPage: true });
	}

	await page.setViewportSize(viewports[0][1]);
}

test("BI20 an owner sees the plans, goes to the checkout and comes back to the new plan", async ({ page }) => {
	await ensureBrowserOwner(page);
	const organization = await browserOrganization(page);
	const checkout = "https://checkout.example.test/";
	await page.route(checkout, (route) => route.fulfill({ contentType: "text/html", body: "<h1>Checkout</h1>" }));
	const refusedOnce = new Set<string>();

	const commands = await sell(page, organization, free, (command) => {
		if (!refusedOnce.has(command.action)) {
			refusedOnce.add(command.action);

			return undefined;
		}

		return command.action === "checkout" ? { url: checkout } : starter;
	});

	await page.goto(`/organizations/${organization}/usage`);
	await page.getByRole("link", { name: "Plan and billing" }).first().click();
	await expect(page.getByRole("heading", { name: "Plan and billing" })).toBeVisible();
	await expect(page.getByText("€79")).toBeVisible();
	await expect(page.getByText("2,000,000 events a month")).toBeVisible();
	await expect(page.getByRole("link", { name: "support@example.test" })).toBeVisible();
	await picture(page, "billing-free");

	await page.getByRole("button", { name: "Buy Starter" }).click();
	await expect(page.getByText("Couldn't open the checkout")).toBeVisible();
	await page.getByRole("button", { name: "Buy Starter" }).click();
	await expect(page.getByRole("heading", { name: "Checkout" })).toBeVisible();
	await page.goto(`/organizations/${organization}/billing?subscription_id=sub_1&checkout_id=ch_1`);
	await expect(page.getByRole("heading", { name: "Starter subscription" })).toBeVisible();
	await expect(page).toHaveURL(new RegExp(`/organizations/${organization}/billing$`));
	expect(commands).toEqual([
		{ action: "checkout", plan: "starter" },
		{ action: "checkout", plan: "starter" },
		{ action: "refresh", subscriptionId: "sub_1" },
		{ action: "refresh", subscriptionId: "sub_1" },
	]);
	await picture(page, "billing-starter");
});

test("BI21 an owner confirms what a change costs, and a refused payment changes nothing", async ({ page }) => {
	await ensureBrowserOwner(page);
	const organization = await browserOrganization(page);
	let accepts = false;
	const kept: BillingState = { ...starter, plan: planPresets.business, subscriptions: [{ ...starter.subscriptions[0], kept: { plan: "business", until: "2027-02-03T12:00:00.000Z" } }] };
	const business: BillingState = { ...starter, plan: planPresets.business, subscriptions: [{ ...starter.subscriptions[0], plan: "business" }] };
	const canceled: BillingState = { ...business, subscriptions: [{ ...business.subscriptions[0], status: "scheduled_cancel" }] };
	const commands = await sell(page, organization, starter, (command) => (!accepts ? undefined : command.action === "cancel" ? canceled : command.action === "change" && command.plan === "starter" ? kept : business));
	await page.goto(`/organizations/${organization}/billing`);

	await page.getByRole("button", { name: "Switch to Business" }).click();
	const dialog = page.locator("[data-slot=alert-dialog-dialog]");
	await expect(dialog.getByText(/You pay the difference for the time until .* now\. After that, Business renews for €79 a month plus tax\. Extra events cost €2 per 100,000 plus tax from now on\./)).toBeVisible();
	await picture(page, "billing-upgrade");
	await dialog.getByRole("button", { name: "Pay and switch" }).click();
	await expect(page.getByText("The payment wasn't accepted. Check the payment method and try again.")).toBeVisible();
	await expect(dialog).toBeVisible();
	accepts = true;
	await dialog.getByRole("button", { name: "Pay and switch" }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByRole("heading", { name: "Business subscription" })).toBeVisible();

	await page.getByRole("button", { name: "Switch to Starter" }).click();
	await expect(dialog.getByText(/Completed events older than 7 days are deleted\./)).toBeVisible();
	await dialog.getByRole("button", { name: "Switch to Starter" }).click();
	await expect(page.getByText(/^Starter starts on/)).toBeVisible();
	await picture(page, "billing-downgrade");
	await page.getByRole("button", { name: "Keep Business" }).click();
	await expect(page.getByText(/^Starter starts on/)).toHaveCount(0);

	await page.getByRole("button", { name: "Actions for the Business subscription" }).click();
	await page.getByRole("menuitem", { name: "Cancel subscription" }).click();
	await dialog.getByRole("button", { name: "Cancel subscription" }).click();
	await expect(page.getByText(/^Business ends on/)).toBeVisible();
	await picture(page, "billing-canceled");
	expect(commands.map((command) => command.action)).toEqual(["change", "change", "change", "change", "cancel"]);
});

test("BI22 a failed payment names the fix, and an instance without plans has no billing page", async ({ page }) => {
	await ensureBrowserOwner(page);
	const organization = await browserOrganization(page);
	await page.goto(`/organizations/${organization}/billing`);
	await expect(page.getByText("Plans aren't sold here")).toBeVisible();
	await expect(page.getByRole("link", { name: "Plan and billing" })).toHaveCount(0);
	const endpoint = `/api/v1/organizations/${organization}/billing`;
	expect((await page.request.get(endpoint)).status()).toBe(404);
	expect((await page.request.post(endpoint, { headers: commandHeaders(), data: { action: "checkout", plan: "starter" } })).status()).toBe(404);

	await sell(page, organization, { ...starter, prices: { starter: null, business: null }, subscriptions: [{ ...starter.subscriptions[0], status: "past_due" }] }, () => undefined);
	await page.reload();
	await expect(page.getByText("The last payment failed")).toBeVisible();
	await expect(page.getByRole("button", { name: "Update payment" })).toBeVisible();
	await expect(page.getByRole("button", { name: /^(Buy|Switch to)/ })).toHaveCount(0);
	await picture(page, "billing-past-due");
});

test("BI23 an owner opens invoices, keeps a canceled subscription, and sees contracts and double payments explained", async ({ page }) => {
	await ensureBrowserOwner(page);
	const organization = await browserOrganization(page);
	const portal = "https://portal.example.test/";
	await page.route(portal, (route) => route.fulfill({ contentType: "text/html", body: "<h1>Invoices</h1>" }));
	const [subscription] = starter.subscriptions;
	const twice: BillingState = {
		...starter,
		plan: planPresets.business,
		subscriptions: [
			{
				...subscription,
				id: "sub_2",
				plan: "business",
				status: "scheduled_cancel",
			},
			subscription,
		],
	};
	const commands = await sell(page, organization, twice, (command) => (command.action === "portal" ? { url: portal } : { ...starter, subscriptions: [{ ...subscription, status: "past_due" }] }));
	await page.goto(`/organizations/${organization}/billing`);
	await expect(page.getByText(/pays for 2 subscriptions$/)).toBeVisible();

	await page.getByRole("button", { name: "Actions for the Starter subscription" }).click();
	await page.getByRole("menuitem", { name: "Cancel subscription" }).click();
	const dialog = page.locator("[data-slot=alert-dialog-dialog]");
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(dialog).toBeHidden();
	await page.getByRole("button", { name: "Actions for the Starter subscription" }).click();
	await page.getByRole("menuitem", { name: "Invoices and payment" }).click();
	await expect(page.getByRole("heading", { name: "Invoices" })).toBeVisible();

	await page.goto(`/organizations/${organization}/billing`);
	await page.getByRole("button", { name: "Keep Business" }).click();
	await page.getByRole("button", { name: "Update payment" }).click();
	await expect(page.getByRole("heading", { name: "Invoices" })).toBeVisible();
	expect(commands).toEqual([
		{ action: "portal", subscriptionId: "sub_1" },
		{ action: "resume", subscriptionId: "sub_2" },
		{ action: "portal", subscriptionId: "sub_1" },
	]);

	let available = false;
	await page.route(`**/api/v1/organizations/${organization}/billing`, (route) => (available ? route.fulfill({ json: { ...free, plan: planPresets.enterprise } }) : route.fulfill({ status: 503, json: { error: { code: "billing_unavailable", message: "Try again in a moment.", correlationId: "fixture" } } })));
	await page.goto(`/organizations/${organization}/billing`);
	await expect(page.getByText("Billing is unavailable.")).toBeVisible();
	available = true;
	await page.getByRole("button", { name: /retry|try again/i }).click();
	await expect(page.getByText("Your limits come from your contract.")).toBeVisible();
	await expect(page.getByRole("button", { name: /^Buy/ })).toHaveCount(0);
});

test("BI24 an owner sees what extra events cost and limits them", async ({ page }) => {
	await ensureBrowserOwner(page);
	const organization = await browserOrganization(page);
	const [subscription] = starter.subscriptions;

	const extra = (used: number, limit: number | null): BillingState => ({ ...starter, subscriptions: [{ ...subscription, extraEvents: { used, since: "2027-01-03T12:00:00.000Z", limit } }] });

	let accepts = false;
	const commands = await sell(page, organization, extra(1_234_567, null), (command) => (accepts && command.action === "limit_extra_events" ? extra(1, command.limit) : undefined));
	await page.goto(`/organizations/${organization}/billing`);
	await expect(page.getByText("1,234,567 extra events since Jan 3, 2027, €37.04 plus tax. Charged a few days after Feb 3, 2027.")).toBeVisible();
	await expect(page.getByText("Extra events for €3 per 100,000 plus tax")).toBeVisible();
	await picture(page, "billing-extra-events");

	const open = async () => {
		await page.getByRole("button", { name: "Actions for the Starter subscription" }).click();
		await page.getByRole("menuitem", { name: "Limit extra events" }).click();
	};

	await open();
	const dialog = page.getByRole("dialog", { name: "Limit extra events" });
	const field = dialog.getByRole("textbox", { name: "Extra events a month at most" });
	await field.fill("many");
	await dialog.getByRole("button", { name: "Save limit" }).click();
	await expect(dialog.getByText(/^Enter a whole number up to/)).toBeVisible();
	await picture(page, "billing-extra-limit");
	await field.fill("50,000");
	await dialog.getByRole("button", { name: "Save limit" }).click();
	await expect(page.getByText("Couldn't save the limit")).toBeVisible();
	await expect(field).toHaveValue("50,000");
	accepts = true;
	await dialog.getByRole("button", { name: "Save limit" }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText(/^1 extra event since .* Limit: 50,000 a month\.$/)).toBeVisible();

	await open();
	await expect(field).toHaveValue("50000");
	await field.fill("0");
	await dialog.getByRole("button", { name: "Save limit" }).click();
	await expect(page.getByText(/Extra events are turned off\.$/)).toBeVisible();
	await open();
	await field.fill("");
	await dialog.getByRole("button", { name: "Save limit" }).click();
	await expect(dialog).toBeHidden();
	await open();
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect(dialog).toBeHidden();
	expect(commands.map((command) => command.action === "limit_extra_events" && command.limit)).toEqual([50_000, 50_000, 0, null]);
});
