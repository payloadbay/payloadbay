import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, act } from "../helpers/component.ts";
import { SetupSteps } from "@components/ui/setup-steps";

afterEach(cleanup);

test("setup steps mark the current step and expose completed ones", async () => {
	const { container } = await render(<SetupSteps currentStep={1} items={["Name", "Secret", "Email"]} reduceMotion />);
	const items = [...container.querySelectorAll("li")];
	assert.equal(items.length, 3);
	assert.equal(items[1].getAttribute("aria-current"), "step");
	assert.equal(items[0].getAttribute("aria-current"), null);
	assert.ok(items[0].querySelector("svg[aria-label='Completed']"));
	assert.equal(container.querySelector("ol")?.getAttribute("data-motion"), "reduced");
});

test("setup steps navigate by click and keyboard but not on disabled steps", async () => {
	const visited: number[] = [];
	const { container } = await render(
		<SetupSteps
			currentStep={0}
			items={[
				{ id: "a", title: "First" },
				{ id: "b", title: "Second" },
				{ id: "c", title: "Third", isDisabled: true },
			]}
			onStepChange={(step) => visited.push(step)}
			reduceMotion
		/>,
	);
	const buttons = [...container.querySelectorAll<HTMLElement>("[data-step-indicator]")];
	await act(async () => buttons[1].click());
	await act(async () => {
		buttons[0].dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
	});
	await act(async () => buttons[2].click());
	assert.deepEqual(visited, [1, 0]);
	assert.equal(buttons[2].getAttribute("aria-disabled"), "true");
});
