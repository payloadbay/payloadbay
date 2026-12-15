import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, act } from "../helpers/component.ts";
import { PlainInput, PlainTextArea } from "@components/ui/plain-input";
import { ProblemAlert } from "@components/ui/problem-alert";
import { SlugField } from "@components/ui/slug-field";
import { DashboardLayout } from "@components/ui/dashboard-layout";
import { PublicationPicker } from "@components/publication-picker";
import { ToastHost } from "@lib/feedback";
import { renderToString } from "react-dom/server";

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

test("plain fields keep a render function class and still add the placeholder and mono classes", async () => {
	const { container } = await render(<PlainInput aria-label='URL' mono className={() => "fixture-class"} />);
	const input = container.querySelector("input");
	assert.match(input?.className ?? "", /fixture-class/);
	assert.match(input?.className ?? "", /font-mono/);
	assert.match(input?.className ?? "", /placeholder:text-muted/);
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
	await cleanup();

	const field = await render(<SlugField value='Bad' editing onEdit={() => undefined} onChange={() => undefined} error='Use lowercase letters, numbers and dashes.' />);
	assert.ok([...field.container.querySelectorAll("label")].some((label) => label.textContent === "URL name"));
	assert.equal(field.container.querySelector("input")?.getAttribute("data-1p-ignore"), "true");
});

const collapsedKey = "payloadbay:sidebar-collapsed";

function Shell() {
	return (
		<DashboardLayout
			navigationLabel='Main'
			brand='Payload Bay'
			open={false}
			onOpenChange={() => undefined}
			onClosed={() => undefined}
			navigation={(collapsed, placement) => <nav data-placement={placement}>{collapsed ? "Icons" : "Full navigation"}</nav>}
			header={(toggle, expanded) => (
				<button type='button' aria-expanded={expanded} onClick={toggle}>
					Toggle navigation
				</button>
			)}
		>
			<p id='page'>Page</p>
		</DashboardLayout>
	);
}

test("the sidebar starts expanded on the server and collapses from the header and Ctrl B, remembered across visits", async () => {
	window.localStorage.removeItem(collapsedKey);
	const server = renderToString(<Shell />);
	assert.match(server, /data-collapsed="false"/);
	assert.match(server, /Full navigation/);

	const { container } = await render(<Shell />);
	const layout = container.querySelector("[data-collapsed]");
	const toggle = container.querySelector("button[aria-expanded]");
	assert.ok(layout && toggle);
	assert.equal(layout.getAttribute("data-collapsed"), "false");
	assert.equal(toggle.getAttribute("aria-expanded"), "true");

	await act(async () => (toggle as HTMLButtonElement).click());
	assert.equal(layout.getAttribute("data-collapsed"), "true");
	assert.equal(toggle.getAttribute("aria-expanded"), "false");
	assert.match(container.querySelector("aside")?.textContent ?? "", /Icons/);
	assert.equal(window.localStorage.getItem(collapsedKey), "true");

	const shortcut = new window.KeyboardEvent("keydown", {
		key: "b",
		code: "KeyB",
		ctrlKey: true,
		bubbles: true,
		cancelable: true,
	});
	await act(async () => {
		container.querySelector("#page")?.dispatchEvent(shortcut);
	});
	assert.equal(shortcut.defaultPrevented, true);
	assert.equal(layout.getAttribute("data-collapsed"), "false");
	assert.equal(window.localStorage.getItem(collapsedKey), "false");
	window.localStorage.removeItem(collapsedKey);
});

test("the sidebar keeps working when storage is unavailable and is not remembered", async () => {
	// Private browsing can make storage throw on every access.
	const descriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
	Object.defineProperty(window, "localStorage", {
		configurable: true,
		get() {
			throw Error("Storage disabled");
		},
	});
	try {
		const { container } = await render(<Shell />);
		const layout = container.querySelector("[data-collapsed]");
		assert.equal(layout?.getAttribute("data-collapsed"), "false");
		await act(async () => container.querySelector<HTMLButtonElement>("button[aria-expanded]")?.click());
		// Nothing is stored, so the rail reads as expanded again.
		assert.equal(layout?.getAttribute("data-collapsed"), "false");
	} finally {
		if (descriptor) Object.defineProperty(window, "localStorage", descriptor);
		else delete (window as { localStorage?: Storage }).localStorage;
	}
});

test("the version picker offers the original version when it is gone and reports a failed load", async () => {
	const original = globalThis.fetch;
	let fail = false;
	globalThis.fetch = (async () => {
		if (fail) return new Response(JSON.stringify({ error: { code: "unavailable", message: "Versions are offline", correlationId: "fixture" } }), { status: 503, headers: { "content-type": "application/json" } });

		return new Response(
			JSON.stringify([
				{
					id: "version-2",
					version_number: 2,
					active: true,
					created_at: "2026-01-01T00:00:00Z",
				},
			]),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
	}) as unknown as typeof fetch;
	try {
		const { container } = await render(<PublicationPicker endpointId='route-1' value='version-1' originalId='version-1' onChange={() => undefined} />);
		assert.match(container.textContent ?? "", /Original version/);
		await cleanup();

		fail = true;
		await render(
			<>
				<ToastHost />
				<PublicationPicker endpointId='route-2' value='' onChange={() => undefined} />
			</>,
		);
		await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
		assert.match(document.body.textContent ?? "", /Versions unavailable/);
		assert.match(document.body.textContent ?? "", /Versions are offline/);
	} finally {
		globalThis.fetch = original;
	}
});
