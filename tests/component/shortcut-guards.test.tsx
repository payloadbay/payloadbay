import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, act } from "../helpers/component.ts";
import { CommandSearch } from "@components/ui/command-search";
import { useModB, useNumberShortcut, useSingleKeyShortcut } from "@components/ui/use-shortcuts";

afterEach(cleanup);

function Harness({ log, inEditable = false }: { log: string[]; inEditable?: boolean }) {
	useNumberShortcut((position) => log.push("number:" + position), true, inEditable);

	useSingleKeyShortcut(["j", "k"], (key) => log.push("key:" + key));

	useModB(() => log.push("toggle"));

	return (
		<div>
			<input aria-label='Field' />
			<textarea aria-label='Notes' />
			<div className='monaco-editor'>
				<span id='code' />
			</div>
			<div contentEditable suppressContentEditableWarning id='rich'>
				text
			</div>
			<p id='page'>page</p>
		</div>
	);
}

async function press(target: Element, init: KeyboardEventInit & { keyCode?: number }) {
	await act(async () => {
		target.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
	});
}

const alt1 = { key: "1", code: "Digit1", altKey: true };

test("number shortcuts fire on the page but not in inputs, editors, IME composition or held keys", async () => {
	const log: string[] = [];
	const { container } = await render(<Harness log={log} />);
	await press(container.querySelector("#page")!, alt1);
	assert.deepEqual(log, ["number:1"]);
	for (const selector of ["input", "textarea", "#code", "#rich"]) await press(container.querySelector(selector)!, alt1);
	await press(container.querySelector("#page")!, { ...alt1, isComposing: true });
	await press(container.querySelector("#page")!, { ...alt1, keyCode: 229 });
	await press(container.querySelector("#page")!, { ...alt1, repeat: true });
	assert.deepEqual(log, ["number:1"]);
});

test("an open picker can opt in to number shortcuts inside its search field", async () => {
	const log: string[] = [];
	const { container } = await render(<Harness log={log} inEditable />);
	await press(container.querySelector("input")!, alt1);
	assert.deepEqual(log, ["number:1"]);
});

test("J and K follow the single-key setting and the editor and IME guards", async () => {
	const log: string[] = [];
	const { container } = await render(<Harness log={log} />);
	await press(container.querySelector("#page")!, { key: "j", code: "KeyJ" });
	await press(container.querySelector("#page")!, { key: "k", code: "KeyK", ctrlKey: true });
	await press(container.querySelector("input")!, { key: "j", code: "KeyJ" });
	await press(container.querySelector("#code")!, { key: "k", code: "KeyK" });
	await press(container.querySelector("#page")!, { key: "j", code: "KeyJ", isComposing: true });
	assert.deepEqual(log, ["key:j"]);
	window.localStorage.setItem("payloadbay:single-key-shortcuts", "false");
	await act(async () => {
		window.dispatchEvent(new window.Event("payloadbay:single-key-shortcuts-change"));
	});
	await press(container.querySelector("#page")!, { key: "k", code: "KeyK" });
	window.localStorage.removeItem("payloadbay:single-key-shortcuts");
	assert.deepEqual(log, ["key:j"]);
});

test("the sidebar toggle uses Ctrl off macOS and leaves editors, IME and held keys alone", async () => {
	const log: string[] = [];
	const { container } = await render(<Harness log={log} />);
	const page = container.querySelector("#page")!;
	await press(page, { key: "b", code: "KeyB", ctrlKey: true });
	assert.deepEqual(log, ["toggle"]);
	await press(page, { key: "b", code: "KeyB", metaKey: true });
	await press(page, {
		key: "b",
		code: "KeyB",
		ctrlKey: true,
		isComposing: true,
	});
	await press(page, {
		key: "b",
		code: "KeyB",
		ctrlKey: true,
		repeat: true,
	});
	const prevented = new window.KeyboardEvent("keydown", {
		key: "b",
		code: "KeyB",
		ctrlKey: true,
		bubbles: true,
		cancelable: true,
	});
	await act(async () => {
		container.querySelector("textarea")!.dispatchEvent(prevented);
	});
	await press(container.querySelector("#rich")!, { key: "b", code: "KeyB", ctrlKey: true });
	assert.equal(prevented.defaultPrevented, false);
	assert.deepEqual(log, ["toggle"]);
});

test("the command palette runs a row on Alt+1 typed inside its own search field", async () => {
	const actions: string[] = [];
	await render(<CommandSearch open onOpenChange={() => undefined} reduceMotion items={[{ id: "alpha", label: "Alpha", kind: "page" }]} onAction={(id) => actions.push(id)} />);
	const field = document.querySelector("input");
	assert.ok(field);
	await press(field, alt1);
	assert.deepEqual(actions, ["alpha"]);
});
