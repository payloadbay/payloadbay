import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, act } from "../helpers/component.ts";
import { PlainInput, PlainTextArea } from "@components/ui/plain-input";
import { ProblemAlert } from "@components/ui/problem-alert";
import { SlugField } from "@components/ui/slug-field";

afterEach(cleanup);

test("plain fields keep password managers away and stay overridable", async () => {
	const { container } = await render(
		<>
			<PlainInput aria-label='Name' />
			<PlainTextArea aria-label='Headers' mono />
		</>,
	);
	for (const field of container.querySelectorAll("input, textarea")) {
		assert.equal(field.getAttribute("autocomplete"), "off");
		assert.equal(field.getAttribute("data-1p-ignore"), "true");
		assert.equal(field.getAttribute("data-lpignore"), "true");
		assert.equal(field.getAttribute("data-bwignore"), "true");
	}

	const area = container.querySelector("textarea");
	assert.equal(area?.getAttribute("spellcheck"), "false");
	assert.match(area?.className ?? "", /font-mono/);
});

test("the problem alert keeps its actions in their own wrapping row", async () => {
	let dismissed = 0;
	const { container } = await render(<ProblemAlert title='Some events failed' cause='3 of 10 events failed.' action={{ label: "Review failed events", href: "/events" }} secondary={{ label: "Open destinations", href: "/targets" }} onDismiss={() => dismissed++} />);
	const actions = container.querySelector("[data-slot='problem-alert-actions']");
	assert.ok(actions);
	assert.match(actions.className, /flex-wrap/);
	assert.match(actions.className, /max-sm:basis-full/);
	const close = container.querySelector<HTMLButtonElement>("button[aria-label='Dismiss']");
	assert.ok(close);
	await act(async () => close.click());
	assert.equal(dismissed, 1);
});

test("the URL name shows a preview with Edit, then one labelled input", async () => {
	let edits = 0;
	const preview = await render(<SlugField value='orders' editing={false} onEdit={() => edits++} onChange={() => undefined} />);
	assert.match(preview.container.textContent ?? "", /URL name/);
	assert.match(preview.container.textContent ?? "", /orders/);
	const edit = [...preview.container.querySelectorAll("button")].find((button) => button.textContent === "Edit");
	assert.ok(edit);
	await act(async () => edit.click());
	assert.equal(edits, 1);
	cleanup();

	const field = await render(<SlugField value='Bad' editing onEdit={() => undefined} onChange={() => undefined} error='Use lowercase letters, numbers and dashes.' />);
	assert.ok([...field.container.querySelectorAll("label")].some((label) => label.textContent === "URL name"));
	assert.equal(field.container.querySelector("input")?.getAttribute("data-1p-ignore"), "true");
});
