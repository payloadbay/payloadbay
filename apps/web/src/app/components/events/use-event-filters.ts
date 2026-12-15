"use client";

import { useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

export type QuickTabId = "all" | "attention" | "progress";

export type TimeRange = "" | "1h" | "24h" | "7d" | "30d" | "custom";

export const timeRanges: { id: TimeRange; label: string; minutes?: number }[] = [
	{ id: "", label: "Any time" },
	{ id: "1h", label: "Last hour", minutes: 60 },
	{ id: "24h", label: "Last 24 hours", minutes: 24 * 60 },
	{ id: "7d", label: "Last 7 days", minutes: 7 * 24 * 60 },
	{ id: "30d", label: "Last 30 days", minutes: 30 * 24 * 60 },
];

/** Every filter of the event log lives in the URL, so the back link returns to the same list. */
export type EventFilters = {
	search: string;
	range: TimeRange;
	from: number | null;
	to: number | null;
	route: string;
	organization: string;
	workspace: string;
	project: string;
	statuses: string[];
	method: string;
	version: string;
	tab: QuickTabId;
	event: string;
	stage: string;
};

const keys = {
	search: "q",
	range: "range",
	from: "from",
	to: "to",
	route: "route",
	organization: "organization",
	workspace: "workspace",
	project: "project",
	statuses: "status",
	method: "method",
	version: "version",
	tab: "tab",
	event: "event",
	stage: "stage",
} as const satisfies Record<keyof EventFilters, string>;

export type FilterPatch = Partial<EventFilters>;

/** `?state=delivery_failed` (repeatable or comma-separated) is accepted as an alias of `status`, for links from other pages. */
const stateAlias = "state";

const attentionStates = new Set(["delivery_failed", "failed_terminal", "retry_wait", "error"]);

function readStatuses(params: URLSearchParams) {
	const own = (params.get(keys.statuses) ?? "").split(",");
	const alias = params.getAll(stateAlias).flatMap((value) => value.split(","));

	return [...new Set([...own, ...alias].map((value) => value.trim()).filter(Boolean))];
}

/** A link that only asks for problem states opens on "Needs attention". */
function aliasTab(params: URLSearchParams) {
	const alias = params
		.getAll(stateAlias)
		.flatMap((value) => value.split(","))
		.filter(Boolean);

	return alias.length && alias.every((state) => attentionStates.has(state)) ? "attention" : "all";
}

export function useEventFilters() {
	const params = useSearchParams();
	const pathname = usePathname();
	const router = useRouter();

	const filters = useMemo<EventFilters>(() => {
		const number = (value: string | null) => (value && Number.isFinite(Number(value)) ? Number(value) : null);

		const range = params.get(keys.range) ?? "";
		const tab = params.get(keys.tab) ?? aliasTab(params);

		return {
			search: params.get(keys.search) ?? "",
			range: (["1h", "24h", "7d", "30d", "custom"].includes(range) ? range : "") as TimeRange,
			from: number(params.get(keys.from)),
			to: number(params.get(keys.to)),
			route: params.get(keys.route) ?? "",
			organization: params.get(keys.organization) ?? "",
			workspace: params.get(keys.workspace) ?? "",
			project: params.get(keys.project) ?? "",
			statuses: readStatuses(params),
			method: params.get(keys.method) ?? "",
			version: params.get(keys.version) ?? "",
			tab: (["attention", "progress"].includes(tab) ? tab : "all") as QuickTabId,
			event: params.get(keys.event) ?? "",
			stage: params.get(keys.stage) ?? "",
		};
	}, [params]);

	/** The URL for a set of changes, keeping unrelated parameters (such as the route page's `section`). */
	const hrefFor = useCallback(
		(patch: FilterPatch) => {
			const next = new URLSearchParams(params.toString());

			// Links from other pages use `state=`; rewrite them to this page's parameters on the first change.
			if (next.has(stateAlias)) {
				const statuses = readStatuses(params);
				const tab = aliasTab(params);
				next.delete(stateAlias);
				if (statuses.length) next.set(keys.statuses, statuses.join(","));
				if (!next.has(keys.tab) && tab !== "all") next.set(keys.tab, tab);
			}

			for (const [name, value] of Object.entries(patch) as [keyof EventFilters, EventFilters[keyof EventFilters]][]) {
				const key = keys[name];
				const text = Array.isArray(value) ? value.join(",") : value === null || value === undefined ? "" : String(value);

				if (!text || (name === "tab" && text === "all")) next.delete(key);
				else next.set(key, text);
			}

			const query = next.toString();

			return query ? `${pathname}?${query}` : pathname;
		},
		[params, pathname],
	);

	const update = useCallback((patch: FilterPatch) => router.replace(hrefFor(patch), { scroll: false }), [router, hrefFor]);

	return { filters, update, hrefFor };
}
