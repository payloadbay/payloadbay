"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Card, Chip, Spinner } from "@heroui/react";
import { IconChevronRight, IconPencil, IconPlayerPause, IconPlayerPlay, IconPlus, IconRocket, IconRoute, IconSend, IconTerminal2, IconTrash } from "@tabler/icons-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { TrafficSnapshot } from "@types";
import { useLiveSubscription } from "@components/live-subscription";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { CopyableValue } from "@components/ui/copyable-value";
import { CodeBlock } from "@components/ui/content";
import { destinationHref, type Destination } from "@components/destinations-shared";
import { KPI } from "@components/ui/display";
import { ErrorState } from "@components/ui/page-state";
import { Page } from "@components/ui/page-header";
import { ProblemAlert } from "@components/ui/problem-alert";
import { RelativeTime } from "@components/ui/relative-time";
import { ResourceTable } from "@components/ui/resource-table";
import { Segment } from "@components/ui/segment";
import { RowMenu } from "@components/ui/row-menu";
import { TestReceiverChip } from "@components/test-receiver";
import { StatusChip } from "@components/ui/status-chip";
import { HistogramLegend, outcomeColors, TimeHistogram, type HistogramSeries } from "@components/ui/time-histogram";
import { api } from "@lib/api-client";
import { sendTestRequest, testCurl } from "@lib/curl";
import { notify } from "@lib/feedback";
import { formatPercent, formatNumber, pluralize } from "@lib/format";
import { resolveStatus } from "@lib/status";
import { cn } from "@lib/cn";
import type { RouteWorkspace } from "./route-types";
import { flowOutline } from "@components/flow/flow-model";
import { deliveryLimit, RenameRouteDialog, RouteDeliveryOptionsDialog, ttlSummary } from "./route-delivery-options";
import { RoutingDialog, RoutingOverview } from "@dashboard/projects/[projectId]/targets/destination-dialogs";

type TrafficRow = TrafficSnapshot["series"][number] & {
	responded?: number;
	errored?: number;
	delivered?: number;
	failed?: number;
};

type RouteTraffic = Omit<TrafficSnapshot, "series"> & { series: TrafficRow[] };

type RecentExecution = TrafficSnapshot["recent"][number];

type GroupTarget = Destination["targets"][number];

type TargetGroup = Destination;

const incomingSeries: HistogramSeries[] = [
	{ key: "accepted", label: "Accepted", color: outcomeColors.accepted },
	{ key: "responded", label: "Response only", color: outcomeColors.responseOnly },
	{ key: "rejected", label: "Rejected", color: outcomeColors.rejected },
	{ key: "errored", label: "Ingress failed", color: outcomeColors.failed },
];

const outgoingSeries: HistogramSeries[] = [
	{ key: "delivered", label: "Delivered", color: outcomeColors.delivered },
	{ key: "failed", label: "Failed", color: outcomeColors.failed },
];

const refreshKinds = ["event.recorded", "event.accepted", "events.pruned", "execution.changed", "attempt.completed", "resync-required"] as const;

function targetState(target: GroupTarget) {
	if (!target.enabled) return { domain: "target" as const, status: "disabled" };
	if (target.crane) return { domain: "crane" as const, status: target.crane.state };

	return { domain: "target" as const, status: target.health.lastCheckedAt ? (target.health.healthy ? "healthy" : "unhealthy") : "unknown" };
}

function isTroubled(target: GroupTarget) {
	const state = targetState(target);

	return state.status === "disconnected" || state.status === "delivery_failed" || state.status === "unhealthy";
}

type RouteOverviewProps = {
	workspace: RouteWorkspace;
	onToggleDelivery: () => void;
};

export function RouteOverview({ workspace, onToggleDelivery }: RouteOverviewProps) {
	const { route, projectId, endpointId, projectName, history, changes, can } = workspace;

	const router = useRouter();
	const { subscribe } = useLiveSubscription();

	const [traffic, setTraffic] = useState<{ id: string; data: RouteTraffic } | null>(null);
	const [trafficFailed, setTrafficFailed] = useState(false);
	const [trafficRetry, setTrafficRetry] = useState(0);
	const [group, setGroup] = useState<TargetGroup | null>(null);
	const [groupVersion, setGroupVersion] = useState(0);
	const [deleting, setDeleting] = useState(false);
	const [renaming, setRenaming] = useState(false);

	const changeRequested = useSearchParams().get("change") === "destination";

	const [editing, setEditing] = useState<"destination" | "ttl" | null>(changeRequested && can("endpoints.configure") ? "destination" : null);
	const [sendingTest, setSendingTest] = useState(false);

	const activity = traffic?.id === endpointId ? traffic.data : null;

	useEffect(() => {
		let active = true;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const load = () => {
			api<RouteTraffic>("/overview?endpointId=" + endpointId).then(
				(next) => {
					if (!active) return;
					setTraffic({ id: endpointId, data: next });
					setTrafficFailed(false);
				},
				() => {
					if (active) setTrafficFailed(true);
				},
			);
		};

		const refresh = () => {
			if (!timer)
				timer = setTimeout(() => {
					timer = undefined;
					load();
				}, 150);
		};

		load();
		const stops = refreshKinds.map((kind) => subscribe(kind, refresh));

		return () => {
			active = false;
			if (timer) clearTimeout(timer);
			for (const stop of stops) stop();
		};
	}, [endpointId, subscribe, trafficRetry]);

	useEffect(() => {
		if (!route.forwardGroupId) return;
		let active = true;

		api<TargetGroup[]>("/projects/" + projectId + "/target-groups").then(
			(groups) => {
				if (active) setGroup(groups.find((item) => item.id === route.forwardGroupId) ?? null);
			},
			() => {
				// Without target access the card still names the group and links to it.
			},
		);

		return () => {
			active = false;
		};
	}, [projectId, route.forwardGroupId, groupVersion]);

	const currentPublication = history.find((publication) => publication.id === route.activePublicationId) ?? null;
	const totals = activity?.totals ?? {};
	const ingress = totals.ingress ?? 0;
	const deliveries = totals.deliveries ?? 0;
	const failed = totals.failed ?? 0;
	const delivered = totals.delivered ?? 0;
	// Based on events whose latest run is still failing or retrying, so the alert clears once they're delivered.
	// Failed attempts alone don't count: a failover that worked has failed attempts but delivered events.
	const failedEvents = totals.eventsFailed ?? 0;
	const retryingEvents = totals.eventsRetrying ?? 0;
	const heldEvents = totals.eventsHeld ?? 0;
	const troubled = group?.targets.filter((target) => target.enabled).find(isTroubled);
	const receiving = group?.mode === "single" ? group.targets.find((target) => target.enabled && !isTroubled(target) && targetState(target).status !== "unknown" && targetState(target).status !== "never_connected") : undefined;
	const failedOver = failed > 0 && failedEvents === 0 && retryingEvents === 0;
	const waiting = Boolean(activity && route.ingressUrl && ingress === 0 && (totals.executions ?? 0) === 0);

	// The first delivery while the page is open is a moment worth saying, with the way to see it.
	const deliveredBefore = useRef<number | null>(null);

	useEffect(() => {
		if (!activity) return;
		if (deliveredBefore.current === 0 && delivered > 0) notify.done("First event delivered", { description: `${route.forwardGroupName ?? "Your app"} accepted it.`, action: { label: "View event", onPress: () => router.push("?section=events") } });
		deliveredBefore.current = delivered;
	}, [activity, delivered, route.forwardGroupName, router]);

	const publishable = can("code.publish") && (changes?.count ?? 0) > 0;

	async function copyCurl() {
		if (!route.ingressUrl) return;
		try {
			await navigator.clipboard.writeText(testCurl(route.ingressUrl));
			notify.done("curl command copied", { description: "Run it in a terminal to send a test event." });
		} catch {
			notify.failed("Couldn't copy the command", { description: "Copy the receiving URL instead." });
		}
	}

	async function sendTest() {
		if (!route.ingressUrl) return;
		setSendingTest(true);
		try {
			const result = await sendTestRequest(route.ingressUrl);
			if (!result.ok) notify.failed(`The receiving URL answered HTTP ${result.status}`, { description: route.activePublicationId ? "Open Events to see why." : "Publish the route first.", retry: () => void sendTest() });
		} catch (cause) {
			notify.failed("Couldn't send the test event", { description: cause instanceof Error ? cause.message : undefined, retry: () => void sendTest() });
		} finally {
			setSendingTest(false);
		}
	}

	async function deleteRoute() {
		try {
			await api("/endpoints/" + endpointId, { method: "DELETE", version: route.version });
			notify.done(`${route.name} deleted`);
			router.push("/projects/" + projectId);
		} catch (cause) {
			notify.failed(`Couldn't delete ${route.name}`, { description: cause instanceof Error ? cause.message : undefined });
			throw cause;
		}
	}

	const publicationChip = route.activePublicationId ? <StatusChip domain='publication' status='current' dot suffix={currentPublication ? ` · v${currentPublication.version_number}` : undefined} /> : <StatusChip domain='publication' status='draft' dot />;

	/** Placeholder while the first numbers load, so a zero is never shown before it's true. */
	const shown = (value: number) => (activity ? value : "—");

	const sparkline = (key: keyof TrafficRow) => activity?.series.map((row) => ({ value: Number(row[key] ?? 0) })) ?? [];

	const ratioChip = (part: number, color: "success" | "warning" | "danger" | "default") => (
		<Chip size='sm' variant='soft' color={ingress ? color : "default"}>
			{ingress ? formatPercent(part / ingress) : "—"}
		</Chip>
	);

	return (
		<Page
			title={route.name}
			description={
				<>
					Route{projectName ? ` in ${projectName}` : ""}
					{route.forwardGroupId && (
						<>
							{" · delivers to "}
							<Link href={destinationHref(projectId, route.forwardGroupId)} className='text-foreground underline-offset-2 hover:underline'>
								{route.forwardGroupName ?? "its destination"}
							</Link>
						</>
					)}
				</>
			}
			meta={
				<>
					{publicationChip}
					<span role='group' aria-label='Delivery state' className='flex min-w-0 items-center gap-2'>
						{!route.forwardGroupId ? (
							<Chip size='sm' variant='soft' color='danger'>
								<span aria-hidden='true' className='size-1.5 rounded-full bg-current' />
								<Chip.Label>Not delivering</Chip.Label>
							</Chip>
						) : route.paused ? (
							<>
								<StatusChip domain='publication' status='paused' dot />
								<span className='text-muted text-sm'>Delivery paused · requests are still received</span>
							</>
						) : !route.activePublicationId ? (
							<span className='text-muted text-sm'>Not receiving events until published</span>
						) : null}
					</span>
					{route.activePublicationId && changes && changes.count > 0 && (
						<Chip size='sm' variant='soft' color='warning'>
							<span aria-hidden='true' className='size-1.5 rounded-full bg-current' />
							<Chip.Label>Draft: {pluralize(changes.count, "unpublished change")}</Chip.Label>
						</Chip>
					)}
				</>
			}
			actions={
				<>
					{can("endpoints.pause") && (
						<Button variant='secondary' isDisabled={workspace.busy} onPress={onToggleDelivery}>
							{route.paused ? <IconPlayerPlay size={18} aria-hidden='true' /> : <IconPlayerPause size={18} aria-hidden='true' />}
							{route.paused ? "Resume delivery" : "Pause delivery"}
						</Button>
					)}
					{publishable && (
						<Link href='?section=flow' className='button button--primary'>
							<IconRocket size={18} aria-hidden='true' />
							Review and publish
						</Link>
					)}
					{can("endpoints.configure") && (
						<RowMenu
							size='md'
							label={`More actions for ${route.name}`}
							items={[
								{
									id: "rename",
									label: "Rename…",
									icon: <IconPencil />,
									onAction: () => setRenaming(true),
								},
								{
									id: "delivery",
									label: "Delivery settings…",
									description: "Destination and time to live",
									icon: <IconRoute />,
									onAction: () => setEditing("destination"),
								},
								...(can("endpoints.pause")
									? [
											{
												id: "pause",
												label: route.paused ? "Resume delivery" : "Pause delivery",
												icon: route.paused ? <IconPlayerPlay /> : <IconPlayerPause />,
												onAction: onToggleDelivery,
											},
										]
									: []),
								{
									id: "delete",
									label: "Delete route…",
									icon: <IconTrash />,
									danger: true,
									onAction: () => setDeleting(true),
									isDisabled: route.deletable === false,
									description: route.deletable === false ? "It has events or history. Pause it instead." : undefined,
								},
							]}
						/>
					)}
				</>
			}
		>
			{!route.forwardGroupId && <ProblemAlert title={`${route.name} has no destination`} cause='Every event it receives fails.' action={can("endpoints.configure") ? { label: "Choose destination", onPress: () => setEditing("destination") } : undefined} />}

			{route.ingressUrl && (
				<Card className='min-w-0'>
					<Card.Content className='flex min-w-0 flex-col gap-2'>
						<p className='text-sm font-medium'>
							Receiving URL <span className='text-muted font-normal'>· accepts POST</span>
						</p>
						<div className='flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center'>
							<div role='group' aria-label='Receiving URL' className='bg-field-background border-field-border flex h-10 min-w-0 flex-1 items-center rounded-xl border pr-1 pl-3'>
								<CopyableValue value={route.ingressUrl} label='Receiving URL' tail={16} className='w-full justify-between' />
							</div>
							<Button size='sm' variant='secondary' className='shrink-0 self-start sm:self-auto' onPress={() => void copyCurl()}>
								<IconTerminal2 size={16} aria-hidden='true' />
								Copy as curl
							</Button>
						</div>
					</Card.Content>
				</Card>
			)}

			{route.paused && <ProblemAlert status='warning' title='Delivery is paused' cause={heldEvents ? `${pluralize(heldEvents, "event")} held from the last 24 hours. They're sent when delivery resumes.` : "Requests are still received and held. They're sent when delivery resumes."} action={can("endpoints.pause") ? { label: "Resume delivery", onPress: onToggleDelivery } : undefined} />}

			{!route.paused && (failedEvents > 0 || retryingEvents > 0) && (
				<ProblemAlert
					status={failedEvents ? "danger" : "warning"}
					title={failedEvents ? "Deliveries from this route failed" : "Deliveries from this route are retrying"}
					cause={`${[failedEvents ? `${pluralize(failedEvents, "event")} failed` : "", retryingEvents ? `${pluralize(retryingEvents, "event")} retrying` : ""].filter(Boolean).join(", ")} in the last 24 hours.${troubled ? ` ${troubled.name} is ${resolveStatus(targetState(troubled).domain, targetState(troubled).status).label.toLowerCase()}.` : ""}${retryingEvents ? " Retrying events deliver on their own once the target works." : ""}`}
					action={{ label: "Review events", href: "?section=events&tab=attention" }}
					secondary={route.forwardGroupId ? { label: "Open destination", href: troubled ? "/projects/" + projectId + "/targets?target=" + troubled.id : destinationHref(projectId, route.forwardGroupId) } : undefined}
				/>
			)}

			{!route.paused && failedOver && troubled && receiving && (
				<ProblemAlert status='warning' title={`${troubled.name} is ${resolveStatus(targetState(troubled).domain, targetState(troubled).status).label.toLowerCase()}, ${receiving.name} is receiving events`} cause={`Every event was delivered. ${pluralize(failed, "attempt")} to ${troubled.name} failed over in the last 24 hours.`} action={route.forwardGroupId ? { label: "Open destination", href: destinationHref(projectId, route.forwardGroupId) } : undefined} />
			)}

			{trafficFailed && !activity ? (
				<Card>
					<ErrorState title="Couldn't load this route's traffic" onRetry={() => setTrafficRetry((value) => value + 1)} />
				</Card>
			) : (
				<>
					{waiting ? (
						<div className='grid min-w-0 items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_336px]'>
							<FirstRequestCard url={route.ingressUrl!} published={Boolean(route.activePublicationId)} sending={sendingTest} onSend={() => void sendTest()} />
							<DeliveryCard workspace={workspace} group={group} onEdit={setEditing} onGroupChanged={() => setGroupVersion((value) => value + 1)} />
						</div>
					) : (
						<>
							<div className='grid grid-cols-2 items-stretch gap-3 sm:gap-4 lg:grid-cols-5'>
								<KPI title='Incoming requests' value={shown(ingress)} description={totals.errored ? `${pluralize(totals.errored, "ingress error")}` : "No ingress errors"} chart={<KPI.Chart data={sparkline("ingress")} height={40} label='Incoming requests per hour' />} />
								<KPI title='Accepted' value={shown(totals.accepted ?? 0)} badge={ratioChip(totals.accepted ?? 0, "success")} description='Of incoming requests' chart={<KPI.Chart data={sparkline("accepted")} height={40} label='Accepted requests per hour' />} />
								<KPI title='Rejected' value={shown(totals.rejected ?? 0)} badge={ratioChip(totals.rejected ?? 0, (totals.rejected ?? 0) > 0 ? "warning" : "default")} description='Of incoming requests' chart={<KPI.Chart data={sparkline("rejected")} height={40} color='var(--warning)' label='Rejected requests per hour' />} />
								<KPI title='Executions' value={shown(totals.executions ?? 0)} description='Includes replays' chart={<KPI.Chart data={sparkline("executions")} height={40} label='Executions per hour' />} />
								<div className='col-span-2 flex min-w-0 flex-col *:flex-1 lg:col-span-1'>
									<KPI
										title='Outgoing attempts'
										value={shown(deliveries)}
										badge={
											deliveries > 0 ? (
												<Chip size='sm' variant='soft' color={failedEvents > 0 ? "danger" : failed > 0 ? "warning" : "success"}>
													{failedEvents > 0 ? `${formatPercent(failed / deliveries)} failed` : failed > 0 ? "Failed over" : "All delivered"}
												</Chip>
											) : undefined
										}
										segments={[
											{ value: delivered, color: "success", label: "Delivered" },
											{ value: failed, color: "danger", label: "Failed" },
										]}
										segmentsLabel={`${formatNumber(delivered)} of ${formatNumber(deliveries)} delivered`}
										description={`${formatNumber(delivered)} delivered · ${formatNumber(failed)} failed`}
										chart={<KPI.Chart data={sparkline("deliveries")} height={40} label='Outgoing attempts per hour' />}
									/>
								</div>
							</div>

							<div className='grid min-w-0 items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_336px]'>
								<TrafficCard activity={activity} />
								<DeliveryCard workspace={workspace} group={group} onEdit={setEditing} onGroupChanged={() => setGroupVersion((value) => value + 1)} />
							</div>

							<div className='grid min-w-0 items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_336px]'>
								<Card className='min-w-0'>
									<Card.Header className='flex flex-row items-start justify-between gap-3'>
										<div className='min-w-0'>
											<Card.Title>Recent events</Card.Title>
											<Card.Description>The latest events this route received</Card.Description>
										</div>
										<Link href='?section=events' className='button button--sm button--ghost shrink-0'>
											View all in Events
										</Link>
									</Card.Header>
									<Card.Content>
										<ResourceTable<RecentExecution>
											label='Route recent events'
											rows={activity?.recent ?? []}
											isLoading={!activity}
											getId={(row) => row.id}
											getHref={(row) => `?section=events&event=${row.event_id}`}
											columns={[
												{
													id: "status",
													label: "Status",
													render: (row) => (
														<>
															<StatusChip domain='event' status={row.status} />
															{row.delivery_attempts > 0 && <span className='text-muted truncate text-xs'>{pluralize(row.delivery_attempts, "attempt")}</span>}
														</>
													),
												},
												{
													id: "received",
													label: "Received",
													width: 140,
													render: (row) => <RelativeTime value={row.created_at} />,
												},
											]}
											mobile={(row) => ({
												title: <StatusChip domain='event' status={row.status} />,
												meta: <RelativeTime value={row.created_at} />,
												detail: row.delivery_attempts > 0 ? pluralize(row.delivery_attempts, "attempt") : "Nothing sent yet",
											})}
											empty={<p className='text-muted py-6 text-center text-sm'>No events yet. They appear when this route receives a request.</p>}
										/>
									</Card.Content>
								</Card>
								<ConfigurationCard workspace={workspace} />
							</div>
						</>
					)}
				</>
			)}

			<ConfirmDialog isOpen={deleting} onClose={() => setDeleting(false)} title={`Delete ${route.name}?`} confirmLabel='Delete route' onConfirm={deleteRoute}>
				{route.name}&apos;s receiving URL stops working. Senders get 404.
			</ConfirmDialog>

			{editing && (
				<RouteDeliveryOptionsDialog
					route={route}
					focus={editing}
					onClose={() => setEditing(null)}
					onSaved={(saved) => {
						const moved = saved.groupId !== route.forwardGroupId;
						workspace.setRoute((previous) => ({
							...previous,
							deliveryTtlSeconds: saved.deliveryTtlSeconds,
							forwardGroupId: saved.groupId,
							forwardGroupName: saved.groupName,
							version: saved.version,
						}));
						setEditing(null);
						if (moved) setGroupVersion((value) => value + 1);
						notify.done(moved ? `${route.name} delivers to ${saved.groupName ?? "no destination"}` : "Delivery settings saved", { description: "It applies to the next event." });
					}}
				/>
			)}

			{renaming && (
				<RenameRouteDialog
					route={route}
					onClose={() => setRenaming(false)}
					onSaved={(saved) => {
						workspace.setRoute((previous) => ({ ...previous, name: saved.name, version: saved.version }));
						setRenaming(false);
						notify.done(`Renamed to ${saved.name}`, { description: "The receiving URL stays the same." });
					}}
				/>
			)}
		</Page>
	);
}

type FirstRequestCardProps = {
	url: string;
	published: boolean;
	sending: boolean;
	onSend: () => void;
};

/** Takes the place of the empty charts until the route receives its first request. */
function FirstRequestCard({ url, published, sending, onSend }: FirstRequestCardProps) {
	return (
		<Card className='min-w-0'>
			<Card.Header>
				<Card.Title>Waiting for the first request</Card.Title>
				<Card.Description>{published ? "Point your webhook provider at the receiving URL, or send a test event now. This page updates when it arrives." : "Publish the route first, then send a test event. Until then the receiving URL answers 404."}</Card.Description>
			</Card.Header>
			<Card.Content className='flex min-w-0 flex-col gap-3'>
				<div className='flex flex-wrap items-center gap-2'>
					<Button size='sm' variant='primary' isDisabled={!published || sending} onPress={onSend}>
						{sending ? <Spinner size='sm' color='current' /> : <IconSend size={16} aria-hidden='true' />}
						Send test event
					</Button>
					<Link href='?section=playground' className='button button--sm button--ghost'>
						Try a custom request in Playground
					</Link>
				</div>
				<p className='text-muted text-xs'>Or run this in a terminal:</p>
				<CodeBlock code={testCurl(url)} language='bash' />
			</Card.Content>
		</Card>
	);
}

function TrafficCard({ activity }: { activity: RouteTraffic | null }) {
	const sum = (key: string) => activity?.series.reduce((total, row) => total + Number((row as Record<string, unknown>)[key] ?? 0), 0) ?? 0;

	const bins = activity?.series.map((row) => ({ ...row, time: row.hour })) ?? [];

	// Phones show one chart at a time, starting with the direction that has failures.
	const [phoneView, setPhoneView] = useState<"incoming" | "outgoing" | null>(null);

	const shownOnPhone = phoneView ?? (sum("failed") > 0 ? "outgoing" : "incoming");

	return (
		<Card className='min-w-0'>
			<Card.Header className='flex flex-row items-start justify-between gap-3'>
				<div className='min-w-0'>
					<Card.Title>Traffic</Card.Title>
					<Card.Description>Last 24 hours, per hour</Card.Description>
				</div>
				<Segment
					label='Traffic direction'
					value={shownOnPhone}
					onChange={(next) => setPhoneView(next as "incoming" | "outgoing")}
					items={[
						{ id: "incoming", label: "Incoming" },
						{ id: "outgoing", label: "Outgoing" },
					]}
					className='shrink-0 sm:hidden'
				/>
			</Card.Header>
			<Card.Content className='flex min-w-0 flex-col gap-5'>
				<section aria-label='Incoming requests' className={cn("min-w-0 flex-col gap-2 sm:flex", shownOnPhone === "incoming" ? "flex" : "hidden")}>
					<div className='flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1'>
						<h3 className='text-sm font-medium'>Incoming requests</h3>
						<HistogramLegend series={incomingSeries} totals={Object.fromEntries(incomingSeries.map((item) => [item.key, sum(item.key)]))} />
					</div>
					<TimeHistogram data={bins} series={incomingSeries} height={120} label={`Incoming requests in the last 24 hours: ${formatNumber(sum("ingress"))}`} />
				</section>
				<section aria-label='Outgoing attempts' className={cn("min-w-0 flex-col gap-2 sm:flex", shownOnPhone === "outgoing" ? "flex" : "hidden")}>
					<div className='flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1'>
						<h3 className='text-sm font-medium'>Outgoing attempts</h3>
						<HistogramLegend series={outgoingSeries} totals={Object.fromEntries(outgoingSeries.map((item) => [item.key, sum(item.key)]))} />
					</div>
					<TimeHistogram data={bins} series={outgoingSeries} height={120} label={`Outgoing attempts in the last 24 hours: ${formatNumber(sum("deliveries"))}, ${formatNumber(sum("failed"))} failed`} />
				</section>
			</Card.Content>
		</Card>
	);
}

type DeliveryCardProps = {
	workspace: RouteWorkspace;
	group: TargetGroup | null;
	onEdit: (focus: "destination" | "ttl") => void;
	onGroupChanged: () => void;
};

function DeliveryCard({ workspace, group, onEdit, onGroupChanged }: DeliveryCardProps) {
	const { route, projectId, can } = workspace;
	const targets = [...(group?.targets ?? [])].sort((a, b) => a.position - b.position);
	const limit = deliveryLimit(route.deliveryTtlSeconds, group);
	const configurable = can("endpoints.configure");

	// A flow whose Deliver step names targets (or code that calls setTarget) picks the target itself, which skips the destination's routing rules.
	const scriptSetsTarget = [workspace.current?.ingress_body, workspace.current?.processing_body].some((body) => body?.includes("setTarget"));

	const [routing, setRouting] = useState<{ addRule: boolean } | null>(null);

	return (
		<Card className='min-w-0'>
			<Card.Header className='flex flex-row items-start justify-between gap-3'>
				<div className='min-w-0'>
					<Card.Title>Delivery</Card.Title>
					{route.forwardGroupId && group && <Card.Description>{group.mode === "single" ? "Failover by priority" : "Send to every target"}</Card.Description>}
				</div>
				{configurable && route.forwardGroupId && (
					<Button size='sm' variant='ghost' className='shrink-0' onPress={() => onEdit("destination")}>
						Change destination
					</Button>
				)}
			</Card.Header>
			<Card.Content className='flex min-w-0 flex-1 flex-col gap-3'>
				{route.forwardGroupId ? (
					<>
						<Link href={destinationHref(projectId, route.forwardGroupId)} className='hover:bg-surface-secondary -mx-2 flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5'>
							<span className='flex min-w-0 flex-1 flex-col'>
								<span className='truncate text-sm font-medium'>{route.forwardGroupName ?? group?.name ?? "Destination"}</span>
								<span className='text-muted text-xs'>Destination{group ? ` · ${pluralize(group.targets.length, "target")}` : ""}</span>
							</span>
							<IconChevronRight size={16} aria-hidden='true' className='text-muted shrink-0' />
						</Link>
						{group && !group.targets.some((target) => target.enabled) && (
							<div className='bg-warning-soft/40 flex min-w-0 flex-col gap-2 rounded-xl px-3 py-2.5'>
								<p className='text-sm'>{group.targets.length ? `Every target of ${group.name} is off, so events can't be delivered.` : `${group.name} has no targets yet, so events can't be delivered.`}</p>
								{can("destinations.configure") && (
									<Link href={`/projects/${projectId}/targets?addTarget=${group.id}`} className='button button--sm button--secondary self-start'>
										<IconPlus size={16} aria-hidden='true' />
										Add target
									</Link>
								)}
							</div>
						)}
						{targets.length > 0 && (
							<ol aria-label='Targets' className='divide-separator flex min-w-0 flex-col divide-y'>
								{targets.map((target, index) => {
									const state = targetState(target);

									return (
										<li key={target.id} className={cn("flex min-w-0 items-start gap-3 py-2.5", target.enabled && isTroubled(target) && "bg-danger-soft/40 -mx-2 rounded-xl px-2")}>
											<Chip size='sm' variant='soft' className='shrink-0 tabular-nums'>
												{index + 1}
											</Chip>
											<div className='flex min-w-0 flex-1 flex-col gap-1'>
												<div className='flex min-w-0 items-center gap-2'>
													<span className='min-w-0 flex-1 truncate text-sm font-medium' title={target.name}>
														{target.name}
													</span>
													<TestReceiverChip target={target} />
													<StatusChip domain={state.domain} status={state.status} />
												</div>
												<span className='text-muted flex min-w-0 items-center gap-1 text-xs'>
													{target.kind === "crane" ? "Crane" : "HTTP"}
													{target.crane?.lastSeenAt && (
														<>
															{" · last seen "}
															<RelativeTime value={target.crane.lastSeenAt} />
														</>
													)}
													{!target.crane && target.health.lastCheckedAt && (
														<>
															{" · last check "}
															<RelativeTime value={target.health.lastCheckedAt} />
														</>
													)}
												</span>
												{target.deliveryUrl && <CopyableValue value={target.deliveryUrl} label='Target URL' tail={10} className='text-muted' />}
											</div>
										</li>
									);
								})}
							</ol>
						)}
						{group && group.targets.length > 0 && <RoutingOverview destination={group} canEdit={can("destinations.configure")} onEdit={(addRule) => setRouting({ addRule })} routeSlug={route.slug} scriptRoutes={scriptSetsTarget ? [{ name: route.name, href: "?section=flow" }] : []} />}
						{targets.some((target) => target.kind === "crane") && <p className='text-muted mt-auto text-xs'>Crane targets receive events only while their Crane is connected.</p>}
					</>
				) : (
					<>
						<p className='text-muted text-sm'>This route has no destination, so the events it receives fail. Choose the destination it delivers to.</p>
						{configurable && (
							<Button size='sm' variant='secondary' className='self-start' onPress={() => onEdit("destination")}>
								Choose destination
							</Button>
						)}
					</>
				)}
				<div className='border-separator mt-auto flex min-w-0 items-center justify-between gap-3 border-t pt-3'>
					<span className='flex min-w-0 flex-col'>
						<span className='text-sm font-medium'>Time to live</span>
						<span className='text-muted truncate text-xs'>{ttlSummary(route.deliveryTtlSeconds)}</span>
						{limit && <span className='text-muted text-xs'>{limit}</span>}
					</span>
					{configurable && (
						<Button size='sm' variant='ghost' className='shrink-0' aria-label='Change time to live' onPress={() => onEdit("ttl")}>
							Change
						</Button>
					)}
				</div>
			</Card.Content>
			{routing && group && (
				<RoutingDialog
					destination={group}
					addRule={routing.addRule}
					onClose={() => setRouting(null)}
					onSaved={() => {
						setRouting(null);
						onGroupChanged();
						notify.done("Routing rules saved", { description: "They apply to the next event." });
					}}
				/>
			)}
		</Card>
	);
}

function ConfigurationCard({ workspace }: { workspace: RouteWorkspace }) {
	const { route, history, changes, drafts, can } = workspace;

	const current = history.find((publication) => publication.id === route.activePublicationId);
	const secretCount = drafts ? new Set([...Object.keys(drafts.ingress.secret_bindings), ...Object.keys(drafts.processing.secret_bindings)]).size : null;

	const rows: {
		id: string;
		label: string;
		href: string;
		value: ReactNode;
		visible: boolean;
	}[] = [
		{
			id: "publication",
			label: "Version",
			href: "?section=flow&versions=1",
			visible: can("code.read"),
			value: (
				<>
					<span className='truncate'>
						{current ? (
							<>
								v{current.version_number} current · <RelativeTime value={current.created_at} />
							</>
						) : (
							"Not published"
						)}
					</span>
					{route.activePublicationId && changes && changes.count > 0 && (
						<Chip size='sm' variant='soft' color='warning' className='mt-1 self-start'>
							{pluralize(changes.count, "change")} in draft
						</Chip>
					)}
				</>
			),
		},
		{
			id: "flow",
			label: "Flow",
			href: "?section=flow",
			visible: can("code.read"),
			value: <span className='truncate'>{workspace.flow ? flowOutline(workspace.flow.state.definition) : route.forwardGroupId ? [workspace.current?.ingress_body && "Ingress", workspace.current?.processing_body && "Processing"].filter(Boolean).join(" + ") || "None · requests are delivered as received" : "Ingress + Processing"}</span>,
		},
		{
			id: "protection",
			label: "Request protection",
			href: "/projects/" + workspace.projectId + "/routes/" + workspace.endpointId + "/protection",
			visible: can("endpoints.configure"),
			value: <span className='truncate'>Who may send requests</span>,
		},
		{
			id: "secrets",
			label: "Secrets",
			href: "?section=secrets",
			visible: can("secrets.use") || can("secrets.manage"),
			value: <span className='truncate'>{secretCount === null ? "Values your scripts read" : secretCount ? pluralize(secretCount, "secret") : "None"}</span>,
		},
	];

	return (
		<Card className='min-w-0'>
			<Card.Header>
				<Card.Title>Configuration</Card.Title>
				<Card.Description>What the current version runs</Card.Description>
			</Card.Header>
			<Card.Content>
				<ul className='flex min-w-0 flex-col gap-1'>
					{rows
						.filter((row) => row.visible)
						.map((row) => (
							<li key={row.id}>
								<Link href={row.href} className='hover:bg-surface-secondary -mx-2 flex min-w-0 items-center gap-2 rounded-xl px-2 py-2'>
									<span className='flex min-w-0 flex-1 flex-col'>
										<span className='text-sm font-medium'>{row.label}</span>
										<span className='text-muted flex min-w-0 flex-col text-xs'>{row.value}</span>
									</span>
									<IconChevronRight size={16} aria-hidden='true' className='text-muted shrink-0' />
								</Link>
							</li>
						))}
				</ul>
			</Card.Content>
		</Card>
	);
}
