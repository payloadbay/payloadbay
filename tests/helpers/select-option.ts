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

/** Add a step from the Flow page's palette and wait for its settings; confirms the dialog when a Script file replaces the lane's steps. */
export async function addFlowStep(page: Page, title: string, lane: "ingress" | "processing" = "ingress") {
	const laneName = lane === "ingress" ? "while the sender waits" : "after acknowledging";
	await page.getByRole("button", { name: `Add ${title} (${laneName})`, exact: true }).click();
	const confirm = page.getByRole("alertdialog", { name: /^Replace the steps / });
	const settings = page.getByRole("region", { name: `Settings of ${title}`, exact: true });
	await confirm.or(settings).first().waitFor();
	if (await confirm.isVisible()) await confirm.getByRole("button", { name: "Replace steps", exact: true }).click();
	await expect(settings).toBeVisible();
}
