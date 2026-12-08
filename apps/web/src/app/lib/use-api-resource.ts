"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiFailure } from "@lib/api-client";

/**
 * Stale-while-revalidate for API reads. Moving between pages shows the last data for a path at
 * once and refreshes it in the same moment (`isRefreshing` is true meanwhile), so a quick
 * back-and-forth never waits on a skeleton. The cache lives in this module's memory only: a full
 * reload starts empty and shows the page's (remembered-shape) skeleton instead, so nothing older
 * than the current visit is ever shown. It is only written in the browser, never on the server.
 */

type Entry = { data: unknown; at: number };

const MAX_ENTRIES = 100;

const cache = new Map<string, Entry>();

/** Bumped whenever the whole cache is dropped; a read that started in an earlier epoch never writes its result. */
let epoch = 0;

function remember(path: string, data: unknown) {
	cache.delete(path);
	cache.set(path, { data, at: Date.now() });
	if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
}

/** Last data loaded for `path` in this visit, if any. */
export function peekApiCache<T>(path: string): T | undefined {
	return cache.get(path)?.data as T | undefined;
}

/** Forget cached reads, for example after a change that affects many pages. Without a prefix, forgets all. */
export function clearApiCache(prefix?: string) {
	if (!prefix) epoch++;
	for (const key of [...cache.keys()]) if (!prefix || key.startsWith(prefix)) cache.delete(key);
}

let sessionUser: string | null = null;

/** Records which account the cache holds. Any change of account (including from none) forgets everything cached before. */
export function bindApiCacheToUser(userId: string) {
	if (sessionUser !== userId) clearApiCache();
	sessionUser = userId;
}

/** Forget the cache and the remembered account, for sign-out. */
export function resetApiCache() {
	clearApiCache();
	sessionUser = null;
}

export type ApiResource<T> = {
	/** The data: fresh, or from earlier in this visit while `isRefreshing`. */
	data: T | undefined;
	error: ApiFailure | Error | null;
	/** Nothing to show yet: render the skeleton. */
	isLoading: boolean;
	/** Showing earlier data while a fresh copy loads. */
	isRefreshing: boolean;
	/** Load again, keeping the current data on screen. */
	refresh: () => Promise<void>;
	/** Replace the data (after a change the page made itself) and the cached copy. */
	mutate: (next: T | ((current: T | undefined) => T)) => void;
};

/** Reads `path` (relative to /api/v1) with the visit cache. Pass null to wait (for example for an ID). */
export function useApiResource<T>(path: string | null): ApiResource<T> {
	const [state, setState] = useState<{
		path: string | null;
		data: T | undefined;
		error: ApiFailure | Error | null;
		pending: boolean;
	}>(() => ({
		path,
		data: path ? peekApiCache<T>(path) : undefined,
		error: null,
		pending: Boolean(path),
	}));
	const latest = useRef(path);

	// A new path starts from its own cached copy, not the previous path's data.
	if (state.path !== path)
		setState({
			path,
			data: path ? peekApiCache<T>(path) : undefined,
			error: null,
			pending: Boolean(path),
		});

	const load = useCallback(async (target: string) => {
		setState((current) => (current.path === target ? { ...current, pending: true } : current));
		const started = epoch;

		try {
			const data = await api<T>(target);

			// The account changed while this was loading: the answer belongs to the previous one.
			if (started !== epoch) {
				setState((current) => (current.path === target ? { ...current, pending: false } : current));

				return;
			}

			remember(target, data);
			if (latest.current === target)
				setState({
					path: target,
					data,
					error: null,
					pending: false,
				});
		} catch (cause) {
			if (latest.current === target) setState((current) => ({ ...current, error: cause instanceof Error ? cause : new Error(String(cause)), pending: false }));
		}
	}, []);

	useEffect(() => {
		latest.current = path;
		if (path) void load(path);
	}, [path, load]);

	const refresh = useCallback(async () => {
		if (latest.current) await load(latest.current);
	}, [load]);

	const mutate = useCallback((next: T | ((current: T | undefined) => T)) => {
		setState((current) => {
			const data = typeof next === "function" ? (next as (value: T | undefined) => T)(current.data) : next;
			if (current.path) remember(current.path, data);

			return { ...current, data };
		});
	}, []);

	return {
		data: state.data,
		error: state.error,
		isLoading: state.data === undefined && state.pending,
		isRefreshing: state.data !== undefined && state.pending,
		refresh,
		mutate,
	};
}
