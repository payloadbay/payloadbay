"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Card, Chip, Kbd, Label, ListBox, Select, Tabs, Tooltip } from "@heroui/react";
import { IconArrowLeft, IconArrowsSplit, IconBolt, IconChevronDown, IconChevronLeft, IconChevronRight, IconChevronUp, IconCode, IconDownload, IconLink, IconPencil, IconRefresh, IconRoute, IconSitemap, IconTerminal2, IconWebhook, IconWorld } from "@tabler/icons-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { formatBytes, formatDateTime, formatElapsed, formatMemoryTime, formatNumber, formatRelative, formatTime, pluralize } from "@lib/format";
import { httpStatusOf } from "@lib/status";
import { routingSummary } from "@lib/routing";
import { cn } from "@lib/cn";
import { useDashboard } from "@components/shell/dashboard-context";
import { BentoGrid } from "@components/ui/bento-grid";
import { CopyableValue } from "@components/ui/copyable-value";
import { ErrorState, ListSkeleton, LoadingState, NoAccessState } from "@components/ui/page-state";
import { ProblemAlert } from "@components/ui/problem-alert";
import { RelativeTime } from "@components/ui/relative-time";
import { RowMenu } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import { useSingleKeyShortcut } from "@components/ui/use-shortcuts";
import { BodyViewer, HeadersTable } from "@components/events/body-viewer";
import { EventReplayDialog } from "@components/events/event-replay";
import { attemptHint, attemptOutcome, attemptResult, attentionStage, curlCommand, decode, deliveryFailureOf, detailStatus, failureReasonHint, failureReasonLabel, isFailureCode, extensionFor, ingressSummary, latestRunAttempts, nextTryText, outgoingSummary, primaryExecutions, processingSummary, stageLabels, stages, type Attempt, type AttemptDetail, type ComputeEntry, type EventDetailData, type EventPayload, type Publication, type Stage, type StageSummary } from "@components/events/event-model";

type EventDetailProps = {
	eventId: string;
	stage: string;
	onStageChange: (stage: Stage) => void;
	backHref: string;
	/** "9 of 15" in the filtered list, with links to the neighbours. */
	position: {
		index: number;
		total: number;
		newerHref?: string;
		olderHref?: string;
	} | null;
	/** Bumped by live updates so the open event refreshes. */
	revision: number;
	/** The event no longer exists (retention removed it). */
	onGone: () => void;
	/** Refresh the list after a replay. */
	onReplayed: () => void;
};

const stageIcons: Record<Stage, ReactNode> = {
	ingress: <IconWebhook size={18} aria-hidden='true' />,
	processing: <IconBolt size={18} aria-hidden='true' />,
	outgoing: <IconArrowsSplit size={18} aria-hidden='true' />,
};

const toneRing: Record<StageSummary["tone"], string> = {
	success: "bg-success-soft text-success",
	danger: "bg-danger-soft text-danger",
	warning: "bg-warning-soft text-warning",
	accent: "bg-accent-soft text-accent",
	default: "bg-default text-muted",
};

function Facts({ items }: { items: { label: string; value: ReactNode }[] }) {
	return (
		<dl className='@container/facts flex min-w-0 flex-col gap-3 text-sm'>
			{items.map((item) => (
				<div key={item.label} className='grid min-w-0 grid-cols-1 gap-x-3 gap-y-0.5 @min-[20rem]/facts:grid-cols-[7.5rem_minmax(0,1fr)] @min-[20rem]/facts:items-center'>
					<dt className='text-muted'>{item.label}</dt>
					<dd className='flex min-w-0 items-center gap-2'>{item.value}</dd>
				</div>
			))}
		</dl>
	);
}

function CardTitle({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
	return (
		<div className='flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-2'>
			<h2 className='truncate text-base font-semibold'>{children}</h2>
			{actions}
		</div>
	);
}

export function EventDetail({ eventId, stage, onStageChange, backHref, position, revision, onGone, onReplayed }: EventDetailProps) {
	const router = useRouter();
	const { projects } = useDashboard();

	const [detail, setDetail] = useState<EventDetailData | null>(null);
	const [payload, setPayload] = useState<EventPayload | null>(null);
	const [publications, setPublications] = useState<Publication[]>([]);
	const [ingressUrl, setIngressUrl] = useState("");
	const [route, setRoute] = useState<{ version: number; paused: boolean } | null>(null);
	const [resuming, setResuming] = useState(false);
	const [error, setError] = useState<{ status?: number; message: string } | null>(null);
	const [attemptRevision, setAttemptRevision] = useState(0);
	// Kept here because the Outgoing tab panel unmounts when another stage is shown.
	const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);
	const [replayOpen, setReplayOpen] = useState(false);
	const [retry, setRetry] = useState(0);

	const project = projects.find((item) => item.id === detail?.projectId);
	const canReadPayload = Boolean(project?.permissions.includes("payload.read"));
	const canReplay = detail?.ingressOutcome === "accept" && Boolean(project?.permissions.includes("events.replay"));

	// A failed event opens in the flow editor on the version it ran with, with every node's data.
	const flowHref = detail && project?.permissions.includes("code.test") && ["failed", "failed_terminal", "retry_wait", "delivery_failed", "partial", "rejected"].includes(detailStatus(detail)) ? `/projects/${detail.projectId}/routes/${detail.endpointId}?section=flow&event=${detail.id}` : null;

	// The parent passes a new callback each render; keep the latest without refetching.
	const goneRef = useRef(onGone);

	useEffect(() => {
		goneRef.current = onGone;
	}, [onGone]);

	useEffect(() => {
		let active = true;

		api<EventDetailData>("/events/" + eventId)
			.then(async (next) => {
				const readable = projects.find((item) => item.id === next.projectId)?.permissions.includes("payload.read");
				const body = readable ? await api<EventPayload>("/events/" + eventId + "/payload").catch(() => null) : null;

				if (!active) return;
				setDetail(next);
				setPayload(body);
				setError(null);
				setAttemptRevision((value) => value + 1);
			})
			.catch((cause) => {
				if (!active) return;
				if (cause instanceof ApiFailure && cause.status === 404) goneRef.current();
				else setError({ status: cause instanceof ApiFailure ? cause.status : undefined, message: cause instanceof Error ? cause.message : "Could not load the event" });
			});

		return () => {
			active = false;
		};
	}, [eventId, projects, revision, retry]);

	const endpointId = detail?.endpointId;

	useEffect(() => {
		if (!endpointId) return;
		let active = true;

		api<Publication[]>("/endpoints/" + endpointId + "/publications").then(
			(rows) => active && setPublications(rows),
			() => undefined,
		);
		api<{ ingressUrl?: string; version: number; paused: boolean }>("/endpoints/" + endpointId).then(
			(next) => {
				if (!active) return;
				setIngressUrl(next.ingressUrl ?? "");
				setRoute({ version: next.version, paused: next.paused });
			},
			() => undefined,
		);

		return () => {
			active = false;
		};
	}, [endpointId, detail?.routePaused]);

	// J / K step through the filtered list, like the log.
	useSingleKeyShortcut(["j", "k"], (key) => {
		if (key === "j" && position?.olderHref) router.push(position.olderHref, { scroll: false });
		if (key === "k" && position?.newerHref) router.push(position.newerHref, { scroll: false });
	});

	const versionOf = useMemo(() => {
		const map = new Map(publications.map((publication) => [publication.id, `v${publication.version_number}`]));

		return (id: string) => map.get(id);
	}, [publications]);

	if (error) {
		if (error.status === 403)
			return (
				<NoAccessState
					title='No access to this event'
					action={
						<Link href={backHref} className='button button--secondary'>
							Back to events
						</Link>
					}
				/>
			);

		return (
			<ErrorState
				size='page'
				title='Event unavailable'
				description={error.message}
				onRetry={() => {
					setError(null);
					setRetry((value) => value + 1);
				}}
			/>
		);
	}

	if (!detail) return <ListSkeleton label='Loading event…' rows={4} />;

	const summaries: Record<Stage, StageSummary | null> = {
		ingress: ingressSummary(detail),
		processing: processingSummary(detail, versionOf),
		outgoing: outgoingSummary(detail),
	};

	const available = stages.filter((item) => item === "ingress" || summaries[item]);
	const currentStage: Stage = available.includes(stage as Stage) ? (stage as Stage) : attentionStage(detail, summaries);
	// One status for the event, the same one the list shows.
	const headline = detailStatus(detail);
	// The link keeps the scope it was copied in (project, route, filters), so it opens the same context.
	const shareUrl = typeof window === "undefined" ? "" : window.location.href;
	const body = payload ? decode(payload.originalBody) : "";
	const extension = extensionFor(payload?.contentType ?? detail.contentType);
	const canPause = Boolean(project?.permissions.includes("endpoints.pause"));

	async function copyText(text: string, title: string) {
		try {
			await navigator.clipboard.writeText(text);
			notify.done(title);
		} catch {
			notify.failed("Couldn't copy", { description: "Select the text and copy it by hand." });
		}
	}

	function downloadBody() {
		const url = URL.createObjectURL(new Blob([body], { type: detail?.contentType || "text/plain" }));
		const link = document.createElement("a");
		link.href = url;
		link.download = `event-${detail?.id.slice(0, 8)}.${extension}`;
		link.click();
		URL.revokeObjectURL(url);
	}

	async function resumeDelivery() {
		if (!detail || !route) return;
		setResuming(true);
		try {
			await api("/endpoints/" + detail.endpointId + "/resume", { method: "POST", version: route.version, json: {} });
			notify.done("Delivery resumed", { description: `${detail.endpointName} sends its held events now.` });
			setRetry((value) => value + 1);
		} catch (cause) {
			notify.failed("Couldn't resume delivery", { description: cause instanceof Error ? cause.message : undefined, retry: () => void resumeDelivery() });
		} finally {
			setResuming(false);
		}
	}

	const curl = ingressUrl && payload ? curlCommand(ingressUrl, detail.method, payload.contentType ?? detail.contentType, body) : "";

	return (
		<section aria-label='Event' className='flex min-w-0 flex-col gap-5'>
			<div className='flex min-w-0 items-center justify-between gap-2'>
				<Link href={backHref} aria-label='Back to events' className='button button--ghost button--sm -ml-2'>
					<IconArrowLeft size={16} aria-hidden='true' />
					Events
				</Link>
				{position && (
					<div className='flex items-center gap-1'>
						<span className='text-muted mr-1 text-sm tabular-nums'>
							{formatNumber(position.index + 1)} of {formatNumber(position.total)}
						</span>
						<StepButton href={position.newerHref} label='Newer event' shortcut='K' icon={<IconChevronUp size={16} aria-hidden='true' />} />
						<StepButton href={position.olderHref} label='Older event' shortcut='J' icon={<IconChevronDown size={16} aria-hidden='true' />} />
					</div>
				)}
			</div>

			<header className='flex min-w-0 flex-wrap items-start justify-between gap-4'>
				<div className='flex min-w-0 flex-[1_1_20rem] flex-col gap-2'>
					<div className='flex min-w-0 flex-wrap items-center gap-2'>
						<h1 className='min-w-0 truncate text-2xl font-semibold'>{detail.endpointName}</h1>
						<Chip size='sm' variant='soft'>
							{detail.method}
						</Chip>
						<StatusChip domain='event' status={headline} />
					</div>
					<div className='text-muted flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm'>
						{project && <span className='truncate'>{project.name}</span>}
						{project && <span aria-hidden='true'>·</span>}
						<span>Received {formatDateTime(detail.receivedAt, { seconds: true })}</span>
						<span aria-hidden='true'>·</span>
						<RelativeTime value={detail.receivedAt} />
						<span aria-hidden='true'>·</span>
						<span className='flex min-w-0 items-center gap-1'>
							Event ID
							<CopyableValue value={detail.id} label='Event ID' tail={8} className='max-w-56' />
						</span>
					</div>
				</div>
				<div className='flex items-center gap-2'>
					<Tooltip delay={300}>
						<Button isIconOnly size='sm' variant='outline' aria-label='Copy link' onPress={() => void copyText(shareUrl, "Link copied")}>
							<IconLink size={16} aria-hidden='true' />
						</Button>
						<Tooltip.Content>Copy link</Tooltip.Content>
					</Tooltip>
					{flowHref && (
						<Link href={flowHref} className='button button--sm button--secondary'>
							<IconSitemap size={16} aria-hidden='true' />
							Open in flow
						</Link>
					)}
					{canReplay && (
						<Button size='sm' variant='secondary' onPress={() => setReplayOpen(true)}>
							<IconRefresh size={16} aria-hidden='true' />
							Replay…
						</Button>
					)}
					<RowMenu
						label='More event actions'
						items={[
							{
								id: "download",
								label: "Download request body",
								icon: <IconDownload />,
								isDisabled: !payload,
								onAction: downloadBody,
							},
							{
								id: "route",
								label: "Open route",
								icon: <IconRoute />,
								href: `/projects/${detail.projectId}/routes/${detail.endpointId}`,
							},
						]}
					/>
				</div>
			</header>

			<EventAlert detail={detail} status={headline} canResume={canPause && Boolean(route)} resuming={resuming} onResume={() => void resumeDelivery()} onOutgoing={() => onStageChange("outgoing")} />

			<Tabs selectedKey={currentStage} onSelectionChange={(key) => onStageChange(String(key) as Stage)} className='min-w-0'>
				<Tabs.ListContainer className='w-full'>
					<Tabs.List aria-label='Event stages' className='grid w-full grid-cols-3 gap-1'>
						{stages.map((item) => {
							const summary = summaries[item];

							return (
								<Tabs.Tab key={item} id={item} aria-label={stageLabels[item]} isDisabled={!available.includes(item)} className='h-auto min-w-0 justify-start px-3 py-2.5 text-left'>
									<span className='flex min-w-0 items-center gap-3'>
										<span aria-hidden='true' className={cn("hidden size-9 shrink-0 items-center justify-center rounded-full sm:flex", toneRing[summary?.tone ?? "default"])}>
											{stageIcons[item]}
										</span>
										<span className='flex min-w-0 flex-col gap-0.5'>
											<span className='text-muted text-xs'>{stageLabels[item]}</span>
											{summary ? <StatusChip domain={summary.domain} status={summary.status} className='w-fit' /> : <span className='text-muted text-sm'>Not reached</span>}
											{summary?.meta && <span className='text-muted hidden truncate text-xs md:block'>{summary.meta}</span>}
										</span>
									</span>
									<Tabs.Indicator />
								</Tabs.Tab>
							);
						})}
					</Tabs.List>
				</Tabs.ListContainer>

				<Tabs.Panel id='ingress' className='pt-4'>
					<IngressPanel detail={detail} payload={payload} canReadPayload={canReadPayload} curl={curl} onCopy={copyText} />
				</Tabs.Panel>
				<Tabs.Panel id='processing' className='pt-4'>
					<ProcessingPanel detail={detail} versionOf={versionOf} activeId={publications.find((publication) => publication.active)?.id} />
				</Tabs.Panel>
				<Tabs.Panel id='outgoing' className='pt-4'>
					<OutgoingPanel detail={detail} revision={attemptRevision} selectedId={selectedAttemptId} onSelect={setSelectedAttemptId} />
				</Tabs.Panel>
			</Tabs>

			{canReplay && (
				<EventReplayDialog
					key={detail.id}
					detail={detail}
					publications={publications}
					isOpen={replayOpen}
					onOpenChange={setReplayOpen}
					onReplayed={(run) => {
						notify.done("Replay queued", {
							description: `Run ${formatNumber(run)} of this event`,
							action: {
								label: "View",
								onPress: () => {
									setSelectedAttemptId(null);
									onStageChange("outgoing");
								},
							},
						});
						setRetry((value) => value + 1);
						onReplayed();
					}}
				/>
			)}
		</section>
	);
}

type StepButtonProps = {
	href?: string;
	label: string;
	shortcut: string;
	icon: ReactNode;
};

function StepButton({ href, label, shortcut, icon }: StepButtonProps) {
	const router = useRouter();

	return (
		<Tooltip delay={300}>
			<Button isIconOnly size='sm' variant='outline' aria-label={label} isDisabled={!href} onPress={() => href && router.push(href, { scroll: false })}>
				{icon}
			</Button>
			<Tooltip.Content className='flex items-center gap-2'>
				{label} <Kbd>{shortcut}</Kbd>
			</Tooltip.Content>
		</Tooltip>
	);
}

type EventAlertProps = {
	detail: EventDetailData;
	status: string;
	canResume: boolean;
	resuming: boolean;
	onResume: () => void;
	onOutgoing: () => void;
};

/** The ongoing problem with this event, with the fix: held by a paused route, waiting for a target, retrying, or failed. */
function EventAlert({ detail, status, canResume, resuming, onResume, onOutgoing }: EventAlertProps) {
	const destination = detail.destination;
	const openDestination = destination ? { label: "Open destination", href: `/projects/${detail.projectId}/targets` } : undefined;
	const until = detail.givesUpAt ? `until ${formatDateTime(detail.givesUpAt)}` : "";

	if (status === "held") return <ProblemAlert status='warning' title={`${detail.endpointName} is paused`} cause='This event is sent when delivery resumes.' action={canResume ? { label: resuming ? "Resuming…" : "Resume delivery", onPress: onResume } : undefined} />;

	if (status === "waiting") return <ProblemAlert status='warning' title='Waiting for a target' cause={[`No target${destination ? ` of ${destination.name}` : ""} can take it yet. It's sent as soon as one can`, until ? `, ${until}.` : "."].join("")} action={openDestination} />;

	if (status === "retry_wait") {
		const next = nextTryText(detail.nextAttemptAt);
		const latest = latestRunAttempts(detail)[0];

		return <ProblemAlert status='warning' title={latest ? `Retrying: ${attemptResult(latest)}${latest.target_name ? ` from ${latest.target_name}` : ""}` : "Retrying"} cause={[next ? next.charAt(0).toUpperCase() + next.slice(1) : "", until ? `keeps trying ${until}` : "", "fix the target and it delivers on its own"].filter(Boolean).join(" · ")} action={{ label: "View attempts", onPress: onOutgoing }} secondary={openDestination} />;
	}

	if (status === "delivery_failed" || status === "failed" || status === "partial") {
		const latest = latestRunAttempts(detail)[0];
		const reason = deliveryFailureOf(detail);

		// Given up before anything was sent: say why instead of showing an attempt.
		if (!latest && reason) return <ProblemAlert status='danger' title={failureReasonLabel(reason)} cause={failureReasonHint(reason, destination?.name)} action={openDestination} />;
		const hint = latest ? attemptHint(latest, latest.target_name ?? destination?.name ?? "the target") : "";

		return <ProblemAlert status='danger' title={latest ? `Delivery failed: ${attemptResult(latest)}${latest.target_name ? ` from ${latest.target_name}` : ""}` : "Delivery failed"} cause={[hint, "Fix the cause, then replay the event."].filter(Boolean).join(" ")} action={{ label: "View attempts", onPress: onOutgoing }} secondary={openDestination} />;
	}

	return null;
}

/* ------------------------------------------------------------------ Ingress */

/** Where the deciding filter lives, as a link to the Request protection page that holds it. */
function protectionScopeLabel(type: string) {
	if (type === "endpoint") return "Set in this route's request protection";

	return `Set in the ${type}'s request protection`;
}

function protectionHref(scope: { type: string; id: string }, detail: { projectId: string; endpointId: string }) {
	if (scope.type === "endpoint") return `/projects/${detail.projectId}/routes/${detail.endpointId}/protection`;
	if (scope.type === "project") return `/projects/${scope.id}/protection`;
	if (scope.type === "workspace") return `/workspaces/${scope.id}/protection`;

	return `/organizations/${scope.id}/protection`;
}

function protectionTitle(kind: string) {
	if (kind === "rate_limit") return "Rate limit exceeded";
	if (kind === "work_limit") return "Protection evaluation limit";

	return "Blocked by request filter";
}

type IngressPanelProps = {
	detail: EventDetailData;
	payload: EventPayload | null;
	canReadPayload: boolean;
	curl: string;
	onCopy: (text: string, title: string) => Promise<void>;
};

/** What the scripts of one request or attempt used; nothing for a route without a script. */
function computeFacts(entry: ComputeEntry | undefined) {
	if (!entry) return [];

	return [
		{ label: "CPU time", value: formatElapsed(entry.cpuMs) },
		{ label: "Memory time", value: formatMemoryTime(entry.memoryMibMs) },
		{ label: "Script runtime", value: formatElapsed(entry.wallMs) },
		{ label: "Executor", value: entry.executor === "built-in" ? "Built-in" : entry.executor },
	];
}

function IngressPanel({ detail, payload, canReadPayload, curl, onCopy }: IngressPanelProps) {
	const [view, setView] = useState<"body" | "headers" | "accepted">("body");

	const original = payload ? decode(payload.originalBody) : "";
	const accepted = payload ? decode(payload.acceptedBody) : "";
	const changed = detail.ingressOutcome === "accept" && accepted !== original;
	const headerCount = payload ? Object.keys(payload.headers).length : 0;

	const views = (
		<Tabs selectedKey={view} onSelectionChange={(key) => setView(String(key) as typeof view)} variant='secondary'>
			<Tabs.ListContainer>
				<Tabs.List aria-label='Request parts'>
					<Tabs.Tab id='body'>
						Body
						<Tabs.Indicator />
					</Tabs.Tab>
					<Tabs.Tab id='headers'>
						Headers <span className='text-muted ml-1 tabular-nums'>{formatNumber(headerCount)}</span>
						<Tabs.Indicator />
					</Tabs.Tab>
					{changed && (
						<Tabs.Tab id='accepted'>
							Accepted body
							<Tabs.Indicator />
						</Tabs.Tab>
					)}
				</Tabs.List>
			</Tabs.ListContainer>
		</Tabs>
	);

	const protection = detail.protection;

	return (
		<BentoGrid>
			<BentoGrid.Item span={8}>
				<Card className='min-w-0'>
					<Card.Content className='flex min-w-0 flex-col gap-3'>
						{protection && (
							<section aria-label='Request protection result' className='bg-warning-soft flex flex-col gap-0.5 rounded-xl p-3 text-sm'>
								<p className='font-semibold'>{protectionTitle(protection.kind)}</p>
								<p>{protection.kind === "work_limit" ? "The request needs less costly regex conditions." : (protection.rule?.name ?? "Default block action")}</p>
								<Link href={protectionHref(protection.scope, detail)} className='text-muted hover:underline'>
									{protectionScopeLabel(protection.scope.type)}
								</Link>
							</section>
						)}
						{payload ? (
							<>
								{view === "headers" ? (
									<HeadersTable headers={payload.headers} label='Request headers' toolbar={views} />
								) : view === "accepted" && changed ? (
									<BodyViewer value={accepted} label='Accepted event body' contentType={payload.contentType ?? detail.contentType} fileName={`event-${detail.id.slice(0, 8)}-accepted.${extensionFor(payload.contentType ?? detail.contentType)}`} toolbar={views} />
								) : (
									<BodyViewer value={original} label='Original request body' contentType={payload.contentType ?? detail.contentType} fileName={`event-${detail.id.slice(0, 8)}.${extensionFor(payload.contentType ?? detail.contentType)}`} toolbar={views} />
								)}
							</>
						) : (
							<p className='text-muted py-8 text-center text-sm'>{canReadPayload ? "The request body isn't available." : "You can't view request bodies in this project."}</p>
						)}
					</Card.Content>
				</Card>
			</BentoGrid.Item>
			<BentoGrid.Item span={4}>
				<Card className='min-w-0'>
					<Card.Content className='flex min-w-0 flex-col gap-4'>
						<CardTitle>Request</CardTitle>
						<Facts
							items={[
								{ label: "Outcome", value: <StatusChip domain='event' status={detail.ingressOutcome} /> },
								{ label: "To sender", value: detail.responseStatus ? `HTTP ${detail.responseStatus}` : "—" },
								{ label: "Method", value: detail.method },
								{ label: "Content type", value: <span className='truncate'>{detail.contentType || "—"}</span> },
								{ label: "Size", value: formatBytes(detail.bodyBytes) },
								{ label: "Protection", value: protection ? <span className='text-warning truncate'>{protectionTitle(protection.kind)}</span> : "Allowed" },
								{
									label: "Route",
									value: (
										<Link href={`/projects/${detail.projectId}/routes/${detail.endpointId}`} className='truncate hover:underline'>
											{detail.endpointName}
										</Link>
									),
								},
								{ label: "Received", value: <RelativeTime value={detail.receivedAt} absolute seconds /> },
								...computeFacts(detail.compute?.find((entry) => entry.source === "ingress")),
							]}
						/>
						{curl && (
							<Button variant='secondary' size='sm' className='mt-auto self-start' onPress={() => void onCopy(curl, "cURL command copied")}>
								<IconCode size={16} aria-hidden='true' />
								Copy as cURL
							</Button>
						)}
					</Card.Content>
				</Card>
			</BentoGrid.Item>
		</BentoGrid>
	);
}

/* --------------------------------------------------------------- Processing */

function ProcessingPanel({ detail, versionOf, activeId }: { detail: EventDetailData; versionOf: (id: string) => string | undefined; activeId?: string }) {
	const [key, setKey] = useState("");

	const runs = detail.processingAttempts ?? [];

	const keyOf = (item: (typeof runs)[number]) => item.execution_id + ":" + item.attempt_number;

	const selected = runs.find((item) => keyOf(item) === key) ?? runs[0];
	const execution = detail.executions.find((item) => item.id === selected?.execution_id);
	const executions = detail.executions;

	if (!executions.length) return <p className='text-muted py-8 text-center text-sm'>This request didn&apos;t get past the answer.</p>;
	if (detail.processingScripted === false && !runs.length) return <p className='text-muted py-8 text-center text-sm'>Nothing in the flow changes the request, so it is delivered as received.</p>;

	return (
		<BentoGrid>
			<BentoGrid.Item span={6}>
				<Card className='min-w-0'>
					<Card.Content className='flex min-w-0 flex-col gap-4'>
						<CardTitle
							actions={
								runs.length > 1 && (
									<Select variant='secondary' aria-label='Processing attempt' value={selected ? keyOf(selected) : null} onChange={(value) => setKey(String(value))} className='w-44'>
										<Label className='sr-only'>Processing attempt</Label>
										<Select.Trigger>
											<Select.Value>{selected && `Attempt ${selected.attempt_number}`}</Select.Value>
											<Select.Indicator />
										</Select.Trigger>
										<Select.Popover>
											<ListBox>
												{runs.map((item) => (
													<ListBox.Item key={keyOf(item)} id={keyOf(item)} textValue={`Attempt ${item.attempt_number}`}>
														<span className='flex min-w-0 flex-col'>
															<span>Attempt {item.attempt_number}</span>
															<span className='text-muted text-xs'>{formatDateTime(item.started_at, { seconds: true })}</span>
														</span>
														<StatusChip domain='run' status={item.state} />
														<ListBox.ItemIndicator />
													</ListBox.Item>
												))}
											</ListBox>
										</Select.Popover>
									</Select>
								)
							}
						>
							{selected ? `Attempt ${selected.attempt_number}` : "Run"}
						</CardTitle>
						{selected ? (
							<section aria-label='Selected processing attempt' className='flex min-w-0 flex-col gap-4'>
								<Facts
									items={[
										{ label: "Status", value: <StatusChip domain='run' status={selected.state} /> },
										{
											label: "Version",
											value: (
												<>
													<span>{(execution && versionOf(execution.publication_id)) ?? "—"}</span>
													{execution?.publication_id === activeId && (
														<Chip size='sm' color='success' variant='soft'>
															Active
														</Chip>
													)}
													{execution?.publication_id === detail.publicationId && (
														<Chip size='sm' variant='soft'>
															Original
														</Chip>
													)}
												</>
											),
										},
										{ label: "Started", value: formatDateTime(selected.started_at, { seconds: true }) },
										{ label: "Duration", value: selected.ended_at ? formatElapsed(new Date(selected.ended_at).getTime() - new Date(selected.started_at).getTime()) : "Still running" },
										...computeFacts(detail.compute?.find((entry) => entry.source === "processing" && entry.executionId === selected.execution_id && entry.attempt === selected.attempt_number)),
										...(execution ? [{ label: "Execution ID", value: <CopyableValue value={execution.id} label='Execution ID' tail={8} /> }] : []),
									]}
								/>
								{selected.result?.reason &&
									(isFailureCode(selected.result.reason) ? (
										<p className='bg-surface-secondary rounded-xl p-3 text-sm' title={selected.result.reason}>
											{failureReasonLabel(selected.result.reason)}
										</p>
									) : (
										<p className='bg-surface-secondary rounded-xl p-3 font-mono text-xs break-words whitespace-pre-wrap'>{selected.result.reason}</p>
									))}
							</section>
						) : (
							<p className='text-muted text-sm'>Waiting to run.</p>
						)}
					</Card.Content>
				</Card>
			</BentoGrid.Item>
			<BentoGrid.Item span={6}>
				<Card className='min-w-0'>
					<Card.Content className='flex min-w-0 flex-col gap-3'>
						<CardTitle>Runs {formatNumber(executions.length)}</CardTitle>
						<ul aria-label='Runs' className='flex min-w-0 flex-col gap-2'>
							{[...executions].reverse().map((item, index) => (
								<li key={item.id} className='border-border flex min-w-0 flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm'>
									<span className='font-medium'>Run {formatNumber(index + 1)}</span>
									<StatusChip domain='run' status={item.state} />
									{item.role === "copy" && (
										<Chip size='sm' variant='soft'>
											Copy
										</Chip>
									)}
									{item.replay_of_id && (
										<Chip size='sm' variant='soft'>
											Replay
										</Chip>
									)}
									<span className='text-muted ml-auto flex items-center gap-2 text-xs'>
										{versionOf(item.publication_id)}
										<span>{pluralize(item.attempt_number, "try", "tries")}</span>
										<RelativeTime value={item.created_at} />
									</span>
								</li>
							))}
						</ul>
					</Card.Content>
				</Card>
			</BentoGrid.Item>
		</BentoGrid>
	);
}

/* ----------------------------------------------------------------- Outgoing */

type NumberedAttempt = Attempt & { number: number };

type AttemptGroup = { key: string; attempts: NumberedAttempt[]; outcome: ReturnType<typeof attemptOutcome> };

function groupAttempts(attempts: NumberedAttempt[]): AttemptGroup[] {
	const groups: AttemptGroup[] = [];

	for (const attempt of attempts) {
		const signature = [attempt.target_name ?? attempt.operation_id, attempt.role, attempt.status_code, attempt.network_error].join("|");
		const last = groups[groups.length - 1];

		if (last && last.key.split("#")[0] === signature && attemptOutcome(attempt) !== "pending") last.attempts.push(attempt);
		else groups.push({ key: signature + "#" + attempt.number, attempts: [attempt], outcome: attemptOutcome(attempt) });
	}

	return groups;
}

const outcomeBar = { delivered: "bg-success", failed: "bg-danger", pending: "bg-warning" } as const;

const targetHref = (projectId: string, targetId?: string | null) => `/projects/${projectId}/targets${targetId ? `?target=${targetId}` : ""}`;

/** The run an attempt belongs to: "Run 2 · Replay · 04:46", or "Copy" for a best-effort copy. */
function runLabels(detail: EventDetailData) {
	const chronological = [...detail.executions].reverse();
	const labels = new Map<string, string>();
	let run = 0;

	for (const execution of chronological) {
		if (execution.role === "copy") {
			labels.set(execution.id, "Copy");
			continue;
		}

		run++;
		labels.set(execution.id, [`Run ${formatNumber(run)}`, execution.replay_of_id ? "Replay" : "", formatRelative(execution.created_at)].filter(Boolean).join(" · "));
	}

	return labels;
}

type OutgoingPanelProps = {
	detail: EventDetailData;
	revision: number;
	selectedId: string | null;
	onSelect: (id: string | null) => void;
};

function OutgoingPanel({ detail, revision, selectedId, onSelect: setSelectedId }: OutgoingPanelProps) {
	const [filter, setFilter] = useState<"all" | "failed" | "delivered">("all");
	const [attempt, setAttempt] = useState<AttemptDetail | null>(null);
	const [view, setView] = useState<"response" | "request">("response");

	const ordered = useMemo<NumberedAttempt[]>(() => [...detail.attempts].reverse().map((item, index) => ({ ...item, number: index + 1 })), [detail.attempts]);

	const labels = useMemo(() => runLabels(detail), [detail]);

	const runCount = new Set(ordered.map((item) => item.execution_id)).size;

	const failedCount = ordered.filter((item) => attemptOutcome(item) === "failed").length;
	const deliveredCount = ordered.filter((item) => attemptOutcome(item) === "delivered").length;
	// Open on the newest attempt of the latest run, so a replay's result is what the page shows first.
	const selected =
		ordered.find((item) => item.id === selectedId) ??
		latestRunAttempts(detail)
			.map((item) => ordered.find((candidate) => candidate.id === item.id))
			.find(Boolean) ??
		ordered[ordered.length - 1];
	const latestTargets = detail.deliveryTargets?.filter((target) => target.execution_id === primaryExecutions(detail)[0]?.id) ?? [];

	const selectedAttemptId = selected?.id;

	useEffect(() => {
		if (!selectedAttemptId) return;
		let active = true;

		api<AttemptDetail>("/delivery-attempts/" + selectedAttemptId).then(
			(value) => active && setAttempt(value),
			() => active && setAttempt(null),
		);

		return () => {
			active = false;
		};
	}, [selectedAttemptId, revision]);

	// Sections per run (only labelled when the event ran more than once), each with its repeated results grouped.
	const sections = useMemo(() => {
		const visible = ordered.filter((item) => filter === "all" || attemptOutcome(item) === filter);
		const byRun: { executionId: string; attempts: NumberedAttempt[] }[] = [];

		for (const item of visible) {
			const last = byRun[byRun.length - 1];
			if (last && last.executionId === item.execution_id) last.attempts.push(item);
			else byRun.push({ executionId: item.execution_id, attempts: [item] });
		}

		return byRun.map((section) => ({ ...section, groups: groupAttempts(section.attempts) }));
	}, [ordered, filter]);

	const index = selected ? ordered.indexOf(selected) : -1;
	const loaded = attempt && attempt.id === selected?.id ? attempt : null;
	const outcome = selected ? attemptOutcome(selected) : "pending";
	const targetName = selected?.target_name ?? detail.destination?.name ?? "the target";
	const hint = selected && outcome === "failed" ? attemptHint(selected, targetName) : "";
	const result = selected ? httpStatusOf(selected.status_code, selected.network_error) : null;

	return (
		<div className='flex min-w-0 flex-col gap-4'>
			{(detail.routing || latestTargets.length > 0 || (detail.copies?.length ?? 0) > 0) && (
				<Card className='min-w-0'>
					<Card.Content className='flex min-w-0 flex-col gap-3'>
						<section aria-label='Routing decision' className='flex min-w-0 flex-col gap-3'>
							<div className='flex min-w-0 flex-wrap items-center gap-2 text-sm'>
								<span className='font-semibold'>Routing</span>
								{detail.routing && <span className='text-muted min-w-0'>{routingSummary(detail.routing, ordered.length > 0)}</span>}
							</div>
							{latestTargets.length > 0 && (
								<ol aria-label='Targets' className='flex min-w-0 flex-wrap items-center gap-2'>
									{latestTargets.map((target, position) => (
										<li key={target.target_id} className='border-border flex min-w-0 items-center gap-2 rounded-full border py-1 pr-1 pl-2 text-sm'>
											<span className='bg-default flex size-5 shrink-0 items-center justify-center rounded-full text-xs tabular-nums'>{position + 1}</span>
											{target.target_kind === "crane" ? <IconTerminal2 size={16} aria-label='Crane' /> : <IconWorld size={16} aria-label='HTTP' />}
											<Link href={targetHref(detail.projectId, target.target_id)} className='max-w-48 truncate hover:underline'>
												{target.target_name}
											</Link>
											<StatusChip domain='event' status={detail.routePaused && target.state !== "delivered" && target.state !== "failed" ? "held" : target.state === "retry_wait" ? "retry_wait_target" : target.state} />
											<span className='text-muted pr-1 text-xs'>{pluralize(target.attempts, "attempt")}</span>
										</li>
									))}
								</ol>
							)}
							{detail.copies && detail.copies.length > 0 && (
								<ul aria-label='Copies' className='flex min-w-0 flex-wrap gap-2'>
									{detail.copies.map((copy) => (
										<li key={copy.executionId} className='border-border flex min-w-0 items-center gap-2 rounded-full border py-1 pr-1 pl-2 text-sm'>
											<Chip size='sm' variant='soft'>
												Copy
											</Chip>
											<span className='max-w-48 truncate'>{copy.target?.name ?? "Unknown target"}</span>
											<StatusChip domain='run' status={copy.state} />
										</li>
									))}
								</ul>
							)}
						</section>
					</Card.Content>
				</Card>
			)}

			{ordered.length === 0 ? (
				<p className='text-muted py-8 text-center text-sm'>{deliveryFailureOf(detail) ? `Nothing was sent. ${failureReasonLabel(deliveryFailureOf(detail)!)}.` : "Nothing has been sent yet."}</p>
			) : (
				<BentoGrid>
					<BentoGrid.Item span={7}>
						<Card className='min-w-0'>
							<Card.Content className='flex min-w-0 flex-col gap-3'>
								<CardTitle
									actions={
										<Tabs selectedKey={filter} onSelectionChange={(key) => setFilter(String(key) as typeof filter)} variant='secondary'>
											<Tabs.ListContainer>
												<Tabs.List aria-label='Attempt filter'>
													{(
														[
															["all", "All", ordered.length],
															["failed", "Failed", failedCount],
															["delivered", "Delivered", deliveredCount],
														] as const
													).map(([id, label, count]) => (
														<Tabs.Tab key={id} id={id}>
															{label} <span className='text-muted ml-1 tabular-nums'>{formatNumber(count)}</span>
															<Tabs.Indicator />
														</Tabs.Tab>
													))}
												</Tabs.List>
											</Tabs.ListContainer>
										</Tabs>
									}
								>
									Attempts {formatNumber(ordered.length)}
								</CardTitle>

								<div aria-hidden='true' className='flex h-6 min-w-0 items-end gap-px'>
									{ordered.map((item) => (
										<span key={item.id} title={`#${item.number} · ${attemptResult(item)} · ${formatTime(item.started_at, { seconds: true })}`} className={cn("h-full min-w-px flex-1 rounded-[1px]", outcomeBar[attemptOutcome(item)], item.id === selected?.id ? "opacity-100" : "opacity-60")} />
									))}
								</div>
								<div className='text-muted flex justify-between text-xs'>
									<span>{formatTime(ordered[0].started_at, { seconds: true })}</span>
									<span>{formatTime(ordered[ordered.length - 1].started_at, { seconds: true })}</span>
								</div>

								<ul aria-label='Delivery attempts' className='flex min-w-0 flex-col gap-1'>
									{sections.map((section) => (
										<li key={section.executionId + section.attempts[0].id} className='flex min-w-0 flex-col gap-1'>
											{runCount > 1 && <span className='text-muted px-3 pt-2 text-xs font-medium'>{labels.get(section.executionId) ?? "Run"}</span>}
											<ul className='flex min-w-0 flex-col gap-1'>
												{section.groups.map((group) => (
													<AttemptGroupRow key={group.key} group={group} selectedId={selected?.id} onSelect={setSelectedId} />
												))}
											</ul>
										</li>
									))}
									{sections.length === 0 && <li className='text-muted py-4 text-center text-sm'>No attempts match.</li>}
								</ul>
							</Card.Content>
						</Card>
					</BentoGrid.Item>
					<BentoGrid.Item span={5}>
						<Card className='min-w-0'>
							<Card.Content className='flex min-w-0 flex-col gap-4'>
								{selected && result && (
									<section aria-label='Selected delivery attempt' className='flex min-w-0 flex-col gap-4'>
										<CardTitle
											actions={
												<div className='flex items-center gap-1'>
													<Button isIconOnly size='sm' variant='outline' aria-label='Previous attempt' isDisabled={index <= 0} onPress={() => setSelectedId(ordered[index - 1]?.id ?? null)}>
														<IconChevronLeft size={16} aria-hidden='true' />
													</Button>
													<Button isIconOnly size='sm' variant='outline' aria-label='Next attempt' isDisabled={index >= ordered.length - 1} onPress={() => setSelectedId(ordered[index + 1]?.id ?? null)}>
														<IconChevronRight size={16} aria-hidden='true' />
													</Button>
												</div>
											}
										>
											Attempt {formatNumber(selected.number)}
											{runCount > 1 && <span className='text-muted ml-2 text-sm font-normal'>{labels.get(selected.execution_id)?.split(" · ").slice(0, 2).join(" · ")}</span>}
										</CardTitle>
										<Facts
											items={[
												{
													label: "Response",
													value: (
														<>
															{selected.network_error ? (
																<Tooltip delay={300}>
																	<Tooltip.Trigger aria-label={`${attemptResult(selected)}: ${selected.network_error}`}>
																		<StatusChip domain='http' status={result.key} label={attemptResult(selected)} />
																	</Tooltip.Trigger>
																	<Tooltip.Content className='font-mono text-xs'>{selected.network_error}</Tooltip.Content>
																</Tooltip>
															) : (
																<StatusChip domain='http' status={result.key} label={result.label} />
															)}
															{selected.duration_ms !== null && <span className='text-muted'>in {formatElapsed(selected.duration_ms)}</span>}
														</>
													),
												},
												{
													label: "Target",
													value: (
														<span className='flex min-w-0 items-center gap-1.5'>
															{selected.target_kind === "crane" ? <IconTerminal2 size={16} aria-label='Crane' /> : selected.target_kind === "http" ? <IconWorld size={16} aria-label='HTTP' /> : null}
															<Link href={targetHref(detail.projectId, loaded?.targetId)} className='truncate hover:underline'>
																{selected.target_name ?? detail.destination?.name ?? "Destination"}
															</Link>
															{selected.role === "copy" && (
																<Chip size='sm' variant='soft'>
																	Copy
																</Chip>
															)}
														</span>
													),
												},
												...(loaded?.url ? [{ label: "URL", value: <CopyableValue value={loaded.url} label='Target URL' tail={14} /> }] : []),
												{ label: "Sent", value: formatDateTime(selected.started_at, { seconds: true }) },
												{ label: "Attempt ID", value: <CopyableValue value={selected.id} label='Attempt ID' tail={8} /> },
											]}
										/>
										{hint && (
											<div className='bg-surface-secondary flex min-w-0 flex-col gap-2 rounded-xl p-3 text-sm'>
												<p>{hint}</p>
												<Link href={targetHref(detail.projectId, loaded?.targetId)} className='button button--sm button--secondary self-start'>
													<IconPencil size={16} aria-hidden='true' />
													Edit target
												</Link>
											</div>
										)}
										{!loaded ? <LoadingState label='Loading response…' /> : loaded.responseBody === undefined ? <p className='text-muted text-sm'>You can&apos;t view request and response bodies in this project.</p> : <AttemptExchange attempt={loaded} number={selected.number} noResponse={!selected.status_code && Boolean(selected.network_error) ? `No response: ${attemptResult(selected).toLowerCase()}.` : ""} view={view} onViewChange={setView} />}
									</section>
								)}
							</Card.Content>
						</Card>
					</BentoGrid.Item>
				</BentoGrid>
			)}
		</div>
	);
}

type AttemptExchangeProps = {
	attempt: AttemptDetail;
	number: number;
	/** Shown instead of an empty body when the target never answered. */
	noResponse: string;
	view: "response" | "request";
	onViewChange: (view: "response" | "request") => void;
};

/** Response and Request of one attempt, side by side as tabs. */
function AttemptExchange({ attempt, number, noResponse, view, onViewChange }: AttemptExchangeProps) {
	const tabs = (
		<Tabs selectedKey={view} onSelectionChange={(key) => onViewChange(String(key) as "response" | "request")} variant='secondary'>
			<Tabs.ListContainer>
				<Tabs.List aria-label='Attempt parts'>
					<Tabs.Tab id='response'>
						Response
						<Tabs.Indicator />
					</Tabs.Tab>
					<Tabs.Tab id='request'>
						Request
						<Tabs.Indicator />
					</Tabs.Tab>
				</Tabs.List>
			</Tabs.ListContainer>
		</Tabs>
	);

	if (view === "request" && attempt.request) {
		const request = attempt.request;

		return (
			<div className='flex min-w-0 flex-col gap-3'>
				{tabs}
				<p className='flex min-w-0 items-center gap-2 text-sm'>
					<span className='font-mono text-xs font-semibold'>{request.method}</span>
					{attempt.url ? <CopyableValue value={attempt.url} label='Target URL' tail={14} /> : <span className='text-muted'>Sent through the Crane</span>}
				</p>
				<HeadersTable headers={request.headers} label='Delivery request headers' />
				<p className='text-muted text-xs'>Headers set on the target, such as credentials, are added too and aren&apos;t shown.</p>
				<BodyViewer value={decode(request.body)} label='Delivery request body' contentType={request.contentType ?? undefined} fileName={`attempt-${number}-request.${extensionFor(request.contentType)}`} toolbar={<span className='text-sm font-medium'>Body</span>} />
			</div>
		);
	}

	return (
		<div className='flex min-w-0 flex-col gap-3'>
			{tabs}
			{noResponse ? <p className='bg-surface-secondary text-muted rounded-xl px-4 py-3 text-sm'>{noResponse}</p> : <BodyViewer value={attempt.responseBody ? decode(attempt.responseBody) : ""} label='Delivery response body' fileName={`attempt-${number}-response.txt`} toolbar={<span className='text-sm font-medium'>Body</span>} />}
		</div>
	);
}

type AttemptRowProps = {
	attempt: NumberedAttempt;
	selected: boolean;
	onSelect: (id: string) => void;
	extra?: ReactNode;
};

function AttemptRow({ attempt, selected, onSelect, extra }: AttemptRowProps) {
	const outcome = attemptOutcome(attempt);

	return (
		<button type='button' aria-pressed={selected} onClick={() => onSelect(attempt.id)} className={cn("hover:bg-default flex min-h-10 w-full min-w-0 items-center gap-3 rounded-xl px-3 py-1.5 text-left text-sm transition-colors", selected && "bg-accent-soft hover:bg-accent-soft")}>
			<span className={cn("size-2 shrink-0 rounded-full", outcomeBar[outcome])} aria-hidden='true' />
			<span className='w-12 shrink-0 tabular-nums max-sm:w-10'>#{formatNumber(attempt.number)}</span>
			<span className={cn("min-w-0 truncate font-medium sm:shrink-0", outcome === "failed" && "text-danger", outcome === "delivered" && "text-success")}>{attemptResult(attempt)}</span>
			<span className='text-muted min-w-0 flex-1 truncate max-sm:hidden'>{extra ?? attempt.target_name ?? ""}</span>
			<span className='text-muted ml-auto shrink-0 text-xs tabular-nums'>{formatTime(attempt.started_at, { seconds: true })}</span>
		</button>
	);
}

function AttemptGroupRow({ group, selectedId, onSelect }: { group: AttemptGroup; selectedId?: string; onSelect: (id: string) => void }) {
	const containsSelected = group.attempts.some((item) => item.id === selectedId);
	// Opens once on the selected attempt; after that only the header toggles it.
	const [expanded, setExpanded] = useState(containsSelected);
	const [showAll, setShowAll] = useState(false);

	const first = group.attempts[0];
	const last = group.attempts[group.attempts.length - 1];

	if (group.attempts.length === 1)
		return (
			<li>
				<AttemptRow attempt={first} selected={first.id === selectedId} onSelect={onSelect} />
			</li>
		);

	const newestFirst = [...group.attempts].reverse();
	const selectedHidden = containsSelected && !newestFirst.slice(0, 3).some((item) => item.id === selectedId);
	const shown = showAll || selectedHidden ? newestFirst : newestFirst.slice(0, 3);
	const hidden = newestFirst.length - shown.length;

	return (
		<li className='flex min-w-0 flex-col'>
			<button type='button' aria-expanded={expanded} onClick={() => setExpanded((value) => !value)} className={cn("hover:bg-default flex min-h-10 w-full min-w-0 items-center gap-3 rounded-xl px-3 py-1.5 text-left text-sm transition-colors")}>
				<span className={cn("size-2 shrink-0 rounded-full", outcomeBar[group.outcome])} aria-hidden='true' />
				<span className='shrink-0 tabular-nums'>
					#{formatNumber(first.number)}–{formatNumber(last.number)}
				</span>
				<span className={cn("flex min-w-0 gap-1 font-medium sm:shrink-0", group.outcome === "failed" && "text-danger", group.outcome === "delivered" && "text-success")}>
					<span className='min-w-0 truncate'>{attemptResult(first)}</span>
					<span className='shrink-0'>×{formatNumber(group.attempts.length)}</span>
				</span>
				<span className='text-muted min-w-0 flex-1 truncate max-sm:hidden'>{first.target_name ?? ""}</span>
				<span className='text-muted shrink-0 text-xs tabular-nums max-sm:hidden'>
					{formatTime(first.started_at)}–{formatTime(last.started_at)}
				</span>
				<IconChevronDown size={16} aria-hidden='true' className={cn("text-muted ml-auto shrink-0 transition-transform", expanded && "rotate-180")} />
			</button>
			{expanded && (
				<ul className='border-border ml-4 flex min-w-0 flex-col gap-0.5 border-l pl-2'>
					{shown.map((item) => (
						<li key={item.id}>
							<AttemptRow attempt={item} selected={item.id === selectedId} onSelect={onSelect} />
						</li>
					))}
					{hidden > 0 && (
						<li>
							<Button size='sm' variant='ghost' onPress={() => setShowAll(true)}>
								Show {pluralize(hidden, "earlier attempt")}
							</Button>
						</li>
					)}
				</ul>
			)}
		</li>
	);
}
