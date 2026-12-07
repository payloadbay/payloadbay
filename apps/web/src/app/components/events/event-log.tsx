"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Card, Checkbox, CheckboxGroup, Label, Tooltip } from "@heroui/react";
import { IconArrowUp, IconPlayerPause, IconPlayerPlay, IconRefresh } from "@tabler/icons-react";
import type { Selection } from "react-aria-components";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { formatDateTime, formatNumber, pluralize } from "@lib/format";
import { resolveStatus } from "@lib/status";
import { useApiResource } from "@lib/use-api-resource";
import { useLiveSubscription } from "@components/live-subscription";
import { PublicationPicker } from "@components/publication-picker";
import { useDashboard } from "@components/shell/dashboard-context";
import { FilterBar, FilterSelect, QuickTabs, SelectionBar, type ActiveFilter } from "@components/ui/filter-bar";
import { Page } from "@components/ui/page-header";
import { ErrorState, NoAccessState } from "@components/ui/page-state";
import { RefreshHint } from "@components/ui/refresh-hint";
import { RelativeTime } from "@components/ui/relative-time";
import { ResourceTable, type ResourceColumn } from "@components/ui/resource-table";
import { SegmentedMeter } from "@components/ui/segmented-meter";
import { StatusChip } from "@components/ui/status-chip";
import { HistogramLegend, TimeHistogram, type HistogramBin } from "@components/ui/time-histogram";
import { EventDetail } from "@components/events/event-detail";
import { NoEventsYet, NoMatchingEvents, type WayOut } from "@components/events/event-empty";
import { deliverySummary, eventStatus, isAccepted, isInProgress, isNeedsAttention, outcomeOf, outcomeSeries, type EventPage, type EventSummary, type Stage } from "@components/events/event-model";
import { BulkReplayDialog } from "@components/events/event-replay";
import { timeRanges, useEventFilters, type EventFilters, type QuickTabId } from "@components/events/use-event-filters";

type EventLogProps = { projectId?: string; endpointId?: string; embedded?: boolean };

const pageSize = 100;

/** Status filters grouped by the stage they belong to; values are the API's history states. */
const statusGroups: { label: string; states: string[]; domain: "event" | "run" }[] = [
	{ label: "Ingress", states: ["accept", "reject", "respondOnly", "error"], domain: "event" },
	{ label: "Processing", states: ["queued", "running", "retry_wait", "succeeded", "failed_terminal"], domain: "run" },
	{ label: "Delivery", states: ["delivered", "delivery_failed"], domain: "event" },
];

const statusLabel = (state: string) => {
	const group = statusGroups.find((item) => item.states.includes(state));

	return `${group?.label ?? "Status"}: ${resolveStatus(group?.domain ?? "event", state).label}`;
};

/** Server states behind the quick tabs, used when selecting every matching event. */
const tabStates: Record<QuickTabId, string[]> = {
	all: [],
	attention: ["failed_terminal", "delivery_failed", "retry_wait"],
	progress: ["queued", "running"],
};

const tabNames: Record<QuickTabId, string> = {
	all: "",
	attention: "Needs attention",
	progress: "In progress",
};

const liveKinds = ["event.recorded", "event.accepted", "events.pruned", "execution.changed", "attempt.completed", "resync-required"] as const;

function timeWindow(filters: EventFilters, now: number): [number, number] | null {
	if (filters.range === "custom" && filters.from !== null && filters.to !== null) return [filters.from, filters.to];

	const minutes = timeRanges.find((range) => range.id === filters.range)?.minutes;

	return minutes ? [now - minutes * 60_000, now] : null;
}

/** Filters the API can't apply yet (search, method, time) run over the loaded events. */
function matchesClient(event: EventSummary, filters: Pick<EventFilters, "search" | "method">, window: [number, number] | null) {
	const search = filters.search.trim().toLowerCase();

	if (search && !event.id.toLowerCase().includes(search) && !event.endpointName.toLowerCase().includes(search) && !(event.method ?? "").toLowerCase().includes(search)) return false;
	if (filters.method && event.method !== filters.method) return false;

	if (window) {
		const time = new Date(event.receivedAt).getTime();
		if (time < window[0] || time > window[1]) return false;
	}

	return true;
}

function matchesTab(event: EventSummary, tab: QuickTabId) {
	const status = eventStatus(event);

	if (tab === "attention") return isNeedsAttention(status);
	if (tab === "progress") return isInProgress(status);

	return true;
}

function buildHistogram(events: EventSummary[], window: [number, number]): { data: HistogramBin[]; binMinutes: number } {
	const span = Math.max(window[1] - window[0], 60 * 60_000);
	const binMinutes = [5, 15, 30, 60, 120, 240, 720, 1440].find((minutes) => span / (minutes * 60_000) <= 48) ?? 1440;
	const size = binMinutes * 60_000;
	const start = Math.floor(window[0] / size) * size;
	const data: HistogramBin[] = [];

	for (let time = start; time <= window[1]; time += size)
		data.push({
			time,
			delivered: 0,
			progress: 0,
			warning: 0,
			failed: 0,
			responseOnly: 0,
		});

	for (const event of events) {
		const index = Math.floor((new Date(event.receivedAt).getTime() - start) / size);
		const bin = data[index];
		if (!bin) continue;
		const key = outcomeOf(eventStatus(event));
		bin[key] = Number(bin[key]) + 1;
	}

	return { data, binMinutes };
}

/**
 * While the Delivery column fits (selection 40 + status 148 + route 200 + delivery 240 + received 112 = 740 px),
 * it carries the summary; below that the table drops it and the Route cell shows it as a second line.
 */
const deliveryInRouteClass = "mt-0.5 flex min-w-0 @min-[740px]/events:hidden";

function DeliveryCell({ event }: { event: EventSummary }) {
	const summary = deliverySummary(event);

	return (
		<span className='flex min-w-0 items-center gap-2'>
			{summary.segments ? <SegmentedMeter segments={summary.segments} valueText={summary.valueText ?? summary.text} className='w-10 shrink-0' /> : <span aria-hidden='true' className='w-10 shrink-0' />}
			<span className='text-muted min-w-0 truncate text-sm'>
				{summary.text}
				{summary.emphasis && (
					<>
						{" · "}
						<span className='text-danger'>{summary.emphasis}</span>
					</>
				)}
			</span>
		</span>
	);
}

export function EventLog({ projectId, endpointId, embedded = false }: EventLogProps) {
	const { subscribe, status: liveStatus } = useLiveSubscription();
	const { organizations, projects, workspaces } = useDashboard();
	const { filters, update, hrefFor } = useEventFilters();

	const [page, setPage] = useState<EventPage>({ items: [], nextCursor: null });
	const [routes, setRoutes] = useState<{ id: string; name: string }[]>([]);
	const [selection, setSelection] = useState<{ scope: string; ids: string[] }>({ scope: "", ids: [] });
	const [paused, setPaused] = useState(false);
	const [pending, setPending] = useState<EventSummary[]>([]);
	const [highlighted, setHighlighted] = useState<Set<string>>(new Set());
	const [detailRevision, setDetailRevision] = useState(0);
	const [bulkOpen, setBulkOpen] = useState(false);
	const [bulkRound, setBulkRound] = useState(0);
	const [selecting, setSelecting] = useState(false);
	const [now, setNow] = useState(() => Date.now());

	const listRef = useRef<HTMLDivElement>(null);
	const pageRef = useRef(page);
	const busyRef = useRef(false);

	pageRef.current = page;

	const activeProject = projectId ?? filters.project;
	const activeRoute = endpointId ?? filters.route;

	const serverQuery = useMemo(() => {
		const params = new URLSearchParams();
		if (activeProject && !projectId) params.set("projectId", activeProject);
		if (!activeProject && filters.workspace) params.set("workspaceId", filters.workspace);
		if (activeRoute) params.set("endpointId", activeRoute);
		if (filters.version && activeRoute) params.set("publicationId", filters.version);
		for (const state of filters.statuses) params.append("state", state);

		return params;
	}, [activeProject, projectId, filters.workspace, activeRoute, filters.version, filters.statuses]);

	const listUrl = useCallback(
		(cursor?: string) => {
			const params = new URLSearchParams(serverQuery);
			params.set("limit", String(pageSize));
			if (cursor) params.set("cursor", cursor);

			return (projectId ? "/projects/" + projectId + "/events?" : "/events?") + params;
		},
		[serverQuery, projectId],
	);

	// A selection belongs to one list; changing the server filters starts a new one.
	const selectionScope = listUrl();
	const selectedIds = selection.scope === selectionScope ? selection.ids : [];

	const setSelectedIds = (next: string[] | ((previous: string[]) => string[])) => setSelection((current) => ({ scope: selectionScope, ids: typeof next === "function" ? next(current.scope === selectionScope ? current.ids : []) : next }));

	busyRef.current = paused || selectedIds.length > 0 || (listRef.current?.getBoundingClientRect().top ?? 0) < 0;

	// The first page comes from the visit cache at once (switching back to Events is instant) and refreshes;
	// older pages, live merges and the "N new events" pill stay local to this list.
	const firstPage = useApiResource<EventPage>(listUrl());

	const [syncedPage, setSyncedPage] = useState<EventPage | undefined>(undefined);

	if (firstPage.data && firstPage.data !== syncedPage) {
		setSyncedPage(firstPage.data);
		setPage(firstPage.data);
		setPending([]);
	}

	// Time ranges ("Last hour") move with the clock.
	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 60_000);

		return () => window.clearInterval(timer);
	}, []);

	const loading = firstPage.isLoading && !page.items.length;
	const failure = firstPage.error ? { status: firstPage.error instanceof ApiFailure ? firstPage.error.status : undefined, message: firstPage.error.message } : null;
	const reload = firstPage.refresh;

	async function loadMore() {
		if (!page.nextCursor) return;

		try {
			const result = await api<EventPage>(listUrl(page.nextCursor));
			setPage((previous) => ({ items: [...previous.items, ...result.items.filter((item) => !previous.items.some((known) => known.id === item.id))], nextCursor: result.nextCursor }));
		} catch (cause) {
			notify.failed("Couldn't load older events", { description: cause instanceof Error ? cause.message : undefined, retry: () => void loadMore() });
		}
	}

	useEffect(() => {
		if (!activeProject || endpointId) return;
		let active = true;

		api<{ id: string; name: string }[]>("/projects/" + activeProject + "/endpoints").then(
			(rows) => active && setRoutes(rows),
			() => active && setRoutes([]),
		);

		return () => {
			active = false;
		};
	}, [activeProject, endpointId]);

	const highlight = useCallback((ids: string[]) => {
		if (!ids.length) return;
		setHighlighted((previous) => new Set([...previous, ...ids]));
		window.setTimeout(() => setHighlighted((previous) => new Set([...previous].filter((id) => !ids.includes(id)))), 3000);
	}, []);

	// Live updates: rows update in place; new events go on top, or into the "N new events" pill while the user is busy.
	const merge = useCallback(async () => {
		try {
			const result = await api<EventPage>(listUrl());
			const current = pageRef.current;
			const known = new Set(current.items.map((item) => item.id));
			const fresh = new Map(result.items.map((item) => [item.id, item]));
			const newest = current.items[0]?.receivedAt ?? "";
			const incoming = result.items.filter((item) => !known.has(item.id) && item.receivedAt >= newest);

			setNow(Date.now());

			if (paused) {
				setPending((previous) => [...incoming.filter((item) => !previous.some((known) => known.id === item.id)), ...previous]);

				return;
			}

			const updated = current.items.map((item) => fresh.get(item.id) ?? item);

			if (busyRef.current) {
				setPage({ ...current, items: updated });
				setPending((previous) => [...incoming.filter((item) => !previous.some((known) => known.id === item.id)), ...previous]);
			} else {
				setPage({ ...current, items: [...incoming, ...updated] });
				highlight(incoming.map((item) => item.id));
			}
		} catch {
			// The next update tries again; a failed live refresh doesn't replace the list with an error.
		}
	}, [listUrl, paused, highlight]);

	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		let full = false;

		const schedule = (kind: (typeof liveKinds)[number]) => () => {
			setDetailRevision((value) => value + 1);
			if (kind === "events.pruned" || kind === "resync-required") full = true;
			if (timer) return;
			timer = setTimeout(() => {
				timer = undefined;
				if (full && !paused) void reload();
				else void merge();
				full = false;
			}, 150);
		};

		const stops = liveKinds.map((kind) => subscribe(kind, schedule(kind)));

		return () => {
			for (const stop of stops) stop();
			if (timer) clearTimeout(timer);
		};
	}, [subscribe, merge, reload, paused]);

	function showPending() {
		setPage((previous) => ({ ...previous, items: [...pending.filter((item) => !previous.items.some((known) => known.id === item.id)), ...previous.items] }));
		highlight(pending.map((item) => item.id));
		setPending([]);
		listRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
	}

	// ----- Derived lists

	const activeWindow = timeWindow(filters, now);
	const base = page.items.filter((event) => matchesClient(event, filters, activeWindow));
	const visible = base.filter((event) => matchesTab(event, filters.tab));

	const counts = {
		all: base.length,
		attention: base.filter((event) => matchesTab(event, "attention")).length,
		progress: base.filter((event) => matchesTab(event, "progress")).length,
	};

	const histogramEvents = page.items.filter((event) => matchesClient(event, { ...filters }, null));
	const oldest = page.items.length ? new Date(page.items[page.items.length - 1].receivedAt).getTime() : now - 24 * 60 * 60_000;
	const histogram = buildHistogram(histogramEvents, activeWindow ?? [Math.min(oldest, now - 60 * 60_000), now]);

	const replayableProjects = new Set(projects.filter((project) => project.permissions.includes("events.replay")).map((project) => project.id));

	const canReplay = (event: EventSummary) => isAccepted(event) && replayableProjects.has(event.projectId);

	const canReplayAny = replayableProjects.size > 0;
	const visibleReplayable = visible.filter(canReplay);
	const notReplayableIds = visible.filter((event) => !canReplay(event)).map((event) => event.id);
	const clientFiltered = Boolean(filters.search || filters.method || activeWindow);

	const methods = [...new Set(page.items.map((event) => event.method).filter((method): method is string => Boolean(method)))].sort();

	// ----- Filters

	const routeName = routes.find((route) => route.id === filters.route)?.name ?? "Route";
	const rangeLabel = filters.range === "custom" && filters.from !== null && filters.to !== null ? `${formatDateTime(filters.from)} – ${formatDateTime(filters.to)}` : (timeRanges.find((range) => range.id === filters.range)?.label ?? "");

	const active: ActiveFilter[] = [
		...(filters.range ? [{ id: "range", label: rangeLabel, onRemove: () => update({ range: "", from: null, to: null }) }] : []),
		...(!projectId && filters.workspace
			? [
					{
						id: "workspace",
						label: `Workspace: ${workspaces.find((item) => item.id === filters.workspace)?.name ?? "Unknown"}`,
						onRemove: () =>
							update({
								workspace: "",
								project: "",
								route: "",
								version: "",
							}),
					},
				]
			: []),
		...(!projectId && filters.project ? [{ id: "project", label: `Project: ${projects.find((item) => item.id === filters.project)?.name ?? "Unknown"}`, onRemove: () => update({ project: "", route: "", version: "" }) }] : []),
		...(!endpointId && filters.route ? [{ id: "route", label: `Route: ${routeName}`, onRemove: () => update({ route: "", version: "" }) }] : []),
		...filters.statuses.map((state) => ({ id: "status-" + state, label: statusLabel(state), onRemove: () => update({ statuses: filters.statuses.filter((item) => item !== state) }) })),
		...(filters.method ? [{ id: "method", label: `Method: ${filters.method}`, onRemove: () => update({ method: "" }) }] : []),
		...(filters.version ? [{ id: "version", label: "Script version", onRemove: () => update({ version: "" }) }] : []),
	];

	const clearAll = () =>
		update({
			search: "",
			range: "",
			from: null,
			to: null,
			workspace: "",
			project: "",
			route: "",
			statuses: [],
			method: "",
			version: "",
			tab: "all",
		});

	const rangeOptions = [...timeRanges.map((range) => ({ id: range.id as string, label: range.label })), ...(filters.range === "custom" ? [{ id: "custom", label: "Custom range" }] : [])];

	const inlineFilters = (
		<>
			<FilterSelect label='Time range' value={filters.range} options={rangeOptions} onChange={(value) => update({ range: value as EventFilters["range"], from: null, to: null })} />
			{!endpointId && activeProject && <FilterSelect label='Route' value={filters.route} options={[{ id: "", label: "All routes" }, ...routes.map((route) => ({ id: route.id, label: route.name }))]} onChange={(value) => update({ route: value, version: "" })} />}
		</>
	);

	const moreFilters = (
		<>
			{!projectId && (
				<div className='flex flex-col gap-3'>
					<FilterSelect
						label='Workspace'
						value={filters.workspace}
						options={[{ id: "", label: "All workspaces" }, ...workspaces.map((workspace) => ({ id: workspace.id, label: workspace.name }))]}
						onChange={(value) =>
							update({
								workspace: value,
								project: "",
								route: "",
								version: "",
							})
						}
						className='md:w-full'
					/>
					<FilterSelect label='Project' value={filters.project} options={[{ id: "", label: "All projects" }, ...projects.filter((project) => !filters.workspace || project.workspace_id === filters.workspace).map((project) => ({ id: project.id, label: project.name }))]} onChange={(value) => update({ project: value, route: "", version: "" })} className='md:w-full' />
				</div>
			)}
			{statusGroups.map((group) => (
				<CheckboxGroup key={group.label} variant='secondary' value={filters.statuses.filter((state) => group.states.includes(state))} onChange={(values) => update({ statuses: [...filters.statuses.filter((state) => !group.states.includes(state)), ...values] })}>
					<Label>{group.label}</Label>
					{group.states.map((state) => (
						<Checkbox key={state} value={state}>
							<Checkbox.Content>
								<Checkbox.Control>
									<Checkbox.Indicator />
								</Checkbox.Control>
								{resolveStatus(group.domain, state).label}
							</Checkbox.Content>
						</Checkbox>
					))}
				</CheckboxGroup>
			))}
			{methods.length > 1 && <FilterSelect label='Method' value={filters.method} options={[{ id: "", label: "All methods" }, ...methods.map((method) => ({ id: method, label: method }))]} onChange={(value) => update({ method: value })} className='md:w-full' />}
			{activeRoute && <PublicationPicker endpointId={activeRoute} value={filters.version} onChange={(id) => update({ version: id })} allowAll label='Script version' />}
		</>
	);

	// ----- Selection

	async function selectMatching() {
		setSelecting(true);
		try {
			const params = new URLSearchParams(serverQuery);
			if (!filters.statuses.length) for (const state of tabStates[filters.tab]) params.append("state", state);
			const result = await api<{ ids: string[] }>("/events/replay-selection?" + params);
			setSelectedIds(result.ids);
		} catch (cause) {
			notify.failed("Couldn't select the events", { description: cause instanceof Error ? cause.message : undefined });
		} finally {
			setSelecting(false);
		}
	}

	function changeSelection(keys: Selection) {
		const visibleIds = new Set(visible.map((event) => event.id));
		const allowed = new Set(visibleReplayable.map((event) => event.id));
		const next = keys === "all" ? [...allowed] : [...keys].map(String).filter((id) => allowed.has(id));

		// Keep a "select all matching" selection beyond the visible rows unless the user unchecked a visible row.
		setSelectedIds((previous) => [...previous.filter((id) => !visibleIds.has(id)), ...next]);
	}

	const selectedRoutes = selectedIds.map((id) => page.items.find((event) => event.id === id)).map((event) => (event ? { id: event.endpointId, name: event.endpointName } : { id: "unknown", name: "Older events" }));

	// ----- Detail

	const detailIndex = filters.event ? visible.findIndex((event) => event.id === filters.event) : -1;

	if (filters.event) {
		const backHref = hrefFor({ event: "", stage: "" });

		return (
			<EventDetail
				key={filters.event}
				eventId={filters.event}
				stage={filters.stage}
				onStageChange={(stage: Stage) => update({ stage })}
				backHref={backHref}
				position={
					detailIndex >= 0
						? {
								index: detailIndex,
								total: visible.length,
								newerHref: detailIndex > 0 ? hrefFor({ event: visible[detailIndex - 1].id, stage: "" }) : undefined,
								olderHref: detailIndex < visible.length - 1 ? hrefFor({ event: visible[detailIndex + 1].id, stage: "" }) : undefined,
							}
						: null
				}
				revision={detailRevision}
				onGone={() => update({ event: "", stage: "" })}
				onReplayed={() => void reload()}
			/>
		);
	}

	// ----- States

	const scopeOwner = projectId ? projects.find((project) => project.id === projectId)?.name : organizations.length === 1 ? organizations[0].name : undefined;
	const scopeName = endpointId ? "this route" : scopeOwner ? `a route in ${scopeOwner}` : "your routes";

	const liveChip = (
		<span className='flex items-center gap-2'>
			<RefreshHint isRefreshing={firstPage.isRefreshing} />
			<StatusChip domain='live' status={paused ? "paused" : liveStatus} dot />
			<Tooltip delay={300}>
				<Button isIconOnly size='sm' variant='outline' aria-label={paused ? "Resume live updates" : "Pause live updates"} onPress={() => setPaused((value) => !value)}>
					{paused ? <IconPlayerPlay size={16} aria-hidden='true' /> : <IconPlayerPause size={16} aria-hidden='true' />}
				</Button>
				<Tooltip.Content>{paused ? "Resume live updates" : "Pause live updates"}</Tooltip.Content>
			</Tooltip>
		</span>
	);

	// Required columns (selection 40 + 148 + 200 + 112) fit from 500 px; Project drops first, then Delivery.
	const columns: ResourceColumn<EventSummary>[] = [
		{
			id: "status",
			label: "Status",
			width: 148,
			render: (event) => <StatusChip domain='event' status={eventStatus(event)} />,
		},
		{
			id: "route",
			label: "Route",
			render: (event) => (
				<span className='flex min-w-0 flex-col'>
					<span className='flex min-w-0 items-center gap-2'>
						<span className='text-muted shrink-0 font-mono text-xs'>{event.method ?? "POST"}</span>
						<span className='min-w-0 truncate font-medium'>{event.endpointName}</span>
					</span>
					<span className={deliveryInRouteClass}>
						<DeliveryCell event={event} />
					</span>
				</span>
			),
		},
		{
			id: "delivery",
			label: "Delivery",
			width: 240,
			optional: true,
			render: (event) => <DeliveryCell event={event} />,
		},
		...(!projectId
			? [
					{
						id: "project",
						label: "Project",
						width: 150,
						optional: true,
						render: (event: EventSummary) => <span className='text-muted truncate text-sm'>{projects.find((project) => project.id === event.projectId)?.name ?? "—"}</span>,
					},
				]
			: []),
		{
			id: "received",
			label: "Received",
			width: 112,
			align: "end",
			render: (event) => <RelativeTime value={event.receivedAt} className='text-muted text-sm' />,
		},
	];

	const mobileRow = (event: EventSummary) => ({
		// Status sits on the first line only (mockup frame 5), so the delivery line below gets the full width.
		title: (
			<span className='flex min-w-0 items-center gap-2'>
				<StatusChip domain='event' status={eventStatus(event)} className='shrink-0' />
				<span className='min-w-0 truncate'>{event.endpointName}</span>
			</span>
		),
		meta: <RelativeTime value={event.receivedAt} />,
		detail: <DeliveryCell event={event} />,
	});

	const header = {
		title: embedded ? "Route events" : "Events",
		description: `Every request to ${scopeName}, newest first.`,
		actions: liveChip,
	};

	if (loading)
		return (
			<Page {...header}>
				<ResourceTable label='Stored events' rows={[]} getId={(event) => event.id} columns={columns} mobile={mobileRow} dense isLoading />
			</Page>
		);

	if (failure && !page.items.length) {
		if (failure.status === 403)
			return (
				<Page {...header}>
					<NoAccessState title="You can't view these events" description='Ask a project admin for access to its events.' />
				</Page>
			);

		return (
			<Page {...header}>
				<ErrorState title='Events unavailable' description="The events couldn't be loaded. Check your connection and try again." retryLabel='Try again' onRetry={() => void reload()} />
			</Page>
		);
	}

	const anyFilter = active.length > 0 || Boolean(filters.search) || filters.tab !== "all";

	if (!page.items.length && !anyFilter) {
		return (
			<Page {...header}>
				<NoEventsYet projectIds={activeProject ? [activeProject] : projects.map((project) => project.id)} endpointId={endpointId} createHref={projectId ? `/projects/${projectId}` : "/projects"} />
			</Page>
		);
	}

	// ----- Filtered empty

	const countWith = (patch: Partial<EventFilters>) => {
		const next = { ...filters, ...patch };
		const nextWindow = timeWindow(next, now);

		return page.items.filter((event) => matchesClient(event, next, nextWindow) && matchesTab(event, next.tab)).length;
	};

	const ways: WayOut[] = [];
	if (filters.tab !== "all") ways.push({ id: "tab", label: `Show all statuses · ${pluralize(countWith({ tab: "all" }), "event")}`, onPress: () => update({ tab: "all" }) });
	if (filters.search) ways.push({ id: "search", label: `Clear search · ${pluralize(countWith({ search: "" }), "event")}`, onPress: () => update({ search: "" }) });
	if (filters.range && filters.range !== "30d") ways.push({ id: "range", label: `Last 30 days · ${pluralize(countWith({ range: "30d", from: null, to: null }), "event")}`, onPress: () => update({ range: "30d", from: null, to: null }) });
	if (filters.method) ways.push({ id: "method", label: `All methods · ${pluralize(countWith({ method: "" }), "event")}`, onPress: () => update({ method: "" }) });
	if (filters.statuses.length) ways.push({ id: "status", label: "All statuses", onPress: () => update({ statuses: [] }) });

	const restated = [tabNames[filters.tab], filters.search ? `“${filters.search}”` : "", ...active.map((filter) => filter.label)].filter(Boolean).join(" · ");

	// ----- Table

	return (
		<Page {...header}>
			<div className='flex min-w-0 flex-col gap-3'>
				{selectedIds.length > 0 ? (
					<SelectionBar count={selectedIds.length} total={visibleReplayable.length} selectAllLabel={`Select all ${formatNumber(visibleReplayable.length)} replayable${tabNames[filters.tab] ? ` in ${tabNames[filters.tab]}` : ""}`} onSelectAll={() => setSelectedIds((previous) => [...new Set([...previous, ...visibleReplayable.map((event) => event.id)])])} onClear={() => setSelectedIds([])}>
						{page.nextCursor && !clientFiltered && (
							<Button size='sm' variant='tertiary' isDisabled={selecting} onPress={() => void selectMatching()}>
								Select all matching
							</Button>
						)}
						<Button
							size='sm'
							onPress={() => {
								setBulkRound((value) => value + 1);
								setBulkOpen(true);
							}}
						>
							<IconRefresh size={16} aria-hidden='true' />
							Replay {pluralize(selectedIds.length, "event")}…
						</Button>
					</SelectionBar>
				) : (
					<FilterBar search={{ value: filters.search, onChange: (value) => update({ search: value }), placeholder: "Search event ID or route" }} more={moreFilters} active={active} onClearAll={active.length ? clearAll : undefined}>
						{inlineFilters}
					</FilterBar>
				)}

				<div className='flex min-w-0 flex-wrap items-center justify-between gap-2'>
					<QuickTabs
						label='Event status'
						value={filters.tab}
						onChange={(tab) => update({ tab: tab as QuickTabId })}
						tabs={[
							{ id: "all", label: "All", count: counts.all },
							{ id: "attention", label: "Needs attention", count: counts.attention },
							{ id: "progress", label: "In progress", count: counts.progress },
						]}
						className='w-full md:w-auto'
					/>
					{canReplayAny && page.nextCursor && !clientFiltered && selectedIds.length === 0 && visibleReplayable.length > 0 && (
						<Button size='sm' variant='tertiary' isDisabled={selecting} onPress={() => void selectMatching()}>
							Select all replayable
						</Button>
					)}
				</div>
			</div>

			{page.items.length > 0 && (
				<Card className='hidden min-w-0 md:flex'>
					<Card.Content className='flex min-w-0 flex-col gap-2'>
						<div className='flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1'>
							<span className='text-sm font-medium'>{pluralize(histogramEvents.length, "event")}</span>
							<HistogramLegend series={[...outcomeSeries]} />
						</div>
						<TimeHistogram data={histogram.data} series={[...outcomeSeries]} binMinutes={histogram.binMinutes} height={embedded ? 72 : 88} label={`Events over time: ${pluralize(histogramEvents.length, "event")}. Drag across the bars to pick a time range.`} onRangeSelect={(from, to) => update({ range: "custom", from: from.getTime(), to: to.getTime() })} />
					</Card.Content>
				</Card>
			)}

			<div ref={listRef} className='relative flex min-w-0 scroll-mt-24 flex-col gap-3'>
				{pending.length > 0 && (
					<div className='sticky top-2 z-10 flex justify-center'>
						<Button size='sm' onPress={showPending} className='shadow-md'>
							<IconArrowUp size={16} aria-hidden='true' />
							{pluralize(pending.length, "new event")}
						</Button>
					</div>
				)}

				<div className='@container/events min-w-0'>
					<ResourceTable
						label='Stored events'
						rows={visible}
						getId={(event) => event.id}
						columns={columns}
						getHref={(event) => hrefFor({ event: event.id, stage: "" })}
						dense
						selectionMode={canReplayAny ? "multiple" : "none"}
						selectedKeys={new Set(selectedIds)}
						onSelectionChange={changeSelection}
						disabledKeys={notReplayableIds}
						disabledReason="This event can't be replayed"
						isHighlighted={(event) => highlighted.has(event.id)}
						mobile={mobileRow}
						empty={<NoMatchingEvents summary={restated ? `Nothing loaded matches ${restated}.` : "Nothing loaded matches these filters."} ways={ways} onClearAll={clearAll} onLoadMore={page.nextCursor ? () => void loadMore() : undefined} />}
					/>
				</div>

				{visible.length > 0 && (
					<div className='text-muted flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm'>
						<span>{pluralize(visible.length, "event")} · newest first</span>
						{page.nextCursor && (
							<Button variant='secondary' size='sm' onPress={() => void loadMore()}>
								Load older events
							</Button>
						)}
					</div>
				)}
			</div>

			<BulkReplayDialog
				key={bulkRound}
				eventIds={selectedIds}
				routes={selectedRoutes}
				isOpen={bulkOpen}
				onOpenChange={setBulkOpen}
				onReplayed={(count) => {
					notify.done("Replay queued", { description: `${pluralize(count, "event")} will run again` });
					setSelectedIds([]);
					void reload();
				}}
			/>
		</Page>
	);
}
