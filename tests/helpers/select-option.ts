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

/** Apply an ingress template from the Scripts page; confirms the replace dialog when there was code already. */
export async function applyIngressTemplate(page: Page, id: string) {
	await page.getByRole("button", { name: "Templates", exact: true }).click();
	await page
		.getByRole("menu", { name: "Ingress templates", exact: true })
		.locator("[data-key=" + JSON.stringify(id) + "]")
		.click();
	const confirm = page.getByRole("alertdialog", { name: /^Replace the ingress script/ });
	const applied = page.getByRole("alertdialog", { name: / template applied$/ });
	await confirm.or(applied).first().waitFor();
	if (await confirm.isVisible()) await confirm.getByRole("button", { name: "Replace script", exact: true }).click();
	await expect(applied.first()).toBeVisible();
}
