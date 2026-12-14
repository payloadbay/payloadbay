"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button, Card, Chip, FieldError, Form, Label, Modal, TextField } from "@heroui/react";
import { IconChevronRight, IconPencil, IconPlayerPause, IconPlayerPlay, IconRocket, IconTerminal2, IconTrash } from "@tabler/icons-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { TrafficSnapshot } from "@types";
import { useLiveSubscription } from "@components/live-subscription";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { DialogFooter } from "@components/ui/dialog-form";
import { PlainInput } from "@components/ui/plain-input";
import { CopyableValue } from "@components/ui/copyable-value";
import { KPI } from "@components/ui/display";
import { ErrorState } from "@components/ui/page-state";
import { Page } from "@components/ui/page-header";
import { ProblemAlert } from "@components/ui/problem-alert";
import { RelativeTime } from "@components/ui/relative-time";
import { ResourceTable } from "@components/ui/resource-table";
import { Segment } from "@components/ui/segment";
import { RowMenu } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import { HistogramLegend, outcomeColors, TimeHistogram, type HistogramSeries } from "@components/ui/time-histogram";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { formatPercent, formatNumber, pluralize } from "@lib/format";
import { resolveStatus } from "@lib/status";
import { cn } from "@lib/cn";
import type { RouteWorkspace } from "./route-types";
import { RouteDeliveryOptionsDialog, ttlSummary } from "./route-delivery-options";
import { curlCommand } from "@components/events/event-model";

type TrafficRow = TrafficSnapshot["series"][number] & {
	responded?: number;
	errored?: number;
	delivered?: number;
	failed?: number;
};

type RouteTraffic = Omit<TrafficSnapshot, "series"> & { series: TrafficRow[] };

type RecentExecution = TrafficSnapshot["recent"][number];

type GroupTarget = {
	id: string;
	name: string;
	kind: "http" | "crane";
	position: number;
	enabled: boolean;
	deliveryUrl: string | null;
	crane?: { state: string; lastSeenAt: string | null };
	health: { healthy: boolean; lastCheckedAt: string | null };
};

type TargetGroup = {
	id: string;
	name: string;
	mode: "single" | "broadcast";
	targets: GroupTarget[];
};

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
	const [deleting, setDeleting] = useState(false);
	const [renaming, setRenaming] = useState(false);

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
	}, [projectId, route.forwardGroupId]);

	const currentPublication = history.find((publication) => publication.id === route.activePublicationId) ?? null;
	const totals = activity?.totals ?? {};
	const ingress = totals.ingress ?? 0;
	const deliveries = totals.deliveries ?? 0;
	const failed = totals.failed ?? 0;
	const delivered = totals.delivered ?? 0;
	// Based on events whose latest run is still failing or retrying, so the alert clears once they're delivered.
	const failedEvents = totals.eventsFailed ?? 0;
	const retryingEvents = totals.eventsRetrying ?? 0;
	const heldEvents = totals.eventsHeld ?? 0;
	const troubled = group?.targets.filter((target) => target.enabled).find(isTroubled);
	const publishable = can("code.publish") && (changes?.count ?? 0) > 0;

	async function copyCurl() {
		if (!route.ingressUrl) return;
		try {
			await navigator.clipboard.writeText(curlCommand(route.ingressUrl));
			notify.done("cURL command copied");
		} catch {
			notify.failed("Couldn't copy the command", { description: "Copy the receiving URL instead." });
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
							<Link href={"/projects/" + projectId + "/targets"} className='text-foreground underline-offset-2 hover:underline'>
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
						{route.paused ? (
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
						<Link href='?section=history' className='button button--primary'>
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
									id: "delete",
									label: "Delete route…",
									icon: <IconTrash />,
									danger: true,
									onAction: () => setDeleting(true),
								},
							]}
						/>
					)}
				</>
			}
		>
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
								Copy as cURL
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
					secondary={route.forwardGroupId ? { label: "Open destination", href: "/projects/" + projectId + "/targets" + (troubled ? `?target=${troubled.id}` : "") } : undefined}
				/>
			)}

			{trafficFailed && !activity ? (
				<Card>
					<ErrorState title="Couldn't load this route's traffic" onRetry={() => setTrafficRetry((value) => value + 1)} />
				</Card>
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
										<Chip size='sm' variant='soft' color={failed > 0 ? "danger" : "success"}>
											{failed > 0 ? `${formatPercent(failed / deliveries)} failed` : "All delivered"}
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
						<DeliveryCard workspace={workspace} group={group} />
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

			{renaming && (
				<RenameRouteDialog
					workspace={workspace}
					onClose={() => setRenaming(false)}
					onSaved={(name, version) => {
						workspace.setRoute((previous) => ({ ...previous, name, version }));
						setRenaming(false);
						notify.done("Route renamed", { description: "The receiving URL stays the same." });
					}}
				/>
			)}

			<ConfirmDialog isOpen={deleting} onClose={() => setDeleting(false)} title={`Delete ${route.name}?`} confirmLabel='Delete route' onConfirm={deleteRoute}>
				The receiving URL stops working. A route that already has events or published versions can&apos;t be deleted; pause delivery instead.
			</ConfirmDialog>
		</Page>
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

function DeliveryCard({ workspace, group }: { workspace: RouteWorkspace; group: TargetGroup | null }) {
	const { route, projectId, can, setRoute } = workspace;
	const targets = [...(group?.targets ?? [])].sort((a, b) => a.position - b.position);

	const [editing, setEditing] = useState(false);

	return (
		<Card className='min-w-0'>
			<Card.Header className='flex flex-row items-start justify-between gap-3'>
				<div className='min-w-0'>
					<Card.Title>Delivery</Card.Title>
					{route.forwardGroupId && group && <Card.Description>{group.mode === "single" ? "Failover by priority" : "Send to every target"}</Card.Description>}
				</div>
				{route.forwardGroupId && (
					<Link href={"/projects/" + projectId + "/targets"} className='button button--sm button--ghost shrink-0'>
						Destination
					</Link>
				)}
			</Card.Header>
			<Card.Content className='flex min-w-0 flex-1 flex-col gap-3'>
				{route.forwardGroupId ? (
					<>
						<Link href={"/projects/" + projectId + "/targets"} className='hover:bg-surface-secondary -mx-2 flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5'>
							<span className='flex min-w-0 flex-1 flex-col'>
								<span className='truncate text-sm font-medium'>{route.forwardGroupName ?? group?.name ?? "Destination"}</span>
								<span className='text-muted text-xs'>Destination{group ? ` · ${pluralize(group.targets.length, "target")}` : ""}</span>
							</span>
							<IconChevronRight size={16} aria-hidden='true' className='text-muted shrink-0' />
						</Link>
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
						{targets.some((target) => target.kind === "crane") && <p className='text-muted mt-auto text-xs'>Crane targets receive events only while the Crane app is connected.</p>}
					</>
				) : (
					<>
						<p className='text-muted text-sm'>This route has no destination, so the events it receives fail. Choose the destination it delivers to.</p>
						{can("endpoints.configure") && (
							<Button size='sm' variant='secondary' className='self-start' onPress={() => setEditing(true)}>
								Choose destination
							</Button>
						)}
					</>
				)}
				<div className='border-separator mt-auto flex min-w-0 items-center justify-between gap-3 border-t pt-3'>
					<span className='flex min-w-0 flex-col'>
						<span className='text-sm font-medium'>Time to live</span>
						<span className='text-muted truncate text-xs'>{ttlSummary(route.deliveryTtlSeconds)}</span>
					</span>
					{can("endpoints.configure") && (
						<Button size='sm' variant='ghost' className='shrink-0' aria-label='Change time to live' onPress={() => setEditing(true)}>
							Change
						</Button>
					)}
				</div>
			</Card.Content>
			{editing && (
				<RouteDeliveryOptionsDialog
					route={route}
					onClose={() => setEditing(false)}
					onSaved={(saved) => {
						setRoute((previous) => ({
							...previous,
							deliveryTtlSeconds: saved.deliveryTtlSeconds,
							forwardGroupId: saved.groupId,
							forwardGroupName: saved.groupName,
							version: saved.version,
						}));
						setEditing(false);
						notify.done(saved.deliveryTtlSeconds ? "Time to live saved" : "Events no longer expire");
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
			label: "Publication",
			href: "?section=history",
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
			id: "scripts",
			label: "Scripts",
			href: "?section=code",
			visible: can("code.read"),
			value: <span className='truncate'>{route.forwardGroupId ? [workspace.current?.ingress_body && "Ingress", workspace.current?.processing_body && "Processing"].filter(Boolean).join(" + ") || "None · requests are delivered as received" : "Ingress + Processing"}</span>,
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

/** Renames a route; the slug and the receiving URL stay the same, so senders don't notice. */
function RenameRouteDialog({ workspace, onClose, onSaved }: { workspace: RouteWorkspace; onClose: () => void; onSaved: (name: string, version: number) => void }) {
	const { route, endpointId } = workspace;

	const [name, setName] = useState(route.name);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);

	async function save(event: React.FormEvent) {
		event.preventDefault();
		const trimmed = name.trim();
		if (!trimmed) {
			setError("Enter a name");

			return;
		}

		setBusy(true);
		try {
			const saved = await api<{ name: string; version: number }>("/endpoints/" + endpointId, { method: "PATCH", version: route.version, json: { name: trimmed } });
			onSaved(saved.name, saved.version);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Couldn't rename the route");
		} finally {
			setBusy(false);
		}
	}

	return (
		<Modal
			isOpen
			onOpenChange={(open) => {
				if (!open && !busy) onClose();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto'>
					<Modal.Dialog aria-label='Rename route' className='w-full max-w-md'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>Rename route</Modal.Heading>
						</Modal.Header>
						<Modal.Body>
							<Form id='rename-route' onSubmit={(event) => void save(event)} validationBehavior='aria'>
								<TextField
									autoFocus
									maxLength={100}
									value={name}
									onChange={(value) => {
										setName(value);
										setError("");
									}}
									isInvalid={Boolean(error)}
									className='w-full'
								>
									<Label>Name</Label>
									<PlainInput />
									<FieldError>{error}</FieldError>
								</TextField>
							</Form>
							<p className='text-muted mt-2 text-sm'>The slug and the receiving URL stay the same.</p>
						</Modal.Body>
						<DialogFooter submitLabel='Rename' form='rename-route' busy={busy} isDisabled={!name.trim() || name.trim() === route.name} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
