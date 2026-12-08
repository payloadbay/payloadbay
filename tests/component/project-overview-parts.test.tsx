import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, act } from "../helpers/component.ts";
import type { Destination } from "@components/destinations-shared";
import { NewRouteDialog, SetupChecklist } from "../../apps/web/src/app/(dashboard)/projects/[projectId]/project-overview-parts";

afterEach(cleanup);

test("setup checklist counts finished steps and shows actions only for the current step", async () => {
	let pressed = 0;
	const { container } = await render(
		<SetupChecklist
			steps={[
				{ title: "Add a destination", done: true, actions: [{ label: "Add HTTP endpoint", href: "/destinations" }] },
				{
					title: "Create a route",
					done: false,
					actions: [
						{ label: "Create route", onPress: () => pressed++ },
						{ label: "Open routes", href: "/routes" },
					],
				},
				{
					title: "Send a test event",
					done: false,
					lockedReason: "Create a route first.",
					actions: [{ label: "Copy curl" }],
				},
			]}
		/>,
	);
	assert.match(container.textContent ?? "", /1 of 3/);
	const create = [...container.querySelectorAll("button")].find((button) => button.textContent === "Create route");
	assert.ok(create);
	await act(async () => create.click());
	assert.equal(pressed, 1);
	assert.equal(container.querySelector("a")?.textContent, "Open routes");
	const locked = [...container.querySelectorAll("button")].find((button) => button.textContent === "Copy curl");
	assert.ok(locked);
	assert.equal(locked.disabled || locked.getAttribute("aria-disabled") === "true", true);
});

test("new route dialog asks for a name and a destination and closes from its footer", async () => {
	let closed = 0;
	await render(<NewRouteDialog projectId='project-1' destinations={[{ id: "group-1", name: "Production", mode: "single" } as unknown as Destination]} onClose={() => closed++} onCreated={() => undefined} />);
	const dialog = document.querySelector("[role='dialog']");
	assert.ok(dialog);
	assert.match(dialog.textContent ?? "", /New route/);
	assert.match(dialog.textContent ?? "", /Forwards to/);
	const edit = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Edit");
	assert.ok(edit);
	await act(async () => edit.click());
	assert.ok([...dialog.querySelectorAll("label")].some((label) => label.textContent === "URL name"));
	const create = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Create route");
	assert.ok(create);
	await act(async () => create.click());
	assert.match(dialog.textContent ?? "", /Enter a name/);
	const cancel = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Cancel");
	assert.ok(cancel);
	await act(async () => cancel.click());
	assert.equal(closed, 1);
});
