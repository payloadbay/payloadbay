import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, act } from "../helpers/component.ts";
import { BodyViewer, HeadersTable } from "@components/events/body-viewer";
import { ToastHost } from "@lib/feedback";

afterEach(cleanup);

/** Replaces the clipboard with one that records what was written, or refuses like a page without permission. */
function useClipboard(refuse = false) {
	const written: string[] = [];
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: async (text: string) => {
				if (refuse) throw new DOMException("Write permission denied.", "NotAllowedError");
				written.push(text);
			},
		},
	});

	return written;
}

const button = (name: string) => {
	const found = [...document.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name);
	assert.ok(found, "No button " + name);

	return found;
};

/** Toasts appear after their enter animation is scheduled, so wait a moment for the region to update. */
async function toastText() {
	await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

	return document.body.textContent ?? "";
}

test("the body viewer copies the raw body and explains a refused clipboard", async () => {
	const written = useClipboard();

	await render(
		<>
			<ToastHost />
			<BodyViewer value='{"order":42}' label='Original request body' contentType='application/json' />
		</>,
	);
	await act(async () => button("Copy").click());
	assert.deepEqual(written, ['{"order":42}']);
	assert.match(await toastText(), /Original request body copied/);
	await cleanup();

	useClipboard(true);

	await render(
		<>
			<ToastHost />
			<BodyViewer value='plain text' label='Delivery response body' />
		</>,
	);
	await act(async () => button("Copy").click());
	assert.match(await toastText(), /Couldn't copy/);
});

test("the headers table masks credentials until shown and copies one value", async () => {
	const written = useClipboard();

	const { container } = await render(
		<>
			<ToastHost />
			<HeadersTable label='Request headers' headers={{ authorization: "Bearer secret-token", "content-type": "application/json" }} />
		</>,
	);
	assert.doesNotMatch(container.textContent ?? "", /secret-token/);
	await act(async () => button("Show authorization").click());
	assert.match(container.textContent ?? "", /Bearer secret-token/);
	await act(async () => button("Hide authorization").click());
	assert.doesNotMatch(container.textContent ?? "", /secret-token/);
	await act(async () => button("Copy authorization").click());
	assert.deepEqual(written, ["Bearer secret-token"]);
	assert.match(await toastText(), /authorization copied/);
	await cleanup();

	useClipboard(true);

	await render(
		<>
			<ToastHost />
			<HeadersTable label='Request headers' headers={{ "content-type": "text/plain" }} />
		</>,
	);
	await act(async () => button("Copy content-type").click());
	assert.match(await toastText(), /Couldn't copy/);
});
