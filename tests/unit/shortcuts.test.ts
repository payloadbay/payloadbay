import { test, expect } from "bun:test";
import { isEditableTarget, isModK, isMacPlatform, numberShortcut, singleKeyShortcut, type KeyInput } from "../../apps/web/src/app/components/ui/use-shortcuts.ts";

function key(overrides: Partial<KeyInput> & { target?: unknown }): KeyInput & { target?: unknown } {
	return {
		key: "",
		code: "",
		ctrlKey: false,
		altKey: false,
		metaKey: false,
		shiftKey: false,
		...overrides,
	};
}

const page = { closest: () => null };
const input = { closest: (selector: string) => (selector.includes("input") ? {} : null) };
const editor = { isContentEditable: true, closest: () => null };

const on = { enabled: true, overlayOpen: false };

test("number shortcuts use Alt off macOS and Ctrl on macOS, by physical key", () => {
	expect(numberShortcut(key({ code: "Digit2", key: "2", altKey: true }), false)).toBe(2);
	expect(numberShortcut(key({ code: "Digit9", key: "(", altKey: true }), false)).toBe(9);
	expect(numberShortcut(key({ code: "Digit3", key: "£", altKey: true }), false)).toBe(3);
	expect(numberShortcut(key({ code: "Digit1", key: "1", ctrlKey: true }), true)).toBe(1);
	expect(numberShortcut(key({ code: "Numpad4", key: "4", altKey: true }), false)).toBe(4);
});

test("number shortcuts need exactly their modifier", () => {
	expect(numberShortcut(key({ code: "Digit2", key: "2" }), false)).toBeNull();
	expect(numberShortcut(key({ code: "Digit2", key: "2", ctrlKey: true }), false)).toBeNull();
	expect(numberShortcut(key({ code: "Digit2", key: "2", altKey: true }), true)).toBeNull();
	expect(numberShortcut(key({ code: "Digit2", key: "2", metaKey: true }), true)).toBeNull();
	expect(
		numberShortcut(
			key({
				code: "Digit2",
				key: "2",
				altKey: true,
				shiftKey: true,
			}),
			false,
		),
	).toBeNull();
	expect(
		numberShortcut(
			key({
				code: "Digit2",
				key: "2",
				altKey: true,
				ctrlKey: true,
			}),
			false,
		),
	).toBeNull();
	expect(numberShortcut(key({ code: "Digit0", key: "0", altKey: true }), false)).toBeNull();
	expect(numberShortcut(key({ code: "KeyA", key: "a", altKey: true }), false)).toBeNull();
});

test("number shortcuts ignore held keys and IME composition", () => {
	expect(numberShortcut(key({ code: "Digit2", altKey: true, repeat: true }), false)).toBeNull();
	expect(numberShortcut(key({ code: "Digit2", altKey: true, isComposing: true }), false)).toBeNull();
	expect(numberShortcut(key({ code: "Digit2", altKey: true, keyCode: 229 }), false)).toBeNull();
});

test("single-key shortcuts fire for ? and / on the page", () => {
	expect(singleKeyShortcut(key({ key: "?", shiftKey: true, target: page }), on)).toBe("?");
	expect(singleKeyShortcut(key({ key: "/", target: page }), on)).toBe("/");
	expect(singleKeyShortcut(key({ key: "/", shiftKey: true, target: page }), on)).toBe("/");
	expect(singleKeyShortcut(key({ key: "a", target: page }), on)).toBeNull();
});

test("single-key shortcuts never fire while typing", () => {
	expect(singleKeyShortcut(key({ key: "?", target: input }), on)).toBeNull();
	expect(singleKeyShortcut(key({ key: "/", target: editor }), on)).toBeNull();
	expect(isEditableTarget(input)).toBe(true);
	expect(isEditableTarget(editor)).toBe(true);
	expect(isEditableTarget(page)).toBe(false);
	expect(isEditableTarget(null)).toBe(false);
});

test("single-key shortcuts ignore modifiers, repeat, IME, open overlays and the off setting", () => {
	expect(singleKeyShortcut(key({ key: "/", ctrlKey: true, target: page }), on)).toBeNull();
	expect(singleKeyShortcut(key({ key: "/", metaKey: true, target: page }), on)).toBeNull();
	expect(singleKeyShortcut(key({ key: "?", altKey: true, target: page }), on)).toBeNull();
	expect(singleKeyShortcut(key({ key: "?", repeat: true, target: page }), on)).toBeNull();
	expect(singleKeyShortcut(key({ key: "?", isComposing: true, target: page }), on)).toBeNull();
	expect(singleKeyShortcut(key({ key: "?", target: page }), { enabled: true, overlayOpen: true })).toBeNull();
	expect(singleKeyShortcut(key({ key: "?", target: page }), { enabled: false, overlayOpen: false })).toBeNull();
});

test("modifier shortcuts do not depend on the single-key setting", () => {
	expect(isModK(key({ key: "k", ctrlKey: true }))).toBe(true);
	expect(isModK(key({ key: "K", metaKey: true }))).toBe(true);
	expect(isModK(key({ key: "k" }))).toBe(false);
	expect(isModK(key({ key: "k", ctrlKey: true, repeat: true }))).toBe(false);
	expect(numberShortcut(key({ code: "Digit1", altKey: true }), false)).toBe(1);
});

test("platform detection", () => {
	expect(isMacPlatform("MacIntel")).toBe(true);
	expect(isMacPlatform("macOS")).toBe(true);
	expect(isMacPlatform("Linux x86_64")).toBe(false);
	expect(isMacPlatform("Win32")).toBe(false);
});
