"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { Avatar, Card, Chip, Skeleton } from "@heroui/react";
import { IconActivity, IconChevronRight, IconRoute, IconStack2 } from "@tabler/icons-react";
import type { ProjectSummary, TrafficSnapshot, WorkspaceSummary } from "@types";
import { useApiResource } from "@lib/use-api-resource";
import { formatNumber, formatPercent, formatTime, pluralize } from "@lib/format";
import { BentoGrid } from "@components/ui/bento-grid";
import { KPI } from "@components/ui/display";
import { EmptyState } from "@components/ui/page-state";
import { ProblemAlert } from "@components/ui/problem-alert";
import { RelativeTime } from "@components/ui/relative-time";
import { ResourceTable } from "@components/ui/resource-table";
import { StatusChip } from "@components/ui/status-chip";
import { outcomeColors } from "@components/ui/time-histogram";
import { useLiveSubscription } from "@components/live-subscription";

export type OverviewSnapshot = TrafficSnapshot;

const liveKinds = ["event.recorded", "event.accepted", "events.pruned", "execution.changed", "attempt.completed", "resync-required"] as const;

/** The place an overview describes: one organization, one workspace, or null while there is nothing to load. */
export type OverviewPlace = { organizationId: string } | { workspaceId: string } | null;

/** Reads the `/overview` of one place with the visit cache and refreshes it on live changes. A failed refresh keeps the last figures on screen. */
export function useOverviewSnapshot(place: OverviewPlace) {
	const enabled = place !== null;

	const { subscribe, status } = useLiveSubscription();
	const { data: overview, error, isLoading, isRefreshing, refresh } = useApiResource<OverviewSnapshot>(place ? "/overview?" + new URLSearchParams(place) : null);

	// When the figures on screen were loaded, for the stale-figures notice.
	const [loaded, setLoaded] = useState<{ data: OverviewSnapshot | undefined; at: Date | null }>({ data: undefined, at: null });

	if (loaded.data !== overview) setLoaded({ data: overview, at: overview ? new Date() : null });

	useEffect(() => {
		if (!enabled) return;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const schedule = () => {
			if (!timer)
				timer = setTimeout(() => {
					timer = undefined;
					void refresh();
				}, 150);
		};

		const unsubscribe = liveKinds.map((kind) => subscribe(kind, schedule));

		return () => {
			for (const stop of unsubscribe) stop();
			if (timer) clearTimeout(timer);
		};
	}, [enabled, refresh, subscribe]);

	return {
		overview: overview ?? null,
		error: error ? error.message || "Request failed" : "",
		updatedAt: loaded.at,
		load: refresh,
		isLoading,
		isRefreshing,
		liveStatus: status,
	};
}

type Health = { status: "danger" | "warning"; title: string; cause: string } | null;

/**
 * Danger at ≥ 50 % of events failed, or ≥ 20 failed events that are also ≥ 1 % of events; warning at ≥ 5 %, or when
 * events are only retrying; nothing otherwise. Counts events, so a delivery that succeeded after retries is not a
 * failure, and an event still being retried is told apart from one that gave up.
 */
export function deliveryHealth(totals: Record<string, number>): Health {
	const attention = totals.eventsNeedingAttention ?? 0;
	const retrying = totals.eventsRetrying ?? 0;
	const failed = totals.eventsFailed ?? attention - retrying;
	const events = totals.events ?? 0;

	if (!attention || !events) return null;
	const ratio = failed / events;
	const tail = retrying ? ` ${pluralize(retrying, "event")} still retrying; they deliver on their own once the target works.` : "";
	const cause = `${formatNumber(failed)} of ${pluralize(events, "event")} failed in the last 24 hours.${tail}`;

	if (failed && ratio >= 0.5) return { status: "danger", title: "Most events failed", cause };
	if (failed >= 20 && ratio >= 0.01) return { status: "danger", title: "Many events failed", cause };
	if (failed && ratio >= 0.05) return { status: "warning", title: "Some events failed", cause };
	if (retrying && retrying / events >= 0.05) return { status: "warning", title: "Deliveries are retrying", cause: `${pluralize(retrying, "event")} retrying, ${formatNumber(failed)} failed in the last 24 hours. They deliver on their own once the target works.` };

	return null;
}

/** The Events page with only the events of the place, so it lists what the numbers count. */
export function eventsHref(place: OverviewPlace, filters: Record<string, string> = {}) {
	const query = new URLSearchParams({ ...filters, ...(!place ? {} : "workspaceId" in place ? { workspace: place.workspaceId } : { organization: place.organizationId }) });

	return query.size ? "/events?" + query : "/events";
}

type DeliveryAlertProps = {
	overview: OverviewSnapshot;
	place: OverviewPlace;
	rulesHref?: string;
	rulesLabel?: string;
};

/**
 * Where "Set up failure alerts" leads: the notification rules of the closest place that covers a project nobody is alerted
 * about yet. Undefined when every project already has an active rule, or when you can't add one.
 */
export function failureAlertsHref(projects: ProjectSummary[], workspaces: WorkspaceSummary[]) {
	const open = projects.filter((project) => !project.has_alert_rule);
	const project = open.find((item) => item.permissions.includes("notifications.rules.manage"));
	const workspace = workspaces.find((item) => item.permissions.includes("notifications.rules.manage") && open.some((candidate) => candidate.workspace_id === item.id));
	if (project && (open.length === 1 || !workspace)) return `/projects/${project.id}/notifications`;

	return workspace ? `/workspaces/${workspace.id}/notifications` : undefined;
}

/** The problem-first alert: shown only when events fail. */
export function DeliveryAlert({ overview, place, rulesHref, rulesLabel = "Set up failure alerts" }: DeliveryAlertProps) {
	const health = deliveryHealth(overview.totals);

	if (!health) return null;

	return (
		<BentoGrid.Item span={12} className='lg:col-span-full'>
			<ProblemAlert status={health.status} title={health.title} cause={health.cause} action={{ label: "Review failed events", href: eventsHref(place, { tab: "attention", range: "24h" }) }} secondary={rulesHref ? { label: rulesLabel, href: rulesHref } : undefined} />
		</BentoGrid.Item>
	);
}

/** Shown while the figures on screen are stale. */
export function StaleAlert({ updatedAt, onReconnect, liveStatus = "connected" }: { updatedAt: Date | null; onReconnect: () => void; liveStatus?: "connecting" | "connected" | "reconnecting" | "offline" }) {
	const offline = liveStatus !== "connected";

	return (
		<BentoGrid.Item span={12} className='lg:col-span-full'>
			<ProblemAlert status='warning' title={offline ? "Live updates paused" : "Couldn't refresh"} cause={updatedAt ? `Figures are from ${formatTime(updatedAt)}.` : undefined} action={{ label: offline ? "Reconnect now" : "Try again", onPress: onReconnect }} />
		</BentoGrid.Item>
	);
}

type ShareChipProps = {
	value: number;
	total: number;
	color: "success" | "danger" | "warning" | "default";
	suffix?: string;
};

function ShareChip({ value, total, color, suffix = "" }: ShareChipProps) {
	if (!total) return null;

	return (
		<Chip size='sm' variant='soft' color={color} className='shrink-0 tabular-nums'>
			<Chip.Label>{formatPercent(value / total) + suffix}</Chip.Label>
		</Chip>
	);
}

export type TrafficKpiId = "incoming" | "accepted" | "rejected" | "executions" | "outgoing";

/** Compact KPI cards in pipeline order, each a bento item. */
export function TrafficKpis({ overview, show = ["incoming", "accepted", "rejected", "executions", "outgoing"], span = 1 }: { overview: OverviewSnapshot; show?: TrafficKpiId[]; span?: 1 | 3 }) {
	const { totals, series } = overview;
	const ingress = totals.ingress ?? 0;
	const deliveries = totals.deliveries ?? 0;
	const delivered = totals.delivered ?? 0;
	const failed = totals.failed ?? 0;
	const health = deliveryHealth(totals);

	const sparkline = (dataKey: string, title: string, color: string = outcomeColors.ingress) => <KPI.Chart data={series} dataKey={dataKey} color={color} height={40} label={`${title}, last 24 hours by hour`} />;

	const ingressNotes = [totals.responded ? `${formatNumber(totals.responded)} response only` : "", totals.errored ? `${formatNumber(totals.errored)} errored` : ""].filter(Boolean).join(" · ");

	const cards: Record<TrafficKpiId, ReactNode> = {
		incoming: <KPI title='Incoming requests' value={ingress} chart={sparkline("ingress", "Incoming requests")} description={ingressNotes || "No ingress errors"} />,
		accepted: <KPI title='Accepted' value={totals.accepted ?? 0} badge={<ShareChip value={totals.accepted ?? 0} total={ingress} color='success' />} chart={sparkline("accepted", "Accepted", outcomeColors.accepted)} description='Of incoming requests' />,
		rejected: <KPI title='Rejected' value={totals.rejected ?? 0} badge={<ShareChip value={totals.rejected ?? 0} total={ingress} color={totals.rejected ? "warning" : "default"} />} chart={sparkline("rejected", "Rejected", outcomeColors.rejected)} description='Of incoming requests' />,
		executions: <KPI title='Executions' value={totals.executions ?? 0} chart={sparkline("executions", "Executions")} description='Includes replays' />,
		outgoing: (
			<KPI
				title='Outgoing attempts'
				value={deliveries}
				badge={failed ? <ShareChip value={failed} total={deliveries} color={health?.status ?? "warning"} suffix=' failed' /> : <ShareChip value={delivered} total={deliveries} color='success' suffix=' delivered' />}
				chart={sparkline("deliveries", "Outgoing attempts", health ? outcomeColors.failed : outcomeColors.ingress)}
				segments={
					deliveries
						? [
								{ value: delivered, color: "success", label: "Delivered" },
								{ value: failed, color: "danger", label: "Failed" },
							]
						: undefined
				}
				segmentsLabel={`${formatNumber(delivered)} of ${formatNumber(deliveries)} delivered`}
				description={deliveries ? `${formatNumber(delivered)} delivered · ${formatNumber(failed)} failed` : "Nothing delivered yet"}
			/>
		),
	};

	return (
		<>
			{show.map((id) => (
				<BentoGrid.Item key={id} span={span} mobile={id === "outgoing" && show.length % 2 === 1 ? "full" : "half"}>
					{cards[id]}
				</BentoGrid.Item>
			))}
		</>
	);
}

/** KPI card placeholders with the final geometry. */
export function KpiSkeletons({ count, span = 1 }: { count: number; span?: 1 | 3 }) {
	return (
		<>
			{Array.from({ length: count }, (_, index) => (
				<BentoGrid.Item key={index} span={span} mobile={index === count - 1 && count % 2 === 1 ? "full" : "half"}>
					<Card aria-hidden='true' className='h-44 gap-3 p-4'>
						<Skeleton className='h-4 w-2/3 rounded' />
						<Skeleton className='h-7 w-1/3 rounded' />
						<Skeleton className='mt-auto h-10 w-full rounded' />
					</Card>
				</BentoGrid.Item>
			))}
		</>
	);
}

/** A bento card: title, optional one-line description, a link on the right, content and an optional footer pinned to the bottom. */
type WidgetCardProps = {
	title: string;
	description?: ReactNode;
	link?: { href: string; label: string };
	footer?: ReactNode;
	children: ReactNode;
	labelledBy?: string;
};

export function WidgetCard({ title, description, link, footer, children, labelledBy }: WidgetCardProps) {
	const headingId = labelledBy ?? "widget-" + title.toLowerCase().replace(/[^a-z0-9]+/g, "-");

	return (
		<Card aria-labelledby={headingId} className='min-w-0 gap-4'>
			<Card.Header className='flex flex-row items-start justify-between gap-3'>
				<div className='min-w-0'>
					<Card.Title id={headingId} className='truncate'>
						{title}
					</Card.Title>
					{description && <Card.Description className='truncate'>{description}</Card.Description>}
				</div>
				{link && (
					<Link href={link.href} className='text-accent flex shrink-0 items-center gap-1 text-sm'>
						{link.label}
						<IconChevronRight size={16} aria-hidden='true' />
					</Link>
				)}
			</Card.Header>
			<Card.Content className='min-w-0 flex-1'>{children}</Card.Content>
			{footer && <Card.Footer className='mt-auto'>{footer}</Card.Footer>}
		</Card>
	);
}

type Execution = OverviewSnapshot["recent"][number];

/** Latest events as a resource table with status chips and relative times. */
type RecentExecutionsProps = {
	rows: Execution[];
	/** The Events page with the same events; pass the place's own link. */
	href?: string;
	description?: string;
	limit?: number;
	/** Draws the table's remembered skeleton instead of rows. */
	isLoading?: boolean;
};

export function RecentExecutions({ rows, href = "/events", description = "Latest events across your projects", limit = 6, isLoading = false }: RecentExecutionsProps) {
	return (
		<WidgetCard title='Recent events' description={description} link={{ href, label: "View all in Events" }}>
			<ResourceTable<Execution>
				label='Recent events'
				rows={rows.slice(0, limit)}
				isLoading={isLoading}
				getId={(row) => row.id}
				getHref={(row) => `/projects/${row.project_id}/events?event=${row.event_id}`}
				columns={[
					{
						id: "route",
						label: "Route",
						render: (row) => (
							<>
								<IconTile icon={<IconRoute size={16} />} />
								<span className='flex min-w-0 flex-col'>
									<span className='truncate font-medium'>{row.endpoint_name}</span>
									<span className='text-muted truncate text-xs'>{row.project_name}</span>
								</span>
							</>
						),
					},
					{
						id: "status",
						label: "Status",
						width: 190,
						render: (row) => (
							<span className='flex min-w-0 flex-col items-start gap-0.5'>
								<StatusChip domain='event' status={row.status} dot />
								{row.delivery_attempts > 0 && <span className='text-muted text-xs whitespace-nowrap'>{pluralize(row.delivery_attempts, "attempt")}</span>}
							</span>
						),
					},
					{
						id: "started",
						label: "Received",
						width: 96,
						align: "end",
						render: (row) => <RelativeTime value={row.created_at} className='text-muted text-xs' />,
					},
				]}
				mobile={(row) => ({
					leading: <IconTile icon={<IconRoute size={16} />} />,
					title: row.endpoint_name,
					meta: <StatusChip domain='event' status={row.status} dot />,
					detail: (
						<>
							<span className='truncate'>
								{row.project_name}
								{row.delivery_attempts > 0 ? ` · ${pluralize(row.delivery_attempts, "attempt")}` : ""}
							</span>
							<RelativeTime value={row.created_at} className='shrink-0' />
						</>
					),
				})}
				empty={<EmptyState bare title='No events yet' icon={<IconActivity aria-hidden='true' />} />}
			/>
		</WidgetCard>
	);
}

export function RecentExecutionsSkeleton({ description }: { description?: string }) {
	return <RecentExecutions rows={[]} description={description} isLoading />;
}

/** Square letter avatar for organizations, workspaces and projects. */
export function ScopeAvatar({ name }: { name: string }) {
	return (
		<Avatar size='sm' className='shrink-0 rounded-lg'>
			<Avatar.Fallback className='rounded-lg'>{name.trim().charAt(0).toUpperCase() || "?"}</Avatar.Fallback>
		</Avatar>
	);
}

/** Workspace mark: one icon for the concept everywhere (sidebar, lists, cards). */
export function WorkspaceTile() {
	return (
		<span aria-hidden='true' className='bg-surface-tertiary text-muted flex size-8 shrink-0 items-center justify-center rounded-lg'>
			<IconStack2 size={16} />
		</span>
	);
}

/** Square muted tile holding the icon of an item type (route, workspace, setup link). */
export function IconTile({ icon }: { icon: ReactNode }) {
	return (
		<span aria-hidden='true' className='bg-default text-muted flex size-8 shrink-0 items-center justify-center rounded-lg'>
			{icon}
		</span>
	);
}

export type LinkListItem = {
	id: string;
	href: string;
	leading: ReactNode;
	title: ReactNode;
	detail?: ReactNode;
	/** Right-aligned extra before the chevron, for example a count. */
	trailing?: ReactNode;
};

type LinkListProps = {
	/** Accessible name of the list. */
	label: string;
	items: LinkListItem[];
};

/** Compact list of links for widget cards: leading avatar or tile, two lines of text and a chevron, hairlines between rows. */
export function LinkList({ label, items }: LinkListProps) {
	return (
		<ul aria-label={label} className='divide-separator -mx-2 flex min-w-0 flex-col divide-y'>
			{items.map((item) => (
				<li key={item.id} className='min-w-0'>
					<Link href={item.href} className='hover:bg-default active:bg-default flex min-h-13 min-w-0 items-center gap-3 rounded-xl px-2 py-2.5 transition-colors'>
						{item.leading}
						<span className='flex min-w-0 flex-1 flex-col'>
							<span className='truncate text-sm font-medium'>{item.title}</span>
							{item.detail && <span className='text-muted truncate text-xs'>{item.detail}</span>}
						</span>
						{item.trailing && <span className='text-muted shrink-0 text-xs tabular-nums'>{item.trailing}</span>}
						<IconChevronRight size={16} aria-hidden='true' className='text-muted shrink-0' />
					</Link>
				</li>
			))}
		</ul>
	);
}

/** Compact project list: avatar, name and workspace. */
type ProjectListProps = {
	projects: ProjectSummary[];
	workspaces: WorkspaceSummary[];
	limit?: number;
	label?: string;
	showWorkspace?: boolean;
};

export function ProjectList({ projects, workspaces, limit = 5, label = "Projects", showWorkspace = true }: ProjectListProps) {
	const workspaceName = (project: ProjectSummary) => workspaces.find((item) => item.id === project.workspace_id)?.name ?? "Project access only";

	return (
		<LinkList
			label={label}
			items={projects.slice(0, limit).map((project) => ({
				id: project.id,
				href: "/projects/" + project.id,
				leading: <ScopeAvatar name={project.name} />,
				title: project.name,
				detail: showWorkspace ? workspaceName(project) : <span className='font-mono'>{project.slug}</span>,
			}))}
		/>
	);
}
