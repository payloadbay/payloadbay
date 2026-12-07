"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * What a table looked like the last time it rendered on this page, so the next load can draw a
 * skeleton with the same number of rows, columns and layout instead of a generic placeholder
 * (a content-aware, "remembered" skeleton). Stored per browser in localStorage; nothing personal.
 */
export type TableShape = {
	/** Rows shown on the current page last time (0 when the table was empty). */
	rows: number;
	/** The page size the user picked. */
	pageSize: number;
	/** Which layout fit last time. */
	layout: "table" | "cards";
	/** Fixed widths of the visible columns (`null` for flexible ones). */
	columns: (number | null)[];
	dense: boolean;
};

export const PAGE_SIZES = [25, 50, 100] as const;

export const DEFAULT_PAGE_SIZE = 50;

const PREFIX = "pb:table:v1:";

const listeners = new Set<() => void>();

function storageKey(key: string) {
	return PREFIX + key;
}

function read(key: string): string | null {
	try {
		return window.localStorage.getItem(storageKey(key));
	} catch {
		return null;
	}
}

function subscribe(listener: () => void) {
	listeners.add(listener);

	return () => {
		listeners.delete(listener);
	};
}

function parse(raw: string | null): TableShape | null {
	if (!raw) return null;
	try {
		const shape = JSON.parse(raw) as Partial<TableShape>;
		if (typeof shape.rows !== "number" || typeof shape.pageSize !== "number") return null;

		return {
			rows: Math.max(0, Math.min(shape.rows, shape.pageSize)),
			pageSize: (PAGE_SIZES as readonly number[]).includes(shape.pageSize) ? shape.pageSize : DEFAULT_PAGE_SIZE,
			layout: shape.layout === "cards" ? "cards" : "table",
			columns: Array.isArray(shape.columns) ? shape.columns : [],
			dense: Boolean(shape.dense),
		};
	} catch {
		return null;
	}
}

/**
 * The remembered shape for `key` (null on the server and before anything was stored) and a
 * function that stores a new one. The key should name the table and the page it is on, so the
 * members of one project don't size the skeleton of another.
 */
export function useTableMemory(key: string) {
	// The raw string is the snapshot: it is stable between renders, unlike a freshly parsed object.
	const raw = useSyncExternalStore(
		subscribe,
		() => read(key),
		() => null,
	);

	const remember = useCallback(
		(shape: TableShape) => {
			const next = JSON.stringify(shape);
			if (read(key) === next) return;
			try {
				window.localStorage.setItem(storageKey(key), next);
			} catch {
				return;
			}

			for (const listener of listeners) listener();
		},
		[key],
	);

	return [parse(raw), remember] as const;
}
