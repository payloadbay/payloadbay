import { expect, type Locator, type Page } from "@playwright/test";

/** Exercise the active HeroUI menu, excluding an earlier menu's exit transition. */
export async function chooseOption(control: Locator, choice: string | { label?: string; value?: string }) {
	await control.click();
	const list = control.page().getByRole("listbox").last();
	const label = typeof choice === "object" ? choice.label : undefined;
	if (label) {
		await list.getByRole("option", { name: label, exact: true }).click();

		return;
	}

	const value = typeof choice === "string" ? choice : choice.value;
	await list
		.getByRole("option")
		.and(list.locator("[data-key=" + JSON.stringify(value) + "]"))
		.click();
}

/**
 * Add a node with the plus after `after` in the flow editor, on `path` when that node has more than one way out. The new
 * node's settings open at once; they are returned.
 */
export async function addFlowNode(page: Page, title: string, after: string, path?: string) {
	const name = `Add a node after ${after}${path ? `, ${path}` : ""}`;
	await page.getByRole("button", { name, exact: true }).click();
	await page
		.getByRole("dialog", { name, exact: true })
		.getByRole("button", { name: new RegExp("^" + title) })
		.click();
	const settings = page.getByRole("dialog", { name: title, exact: true });
	await expect(settings).toBeVisible();

	return settings;
}

/** A node on the flow editor's canvas, by its name and, when given, the line under it. */
export const flowNode = (page: Page, title: string, summary?: string) => page.getByRole("button", { name: summary ? `${title}, ${summary}` : new RegExp(`^${title}(,|$)`), exact: Boolean(summary) });
