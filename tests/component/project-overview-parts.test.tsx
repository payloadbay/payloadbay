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
	await render(
		<NewRouteDialog
			projectId='project-1'
			destinations={[
				{
					id: "group-1",
					name: "Production",
					mode: "single",
					targets: [
						{
							id: "target-1",
							name: "Production",
							kind: "http",
							enabled: true,
							position: 0,
							health: { healthy: true, lastCheckedAt: "2026-01-01T00:00:00Z" },
						},
					],
				} as unknown as Destination,
			]}
			onClose={() => closed++}
			onCreated={() => undefined}
		/>,
	);
	const dialog = document.querySelector("[role='dialog']");
	assert.ok(dialog);
	assert.match(dialog.textContent ?? "", /New route/);
	assert.match(dialog.textContent ?? "", /Delivers to/);
	const edit = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Edit");
	assert.ok(edit);
	await act(async () => edit.click());
	assert.ok([...dialog.querySelectorAll("label")].some((label) => label.textContent === "Route key"));
	const create = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Create route");
	assert.ok(create);
	await act(async () => create.click());
	assert.match(dialog.textContent ?? "", /Enter a name/);
	const cancel = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Cancel");
	assert.ok(cancel);
	await act(async () => cancel.click());
	assert.equal(closed, 1);
});

/** happy-dom does not drive React's input tracking, so call the field's own change handler. */
async function type(input: HTMLInputElement, value: string) {
	const key = Object.keys(input).find((candidate) => candidate.startsWith("__reactProps"));
	const props = (key ? (input as unknown as Record<string, { onChange?: (event: unknown) => void }>)[key] : undefined) ?? {};
	assert.ok(props.onChange);
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
		props.onChange?.({ target: input, currentTarget: input });
	});
}

test("new route dialog derives the route key, accepts an edited one and creates the route", async () => {
	const original = globalThis.fetch;
	const requests: string[] = [];
	globalThis.fetch = (async (url: string) => {
		requests.push(String(url));

		return new Response(JSON.stringify({ id: "route-1" }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	try {
		const created: string[] = [];
		await render(
			<NewRouteDialog
				projectId='project-1'
				destinations={[
					{
						id: "group-1",
						name: "Production",
						mode: "single",
						targets: [
							{
								id: "target-1",
								name: "Production",
								kind: "http",
								enabled: true,
								position: 0,
								health: { healthy: true, lastCheckedAt: "2026-01-01T00:00:00Z" },
							},
						],
					} as unknown as Destination,
				]}
				onClose={() => undefined}
				onCreated={(id) => created.push(id)}
			/>,
		);
		const dialog = document.querySelector("[role='dialog']");
		assert.ok(dialog);
		const name = dialog.querySelector<HTMLInputElement>("input");
		assert.ok(name);
		await type(name, "Payment Events");
		assert.match(dialog.textContent ?? "", /payment-events/);
		const edit = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Edit");
		assert.ok(edit);
		await act(async () => edit.click());
		const slug = [...dialog.querySelectorAll<HTMLInputElement>("input")].find((input) => input.value === "payment-events");
		assert.ok(slug);
		await type(slug, "Bad Slug");
		const create = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Create route");
		assert.ok(create);
		await act(async () => create.click());
		assert.match(dialog.textContent ?? "", /Use lowercase letters/);
		await type(slug, "payments");
		await act(async () => create.click());
		assert.deepEqual(created, ["route-1"]);
		assert.ok(requests.some((url) => url.endsWith("/projects/project-1/endpoints")));
	} finally {
		globalThis.fetch = original;
	}
});

test("new route dialog without a destination asks for the app's URL inline and sends nothing until it is valid", async () => {
	const original = globalThis.fetch;
	let requests = 0;
	globalThis.fetch = (async () => {
		requests++;

		return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	try {
		await render(<NewRouteDialog projectId='project-1' destinations={[]} onClose={() => undefined} onCreated={() => undefined} />);
		const dialog = document.querySelector("[role='dialog']");
		assert.ok(dialog);
		const name = dialog.querySelector<HTMLInputElement>("input");
		assert.ok(name);
		await type(name, "Orders");
		const create = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Create route");
		assert.ok(create);
		await act(async () => create.click());
		assert.match(dialog.textContent ?? "", /New HTTP endpoint/);
		assert.match(dialog.textContent ?? "", /Enter a URL that starts with http/);
		assert.equal(requests, 0);
	} finally {
		globalThis.fetch = original;
	}
});
