"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

export const SINGLE_KEY_STORAGE_KEY = "payloadbay:single-key-shortcuts";

const SINGLE_KEY_EVENT = "payloadbay:single-key-shortcuts-change";

/** The parts of a keyboard event the matching rules read; a real KeyboardEvent satisfies it. */
export type KeyInput = {
	key: string;
	code: string;
	ctrlKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	shiftKey: boolean;
	repeat?: boolean;
	isComposing?: boolean;
	keyCode?: number;
};

type TargetLike = { closest?: (selector: string) => unknown; isContentEditable?: boolean };

const EDITABLE = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='searchbox'], [role='combobox'], .monaco-editor";

/** True for anything a person types into: inputs, textareas, rich-text and code editors. */
export function isEditableTarget(target: unknown) {
	if (!target || typeof target !== "object") return false;
	const element = target as TargetLike;

	return Boolean(element.isContentEditable || element.closest?.(EDITABLE));
}

/** Events to ignore for every shortcut: IME composition and held keys. */
export function isIgnoredKey(event: Pick<KeyInput, "repeat" | "isComposing" | "keyCode">) {
	return Boolean(event.repeat || event.isComposing || event.keyCode === 229);
}

export function isMacPlatform(platform: string) {
	return /mac|iphone|ipad|ipod/i.test(platform);
}

/**
 * The modifier of the number shortcuts. Cmd+1..9 switches browser tabs on macOS and a page never sees it
 * reliably, so macOS uses Ctrl; elsewhere Ctrl+1..9 switches tabs, so Alt.
 */
export function numberModifier(mac: boolean) {
	return mac ? "ctrl" : "alt";
}

/** 1 to 9 for the modifier plus a digit, otherwise null. Uses the physical key: Option+digit types symbols on macOS. */
export function numberShortcut(event: KeyInput, mac: boolean) {
	if (isIgnoredKey(event)) return null;

	const digit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code)?.[1];
	if (!digit) return null;

	const modifier = numberModifier(mac);
	const exact = event.ctrlKey === (modifier === "ctrl") && event.altKey === (modifier === "alt") && !event.metaKey && !event.shiftKey;

	return exact ? Number(digit) : null;
}

export type SingleKey = "?" | "/" | "j" | "k";

/**
 * `?`, `/`, `j` or `k` pressed on its own. Never inside an editor, never with Ctrl, Alt or Cmd, never while an overlay is
 * open, and never when the setting is off.
 */
export function singleKeyShortcut(event: KeyInput & { target?: unknown }, options: { enabled: boolean; overlayOpen: boolean }): SingleKey | null {
	if (!options.enabled || options.overlayOpen || isIgnoredKey(event)) return null;
	if (event.ctrlKey || event.altKey || event.metaKey) return null;
	if (event.key !== "?" && event.key !== "/" && event.key !== "j" && event.key !== "k") return null;
	if (isEditableTarget(event.target)) return null;

	return event.key;
}

/** Ctrl K or Cmd K. */
export function isModK(event: KeyInput) {
	return (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k" && !isIgnoredKey(event);
}

/** Ctrl B (Cmd B on macOS), the sidebar toggle. Never inside an editor, where it is bold or a caret move. */
export function isModB(event: KeyInput & { target?: unknown }, mac: boolean) {
	if (isIgnoredKey(event) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "b") return false;
	if (isEditableTarget(event.target)) return false;

	return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** A dialog, popover or menu is open somewhere; toasts do not count. */
function overlayIsOpen() {
	return Array.from(document.querySelectorAll("[role='dialog'], [role='alertdialog'], [role='menu']")).some((element) => !element.closest("[role='region']"));
}

const subscribers = new Set<(event: KeyboardEvent) => void>();

function dispatch(event: KeyboardEvent) {
	for (const subscriber of Array.from(subscribers)) subscriber(event);
}

/**
 * The one window keydown listener. Every global shortcut subscribes here instead of adding its own listener;
 * held keys and IME composition never reach a handler.
 */
export function useGlobalKeys(handler: (event: KeyboardEvent) => void, enabled = true) {
	const latest = useRef(handler);

	useEffect(() => {
		latest.current = handler;
	});

	useEffect(() => {
		if (!enabled) return;

		const subscriber = (event: KeyboardEvent) => {
			if (!isIgnoredKey(event)) latest.current(event);
		};

		if (subscribers.size === 0) window.addEventListener("keydown", dispatch);
		subscribers.add(subscriber);

		return () => {
			subscribers.delete(subscriber);
			if (subscribers.size === 0) window.removeEventListener("keydown", dispatch);
		};
	}, [enabled]);
}

let sessionSingleKey: boolean | null = null;

function readSingleKey() {
	try {
		const stored = window.localStorage.getItem(SINGLE_KEY_STORAGE_KEY);
		if (stored === "true" || stored === "false") return stored === "true";
	} catch {
		// Storage is unavailable: fall back to this session's choice.
	}

	return sessionSingleKey ?? true;
}

function subscribeSingleKey(notify: () => void) {
	window.addEventListener("storage", notify);
	window.addEventListener(SINGLE_KEY_EVENT, notify);

	return () => {
		window.removeEventListener("storage", notify);
		window.removeEventListener(SINGLE_KEY_EVENT, notify);
	};
}

/** The "Single-key shortcuts" preference: on by default, kept per browser. */
export function useSingleKeyShortcuts() {
	const enabled = useSyncExternalStore(subscribeSingleKey, readSingleKey, () => true);

	const setEnabled = useCallback((next: boolean) => {
		sessionSingleKey = next;
		try {
			window.localStorage.setItem(SINGLE_KEY_STORAGE_KEY, String(next));
		} catch {
			// Private mode or a full quota: the choice lasts for this session only.
		}

		window.dispatchEvent(new Event(SINGLE_KEY_EVENT));
	}, []);

	return [enabled, setEnabled] as const;
}

function subscribeNothing() {
	return () => {};
}

function readMac() {
	const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || "";

	return isMacPlatform(platform);
}

/** True on macOS. False while rendering on the server. */
export function useIsMac() {
	return useSyncExternalStore(subscribeNothing, readMac, () => false);
}

/** `?`, `/`, `j` and `k`: calls `onKey` for the key that was pressed while the single-key setting is on. */
export function useSingleKeyShortcut(keys: SingleKey[], onKey: (key: SingleKey, event: KeyboardEvent) => void, enabled = true) {
	const [allowed] = useSingleKeyShortcuts();

	const wanted = keys.join("");

	useGlobalKeys((event) => {
		const key = singleKeyShortcut(event, { enabled: allowed, overlayOpen: overlayIsOpen() });
		if (key && wanted.includes(key)) onKey(key, event);
	}, enabled);
}

/**
 * Alt+1..9 (Ctrl+1..9 on macOS) while `enabled`: calls `onNumber` with the 1-based position. Ignored inside inputs
 * and editors unless `inEditable` is set, which only an open picker with its own search field does.
 */
export function useNumberShortcut(onNumber: (position: number, event: KeyboardEvent) => void, enabled: boolean, inEditable = false) {
	const mac = useIsMac();

	useGlobalKeys((event) => {
		if (!inEditable && isEditableTarget(event.target)) return;
		const position = numberShortcut(event, mac);
		if (position) onNumber(position, event);
	}, enabled);
}

/** Ctrl B / Cmd B: calls `onToggle` outside editors. */
export function useModB(onToggle: (event: KeyboardEvent) => void) {
	const mac = useIsMac();

	useGlobalKeys((event) => {
		if (isModB(event, mac)) onToggle(event);
	});
}

/** Ctrl K / Cmd K. Exactly one mounted component should own it. */
export function useModK(onModK: (event: KeyboardEvent) => void) {
	useGlobalKeys((event) => {
		if (isModK(event)) onModK(event);
	});
}
