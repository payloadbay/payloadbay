"use client";

import { use, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Chip } from "@heroui/react";
import { IconPlugConnected, IconPlus, IconRoute, IconTerminal2, IconWorld } from "@tabler/icons-react";
import { BentoGrid } from "@components/ui/bento-grid";
import { CopyableValue } from "@components/ui/copyable-value";
import { KPI } from "@components/ui/display";
import { deliveryHealth } from "@components/overview-widgets";
import { Page } from "@components/ui/page-header";
import { PageSection } from "@components/ui/page-section";
import { EmptyState, ErrorState, ListSkeleton, NoAccessState, NotFoundState } from "@components/ui/page-state";
import { ProblemAlert } from "@components/ui/problem-alert";
import { RefreshHint } from "@components/ui/refresh-hint";
import { ResourceTable } from "@components/ui/resource-table";
import { StatusChip } from "@components/ui/status-chip";
import { hasProblem, healthyCount, isHealthy, receivingTarget, strategyLabels, targetHealth, type Destination, type Target } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { useApiResource } from "@lib/use-api-resource";
import { formatDuration } from "@lib/duration";
import { notify } from "@lib/feedback";
import { formatPercent, pluralize } from "@lib/format";
import { resolveStatus } from "@lib/status";
import { cn } from "@lib/cn";
import type { ProjectSummary } from "@types";
import { ScopeActionsMenu } from "@components/scope-actions-menu";
import { NewRouteDialog, SetupChecklist } from "./project-overview-parts";

type Route = {
	id: string;
	name: string;
	slug: string;
	active_publication_id: string | null;
	paused: boolean;
	config_version: number;
	forward_group_id?: string | null;
	forward_group_name?: string | null;
};

type TrafficHour = {
	hour: string;
	ingress: number;
	accepted: number;
	rejected: number;
	deliveries: number;
	delivered: number;
	failed: number;
};

type Traffic = { series: TrafficHour[]; totals: Omit<TrafficHour, "hour"> & { events: number; eventsNeedingAttention: number } };

const trafficKeys = ["ingress", "accepted", "rejected", "deliveries", "delivered", "failed"] as const;

const emptyTotals: Traffic["totals"] = {
	ingress: 0,
	accepted: 0,
	rejected: 0,
	deliveries: 0,
	delivered: 0,
	failed: 0,
	events: 0,
	eventsNeedingAttention: 0,
};

/** Adds the per-route 24-hour series into one project series, hour by hour. */
function combine(snapshots: Traffic[]): Traffic {
	const hours = new Map<string, TrafficHour>();

	for (const snapshot of snapshots) {
		for (const row of snapshot.series) {
			const current = hours.get(row.hour) ?? { hour: row.hour, ...emptyTotals };
			for (const key of trafficKeys) current[key] += row[key] ?? 0;
			hours.set(row.hour, current);
		}
	}

	const series = [...hours.values()].sort((a, b) => a.hour.localeCompare(b.hour));
	const totals = { ...emptyTotals };
	for (const row of series) for (const key of trafficKeys) totals[key] += row[key];
	// Event counts are 24-hour totals per route, not hourly series.
	for (const snapshot of snapshots) {
		totals.events += snapshot.totals?.events ?? 0;
		totals.eventsNeedingAttention += snapshot.totals?.eventsNeedingAttention ?? 0;
	}

	return { series, totals };
}

function publicationOf(route: Route) {
	if (route.paused) return "paused";

	return route.active_publication_id ? "published" : "draft";
}

/** How long the alert stays dismissed. */
const dismissMs = 24 * 60 * 60 * 1000;

export default function ProjectPage({ params }: { params: Promise<{ projectId: string }> }) {
	const { projectId } = use(params);

	const router = useRouter();

	const projectResource = useApiResource<ProjectSummary>("/projects/" + projectId);
	const routesResource = useApiResource<Route[]>("/projects/" + projectId + "/endpoints");
	const destinationsResource = useApiResource<Destination[]>("/projects/" + projectId + "/target-groups");

	const project = projectResource.data ?? null;

	const routes = useMemo(() => routesResource.data ?? [], [routesResource.data]);

	const destinations = destinationsResource.data ?? [];
	const failure = projectResource.error ?? routesResource.error;
	const failureStatus = failure instanceof ApiFailure ? failure.status : undefined;
	const loading = projectResource.isLoading || routesResource.isLoading || destinationsResource.isLoading;
	const refreshing = projectResource.isRefreshing || routesResource.isRefreshing || destinationsResource.isRefreshing;
	const canConfigureRoutes = Boolean(project?.permissions.includes("endpoints.configure"));

	const [traffic, setTraffic] = useState<{ project: Traffic; byRoute: Map<string, Traffic> } | null>(null);
	const [trafficFailed, setTrafficFailed] = useState(false);

	const [ingressUrls, setIngressUrls] = useState<Map<string, string>>(new Map());

	const [creatingRoute, setCreatingRoute] = useState(false);
	const [routeDestination, setRouteDestination] = useState<string | undefined>(undefined);
	const [dismissedAt, setDismissedAt] = useState<number | null>(null);

	// Destinations links here with ?new=route&destination=<id> to create a route for that destination.
	useEffect(() => {
		const query = new URLSearchParams(window.location.search);
		if (query.get("new") !== "route") return;
		/* eslint-disable react-hooks/set-state-in-effect -- the query is only known in the browser */
		setRouteDestination(query.get("destination") ?? undefined);
		setCreatingRoute(true);
		/* eslint-enable react-hooks/set-state-in-effect */
		window.history.replaceState(null, "", window.location.pathname);
	}, []);

	const loadTraffic = useCallback(async (nextRoutes: Route[]) => {
		setTrafficFailed(false);
		try {
			const snapshots = await Promise.all(nextRoutes.map((route) => api<Traffic>("/overview?endpointId=" + route.id)));
			setTraffic({ project: combine(snapshots), byRoute: new Map(nextRoutes.map((route, index) => [route.id, snapshots[index]!])) });
		} catch {
			setTrafficFailed(true);
		}
	}, []);

	/** The list doesn't carry the receiving URLs; each route's detail does, for people who may configure it. */
	const loadIngressUrls = useCallback(async (nextRoutes: Route[]) => {
		const details = await Promise.all(nextRoutes.map((route) => api<{ id: string; ingressUrl?: string }>("/endpoints/" + route.id).catch(() => null)));
		const urls = new Map<string, string>();

		for (const detail of details) if (detail?.ingressUrl) urls.set(detail.id, detail.ingressUrl);

		setIngressUrls(urls);
	}, []);

	useEffect(() => {
		if (!routesResource.data) return;

		// eslint-disable-next-line react-hooks/set-state-in-effect -- the 24-hour numbers load per route once the route list is known
		void loadTraffic(routesResource.data);
	}, [routesResource.data, loadTraffic]);

	useEffect(() => {
		if (!routesResource.data || !canConfigureRoutes) return;

		// eslint-disable-next-line react-hooks/set-state-in-effect -- receiving URLs load per route once the route list is known
		void loadIngressUrls(routesResource.data);
	}, [routesResource.data, canConfigureRoutes, loadIngressUrls]);

	function retry() {
		void projectResource.refresh();
		void routesResource.refresh();
		void destinationsResource.refresh();
	}

	useEffect(() => {
		const stored = Number(window.localStorage.getItem("payloadbay:project-alert-dismissed:" + projectId));
		// eslint-disable-next-line react-hooks/set-state-in-effect -- a dismissal is stored in the browser for 24 hours
		if (stored && Date.now() - stored < dismissMs) setDismissedAt(stored);
	}, [projectId]);

	if (loading)
		return (
			<Page title='Project'>
				<ListSkeleton label='Loading project…' rows={4} />
			</Page>
		);
	if (failureStatus === 403)
		return (
			<Page title='Project'>
				<NoAccessState
					title="You can't view this project"
					description='Ask an owner or admin of the project or its workspace to add you.'
					action={
						<Link href='/' className='button button--secondary'>
							Back to overview
						</Link>
					}
				/>
			</Page>
		);
	if (failureStatus === 404) return <NotFoundState title='Project not found' backHref='/' backLabel='Back to overview' />;
	if (!project) return <ErrorState size='page' title='Project unavailable' description={failure?.message} onRetry={retry} />;

	const canEditRoutes = project.permissions.includes("endpoints.configure");
	const canEditDestinations = project.permissions.includes("destinations.configure");
	const targetCount = destinations.reduce((sum, destination) => sum + destination.targets.length, 0);
	const hasDestination = destinations.length > 0;
	const setup = routes.length === 0 || !hasDestination;
	const totals = traffic?.project.totals ?? emptyTotals;
	const destinationsHref = "/projects/" + projectId + "/targets";

	function dismissAlert() {
		const now = Date.now();
		window.localStorage.setItem("payloadbay:project-alert-dismissed:" + projectId, String(now));
		setDismissedAt(now);
	}

	const firstRoute = routes[0];
	const firstIngressUrl = firstRoute ? ingressUrls.get(firstRoute.id) : undefined;

	async function copyCurl(url: string) {
		try {
			await navigator.clipboard.writeText(`curl -X POST '${url}' -H 'content-type: application/json' -d '{"test":true}'`);
			notify.done("cURL command copied");
		} catch {
			notify.failed("Couldn't copy the command", { description: "Open the route and copy its receiving URL instead." });
		}
	}

	const description = setup ? undefined : [pluralize(routes.length, "route"), pluralize(destinations.length, "destination"), pluralize(targetCount, "target")].join(" · ");

	return (
		<Page
			eyebrow='Project'
			title={project.name}
			description={description}
			actions={
				<>
					<RefreshHint isRefreshing={refreshing} />
					{canEditRoutes && !setup && hasDestination && (
						<Button variant='secondary' onPress={() => setCreatingRoute(true)}>
							<IconPlus size={18} aria-hidden='true' />
							New route
						</Button>
					)}
					<ScopeActionsMenu type='project' id={projectId} name={project.name} permissions={project.permissions} parentHref={`/workspaces/${project.workspace_id}`} contents={routes.length ? `its ${pluralize(routes.length, "route")}` : undefined} onRenamed={() => void projectResource.refresh()} />
				</>
			}
		>
			{!setup && !dismissedAt && <ProjectAlert projectId={projectId} totals={traffic ? totals : null} routes={routes} destinations={destinations} onDismiss={dismissAlert} />}

			{setup && !canEditDestinations && !canEditRoutes ? (
				<EmptyState title='Nothing set up yet' description={`An admin of ${project.name} adds the first destination and route. Events show here once they arrive.`} />
			) : setup ? (
				<BentoGrid>
					<BentoGrid.Item span={12}>
						<SetupChecklist
							steps={[
								{
									title: "Add a destination",
									done: hasDestination,
									lockedReason: canEditDestinations ? undefined : "Ask a project admin to add a destination.",
									actions: [
										{ label: "Add HTTP endpoint", href: destinationsHref + "?new=destination&kind=http", icon: <IconWorld size={16} aria-hidden='true' /> },
										{ label: "Connect a Crane", href: destinationsHref + "/cranes/new", icon: <IconPlugConnected size={16} aria-hidden='true' /> },
									],
								},
								{
									title: "Create a route",
									done: routes.length > 0,
									lockedReason: !hasDestination ? "Add a destination first, so the route has somewhere to send events." : canEditRoutes ? undefined : "Ask a project admin to create a route.",
									actions: [{ label: "New route", onPress: () => setCreatingRoute(true) }],
								},
								{
									title: "Send a test event",
									done: totals.ingress > 0,
									lockedReason: routes.length === 0 ? "Create a route first." : undefined,
									actions: firstIngressUrl ? [{ label: "Copy curl", icon: <IconTerminal2 size={16} aria-hidden='true' />, onPress: () => void copyCurl(firstIngressUrl) }] : firstRoute ? [{ label: "Open " + firstRoute.name, href: "/projects/" + projectId + "/routes/" + firstRoute.id }] : [{ label: "Copy curl" }],
								},
							]}
						/>
					</BentoGrid.Item>
				</BentoGrid>
			) : (
				<ProjectKpis traffic={traffic?.project ?? null} failed={trafficFailed} routeCount={routes.length} onRetry={() => void loadTraffic(routes)} />
			)}

			{routes.length > 0 && (
				<PageSection title='Routes'>
					<ResourceTable
						label='Routes'
						rows={routes}
						getId={(route) => route.id}
						getHref={(route) => "/projects/" + projectId + "/routes/" + route.id}
						columns={[
							{
								id: "route",
								label: "Route",
								render: (route) => <RouteIdentity route={route} ingressUrl={ingressUrls.get(route.id)} />,
							},
							{
								id: "destination",
								label: "Delivers to",
								width: 320,
								render: (route) => <ForwardsTo route={route} destinations={destinations} />,
							},
							{
								id: "traffic",
								label: "Last 24 hours",
								width: 160,
								optional: true,
								render: (route) => <RouteTraffic traffic={traffic?.byRoute.get(route.id)} />,
							},
						]}
						mobile={(route) => ({
							title: route.name,
							meta: <StatusChip domain='publication' status={publicationOf(route)} />,
							detail: <ForwardsTo route={route} destinations={destinations} compact />,
						})}
						empty={<EmptyState title='No routes yet' icon={<IconRoute />} />}
					/>
				</PageSection>
			)}

			{creatingRoute && (
				<NewRouteDialog
					projectId={projectId}
					destinations={destinations}
					initialDestinationId={routeDestination}
					initialName={destinations.find((destination) => destination.id === routeDestination)?.name}
					onClose={() => setCreatingRoute(false)}
					onCreated={(routeId) => {
						setCreatingRoute(false);
						router.push("/projects/" + projectId + "/routes/" + routeId);
					}}
				/>
			)}
		</Page>
	);
}

type ProjectKpisProps = {
	traffic: Traffic | null;
	failed: boolean;
	routeCount: number;
	onRetry: () => void;
};

/** The last 24 hours in separate units: requests, events, attempts and failed attempts. */
function ProjectKpis({ traffic, failed, routeCount, onRetry }: ProjectKpisProps) {
	if (failed) return <ErrorState title="Couldn't load the last 24 hours" onRetry={onRetry} />;

	const totals = traffic?.totals ?? emptyTotals;
	const series = traffic?.series ?? [];

	const value = (count: number) => (traffic ? count : "—");

	const failRatio = totals.deliveries > 0 ? totals.failed / totals.deliveries : 0;

	return (
		<BentoGrid>
			<BentoGrid.Item span={3} mobile='half'>
				<KPI title='Incoming requests' value={value(totals.ingress)} chart={<KPI.Chart data={series} dataKey='ingress' height={40} label='Incoming requests per hour' />} description={`At ${pluralize(routeCount, "route")}`} />
			</BentoGrid.Item>
			<BentoGrid.Item span={3} mobile='half'>
				<KPI title='Accepted' value={value(totals.accepted)} chart={<KPI.Chart data={series} dataKey='accepted' height={40} label='Accepted per hour' />} description={totals.rejected ? `${pluralize(totals.rejected, "request")} rejected` : "No requests rejected"} />
			</BentoGrid.Item>
			<BentoGrid.Item span={3} mobile='half'>
				<KPI
					title='Outgoing attempts'
					value={value(totals.deliveries)}
					badge={
						totals.failed > 0 ? (
							<Chip size='sm' variant='soft' color='danger'>
								{formatPercent(failRatio)} failed
							</Chip>
						) : undefined
					}
					chart={<KPI.Chart data={series} dataKey='deliveries' height={40} label='Outgoing attempts per hour' />}
					segments={
						totals.deliveries
							? [
									{ value: totals.delivered, color: "success", label: "Delivered" },
									{ value: totals.failed, color: "danger", label: "Failed" },
								]
							: undefined
					}
					segmentsLabel={`${totals.delivered} of ${totals.deliveries} attempts delivered`}
					description={`${totals.delivered} delivered · ${totals.failed} failed`}
				/>
			</BentoGrid.Item>
			<BentoGrid.Item span={3} mobile='half'>
				<KPI title='Failed attempts' value={value(totals.failed)} chart={<KPI.Chart data={series} dataKey='failed' height={40} color='var(--danger)' label='Failed attempts per hour' />} description={totals.failed ? `${formatPercent(failRatio)} of attempts · retried automatically` : "No failed attempts"} />
			</BentoGrid.Item>
		</BentoGrid>
	);
}

type ProjectAlertProps = {
	projectId: string;
	totals: Traffic["totals"] | null;
	routes: Route[];
	destinations: Destination[];
	onDismiss: () => void;
};

/** One alert from current state: a destination with no target first, then a target that dropped out (with the 24-hour cost), then failing deliveries. Clears itself when health recovers. */
function ProjectAlert({ projectId, totals, routes, destinations, onDismiss }: ProjectAlertProps) {
	const used = destinations.filter((destination) => routes.some((route) => route.forward_group_id === destination.id));
	const broken = used.flatMap((destination) => destination.targets.filter(hasProblem).map((target) => ({ destination, target })));
	const first = broken[0];
	const failedEvents = totals?.eventsNeedingAttention ?? 0;
	const health = totals ? deliveryHealth(totals) : null;
	const failing = health !== null;

	const eventsHref = "/projects/" + projectId + "/events?tab=attention&range=24h";
	const destinationsHref = "/projects/" + projectId + "/targets";
	const cost = failing ? `${failedEvents} of ${pluralize(totals?.events ?? 0, "event")} failed in the last 24 hours.` : "";

	// A used destination without an enabled target can't deliver at all; its events wait, they haven't failed.
	const empty = used.find((destination) => !destination.targets.some((target) => target.enabled));
	if (empty) {
		const route = routes.find((item) => item.forward_group_id === empty.id);

		return <ProblemAlert status='warning' title={`${route?.name ?? "A route"} can't deliver: ${empty.name} has no ${empty.targets.length ? "active " : ""}targets`} cause={`New events wait up to ${formatDuration(empty.maxWaitSeconds)} for a target.`} action={{ label: empty.targets.length ? "Open destinations" : "Add target", href: destinationsHref }} onDismiss={onDismiss} />;
	}

	if (first) {
		const { destination, target } = first;
		const receiving = receivingTarget(destination);
		const index = destination.targets.indexOf(target) + 1;
		const consequence = destination.mode === "broadcast" ? `Its copies of events to ${destination.name} are retried for up to ${formatDuration(destination.maxWaitSeconds)}.` : receiving ? `Events to ${destination.name} skip it and go to ${receiving.name}.` : `No target in ${destination.name} is healthy, so new events wait up to ${formatDuration(destination.maxWaitSeconds)}.`;

		return (
			<ProblemAlert
				status={receiving || destination.mode === "broadcast" ? (failing ? "danger" : "warning") : "danger"}
				title={`Priority ${index} target is ${stateLabel(target)}`}
				cause={[`${target.name} is ${stateLabel(target)}.`, consequence, cost].filter(Boolean).join(" ")}
				action={target.kind === "crane" ? { label: "Reconnect Crane", href: destinationsHref + "?crane=" + target.id } : { label: "Open destinations", href: destinationsHref }}
				secondary={failing ? { label: "View failed events", href: eventsHref } : undefined}
				onDismiss={onDismiss}
			/>
		);
	}

	if (!failing) return null;

	return <ProblemAlert status={health.status} title={health.title} cause={cost} action={{ label: "View failed events", href: eventsHref }} secondary={{ label: "Open destinations", href: destinationsHref }} onDismiss={onDismiss} />;
}

function stateLabel(target: Target) {
	const health = targetHealth(target);

	return resolveStatus(health.domain, health.status).label.toLowerCase();
}

/** Where a route's events go: the destination, a health strip of its targets and its strategy. */
function ForwardsTo({ route, destinations, compact = false }: { route: Route; destinations: Destination[]; compact?: boolean }) {
	const destination = destinations.find((item) => item.id === route.forward_group_id);

	if (!route.forward_group_id) return <span className='text-warning truncate text-sm'>No destination</span>;
	if (!destination) return <span className='truncate text-sm'>{route.forward_group_name}</span>;

	const healthy = healthyCount(destination);
	const total = destination.targets.filter((target) => target.enabled).length;

	return (
		<span className='flex min-w-0 items-center gap-2 text-sm'>
			{compact && <span aria-hidden='true'>→</span>}
			<span className={cn("min-w-0 truncate", !compact && "font-medium")}>{destination.name}</span>
			<span aria-hidden='true' className='flex shrink-0 items-center gap-0.5'>
				{destination.targets.map((target) => (
					<span key={target.id} className={cn("size-2 rounded-full", isHealthy(target) ? "bg-success" : hasProblem(target) ? "bg-danger" : "bg-default")} />
				))}
			</span>
			<span className='text-muted shrink-0 text-xs'>
				{total ? `${healthy} of ${total} healthy` : destination.targets.length ? "All targets off" : "No targets"}
				{!compact && ` · ${strategyLabels[destination.mode].chip}`}
			</span>
		</span>
	);
}

type RouteIdentityProps = {
	route: Route;
	ingressUrl: string | undefined;
};

/** The route's name and state, with its receiving URL to copy when the viewer may see it. */
function RouteIdentity({ route, ingressUrl }: RouteIdentityProps) {
	return (
		<span className='flex min-w-0 flex-1 flex-col gap-0.5'>
			<span className='flex min-w-0 items-center gap-2'>
				<span className='min-w-0 truncate font-medium'>{route.name}</span>
				<StatusChip domain='publication' status={publicationOf(route)} />
			</span>
			{ingressUrl && <CopyableValue value={ingressUrl} label='Receiving URL' tail={10} className='text-muted text-xs' />}
		</span>
	);
}

function RouteTraffic({ traffic }: { traffic: Traffic | undefined }) {
	if (!traffic) return <span className='text-muted text-sm'>—</span>;

	return (
		<span className='flex min-w-0 flex-col text-sm leading-tight'>
			<span className='truncate'>{pluralize(traffic.totals.ingress, "request")}</span>
			{traffic.totals.failed > 0 ? <span className='text-danger truncate text-xs'>{pluralize(traffic.totals.failed, "failed attempt")}</span> : <span className='text-muted truncate text-xs'>No failed attempts</span>}
		</span>
	);
}
