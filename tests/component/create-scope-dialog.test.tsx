import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, act } from "../helpers/component.ts";
import { CreateScopeDialog } from "@components/ui/dialog-form";

afterEach(cleanup);

async function open(onCreate: (values: { name: string; slug: string }) => Promise<void>) {
	await render(<CreateScopeDialog scope='workspace' isOpen onClose={() => undefined} parentId='parent' onCreate={onCreate} />);
	const form = document.querySelector<HTMLFormElement>("form#create-workspace");
	const input = form?.querySelector<HTMLInputElement>("input");
	assert.ok(form && input);

	return { form, input };
}

/** happy-dom does not turn a dispatched input event into a React change, so call the field's change handler. */
async function type(input: HTMLInputElement, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
		const props = (input as unknown as Record<string, { onChange: (event: unknown) => void }>)[Object.keys(input).find((key) => key.startsWith("__reactProps"))!];
		props.onChange({ target: input, currentTarget: input });
	});
}

const submit = (form: HTMLFormElement) => act(async () => void form.requestSubmit());

test("a name with no letters or numbers is not submitted", async () => {
	let calls = 0;
	const { form, input } = await open(async () => void calls++);
	await type(input, "!!!");
	await submit(form);
	assert.equal(calls, 0);
	assert.ok(document.body.textContent?.includes("Enter a URL slug."));
});

test("a second submit while the first is pending is ignored", async () => {
	let calls = 0;

	let finish: () => void = () => undefined;

	const { form, input } = await open(() => new Promise<void>((resolve) => ((calls += 1), (finish = resolve))));
	await type(input, "Team");
	await submit(form);
	await submit(form);
	assert.equal(calls, 1);
	await act(async () => finish());
});
