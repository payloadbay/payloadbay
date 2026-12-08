"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Card, Chip, Kbd, Label, ListBox, Select, Tabs, Tooltip } from "@heroui/react";
import { IconArrowLeft, IconArrowsSplit, IconBolt, IconChevronDown, IconChevronLeft, IconChevronRight, IconChevronUp, IconCode, IconDownload, IconLink, IconRefresh, IconRoute, IconTerminal2, IconWebhook, IconWorld } from "@tabler/icons-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { formatBytes, formatDateTime, formatElapsed, formatNumber, formatTime, pluralize } from "@lib/format";
import { routingSummary } from "@lib/routing";
import { cn } from "@lib/cn";
import { useDashboard } from "@components/shell/dashboard-context";
import { BentoGrid } from "@components/ui/bento-grid";
import { CopyableValue } from "@components/ui/copyable-value";
import { ErrorState, ListSkeleton, LoadingState, NoAccessState } from "@components/ui/page-state";
import { RelativeTime } from "@components/ui/relative-time";
import { RowMenu } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import { BodyViewer } from "@components/events/body-viewer";
import { EventReplayDialog } from "@components/events/event-replay";
import { attemptOutcome, attemptResult, attentionStage, curlCommand, decode, ingressSummary, outgoingSummary, primaryExecutions, processingSummary, stageLabels, stages, type Attempt, type AttemptDetail, type EventDetailData, type EventPayload, type Publication, type Stage, type StageSummary } from "@components/events/event-model";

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
		<dl className='flex min-w-0 flex-col gap-3 text-sm'>
			{items.map((item) => (
				<div key={item.label} className='grid min-w-0 grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-3'>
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
	const [error, setError] = useState<{ status?: number; message: string } | null>(null);
	const [attemptRevision, setAttemptRevision] = useState(0);
	// Kept here because the Outgoing tab panel unmounts when another stage is shown.
	const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);
	const [replayOpen, setReplayOpen] = useState(false);
	const [retry, setRetry] = useState(0);

	const project = projects.find((item) => item.id === detail?.projectId);
	const canReadPayload = Boolean(project?.permissions.includes("payload.read"));
	const canReplay = detail?.ingressOutcome === "accept" && Boolean(project?.permissions.includes("events.replay"));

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
		api<{ ingressUrl?: string }>("/endpoints/" + endpointId).then(
			(route) => active && setIngressUrl(route.ingressUrl ?? ""),
			() => undefined,
		);

		return () => {
			active = false;
		};
	}, [endpointId]);

	// J / K step through the filtered list, like the log.
	useEffect(() => {
		function step(event: KeyboardEvent) {
			const target = event.target as HTMLElement | null;
			if (event.metaKey || event.ctrlKey || event.altKey || target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog']")) return;
			if (event.key === "j" && position?.olderHref) router.push(position.olderHref, { scroll: false });
			if (event.key === "k" && position?.newerHref) router.push(position.newerHref, { scroll: false });
		}

		window.addEventListener("keydown", step);

		return () => window.removeEventListener("keydown", step);
	}, [position, router]);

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
	const headline = summaries.outgoing?.status ?? summaries.processing?.status ?? detail.ingressOutcome;
	const headlineDomain = summaries.outgoing ? "event" : summaries.processing ? "run" : "event";
	const shareUrl = typeof window === "undefined" ? "" : `${window.location.origin}/events/${detail.id}`;
	const body = payload ? decode(payload.originalBody) : "";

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
		link.download = `event-${detail?.id.slice(0, 8)}.txt`;
		link.click();
		URL.revokeObjectURL(url);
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
						<StatusChip domain={headlineDomain} status={headline} />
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
								id: "curl",
								label: "Copy as cURL",
								icon: <IconTerminal2 />,
								isDisabled: !curl,
								description: curl ? undefined : "Needs the route URL and body",
								onAction: () => void copyText(curl, "cURL command copied"),
							},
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
					<IngressPanel detail={detail} payload={payload} canReadPayload={canReadPayload} ingressUrl={ingressUrl} curl={curl} onCopy={copyText} />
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
						notify.done("Replay queued", { description: `Run ${formatNumber(run)}`, action: { label: "View", onPress: () => onStageChange("processing") } });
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

/* ------------------------------------------------------------------ Ingress */

function protectionTitle(kind: string) {
	if (kind === "rate_limit") return "Rate limit exceeded";
	if (kind === "work_limit") return "Protection evaluation limit";

	return "Blocked by request filter";
}

type IngressPanelProps = {
	detail: EventDetailData;
	payload: EventPayload | null;
	canReadPayload: boolean;
	ingressUrl: string;
	curl: string;
	onCopy: (text: string, title: string) => Promise<void>;
};

function IngressPanel({ detail, payload, canReadPayload, ingressUrl, curl, onCopy }: IngressPanelProps) {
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
								<p className='text-muted capitalize'>{protection.scope.type === "endpoint" ? "Route" : protection.scope.type} policy</p>
							</section>
						)}
						{payload ? (
							<>
								{view === "headers" ? (
									<BodyViewer value={JSON.stringify(payload.headers, null, 2)} label='Request headers' contentType='application/json' fileName={`event-${detail.id.slice(0, 8)}-headers.json`} toolbar={views} />
								) : view === "accepted" && changed ? (
									<BodyViewer value={accepted} label='Accepted event body' contentType={payload.contentType ?? detail.contentType} fileName={`event-${detail.id.slice(0, 8)}-accepted.txt`} toolbar={views} />
								) : (
									<BodyViewer value={original} label='Original request body' contentType={payload.contentType ?? detail.contentType} fileName={`event-${detail.id.slice(0, 8)}.txt`} toolbar={views} />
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
								...(ingressUrl ? [{ label: "Route URL", value: <CopyableValue value={ingressUrl} label='Route URL' tail={10} /> }] : []),
								{ label: "Received", value: <RelativeTime value={detail.receivedAt} absolute seconds /> },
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

	if (!executions.length) return <p className='text-muted py-8 text-center text-sm'>This request didn&apos;t run a handler.</p>;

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
											label: "Script",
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
										...(execution ? [{ label: "Execution ID", value: <CopyableValue value={execution.id} label='Execution ID' tail={8} /> }] : []),
									]}
								/>
								{selected.result?.reason && <p className='bg-surface-secondary rounded-xl p-3 font-mono text-xs break-words whitespace-pre-wrap'>{selected.result.reason}</p>}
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

type AttemptGroup = { key: string; attempts: (Attempt & { number: number })[]; outcome: ReturnType<typeof attemptOutcome> };

function groupAttempts(attempts: Attempt[]): AttemptGroup[] {
	const chronological = [...attempts].reverse().map((attempt, index) => ({ ...attempt, number: index + 1 }));
	const groups: AttemptGroup[] = [];

	for (const attempt of chronological) {
		const signature = [attempt.target_name ?? attempt.operation_id, attempt.role, attempt.status_code, attempt.network_error].join("|");
		const last = groups[groups.length - 1];

		if (last && last.key.split("#")[0] === signature && attemptOutcome(attempt) !== "pending") last.attempts.push(attempt);
		else groups.push({ key: signature + "#" + attempt.number, attempts: [attempt], outcome: attemptOutcome(attempt) });
	}

	return groups;
}

const outcomeBar = { delivered: "bg-success", failed: "bg-danger", pending: "bg-warning" } as const;

type OutgoingPanelProps = {
	detail: EventDetailData;
	revision: number;
	selectedId: string | null;
	onSelect: (id: string | null) => void;
};

function OutgoingPanel({ detail, revision, selectedId, onSelect: setSelectedId }: OutgoingPanelProps) {
	const [filter, setFilter] = useState<"all" | "failed" | "delivered">("all");
	const [attempt, setAttempt] = useState<AttemptDetail | null>(null);

	const groups = useMemo(() => groupAttempts(detail.attempts), [detail.attempts]);

	const ordered = useMemo(() => groups.flatMap((group) => group.attempts), [groups]);

	const failedCount = ordered.filter((item) => attemptOutcome(item) === "failed").length;
	const deliveredCount = ordered.filter((item) => attemptOutcome(item) === "delivered").length;
	const selected = ordered.find((item) => item.id === selectedId) ?? ordered[ordered.length - 1];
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

	const visibleGroups = groups.filter((group) => filter === "all" || group.outcome === filter);
	const index = selected ? ordered.indexOf(selected) : -1;

	return (
		<div className='flex min-w-0 flex-col gap-4'>
			{(detail.routing || latestTargets.length > 0 || (detail.copies?.length ?? 0) > 0) && (
				<Card className='min-w-0'>
					<Card.Content className='flex min-w-0 flex-col gap-3'>
						<section aria-label='Routing decision' className='flex min-w-0 flex-col gap-3'>
							<div className='flex min-w-0 flex-wrap items-center gap-2 text-sm'>
								<span className='font-semibold'>Routing</span>
								{detail.routing && <span className='text-muted min-w-0'>{routingSummary(detail.routing)}</span>}
							</div>
							{latestTargets.length > 0 && (
								<ol aria-label='Targets' className='flex min-w-0 flex-wrap items-center gap-2'>
									{latestTargets.map((target, position) => (
										<li key={target.target_id} className='border-border flex min-w-0 items-center gap-2 rounded-full border py-1 pr-1 pl-2 text-sm'>
											<span className='bg-default flex size-5 shrink-0 items-center justify-center rounded-full text-xs tabular-nums'>{position + 1}</span>
											{target.target_kind === "runner" ? <IconTerminal2 size={16} aria-label='Runner' /> : <IconWorld size={16} aria-label='HTTP' />}
											<span className='max-w-48 truncate'>{target.target_name}</span>
											<StatusChip domain='event' status={target.state === "retry_wait" ? "retry_wait_target" : target.state} />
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
				<p className='text-muted py-8 text-center text-sm'>Nothing has been sent yet.</p>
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
									{visibleGroups.map((group) => (
										<AttemptGroupRow key={group.key} group={group} selectedId={selected?.id} onSelect={setSelectedId} />
									))}
									{visibleGroups.length === 0 && <li className='text-muted py-4 text-center text-sm'>No attempts match.</li>}
								</ul>
							</Card.Content>
						</Card>
					</BentoGrid.Item>
					<BentoGrid.Item span={5}>
						<Card className='min-w-0'>
							<Card.Content className='flex min-w-0 flex-col gap-4'>
								{selected && (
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
										</CardTitle>
										<Facts
											items={[
												{
													label: "Response",
													value: (
														<>
															<Chip size='sm' variant='soft' color={attemptOutcome(selected) === "delivered" ? "success" : attemptOutcome(selected) === "failed" ? "danger" : "default"}>
																{attemptResult(selected)}
															</Chip>
															{selected.duration_ms !== null && <span className='text-muted'>in {formatElapsed(selected.duration_ms)}</span>}
														</>
													),
												},
												{
													label: "Target",
													value: (
														<span className='flex min-w-0 items-center gap-1.5'>
															{selected.target_kind === "runner" ? <IconTerminal2 size={16} aria-label='Runner' /> : selected.target_kind === "http" ? <IconWorld size={16} aria-label='HTTP' /> : null}
															<span className='truncate'>{selected.target_name ?? "Destination"}</span>
															{selected.role === "copy" && (
																<Chip size='sm' variant='soft'>
																	Copy
																</Chip>
															)}
														</span>
													),
												},
												{ label: "Sent", value: formatDateTime(selected.started_at, { seconds: true }) },
												{ label: "Attempt ID", value: <CopyableValue value={selected.id} label='Attempt ID' tail={8} /> },
											]}
										/>
										{!attempt || attempt.id !== selected.id ? <LoadingState label='Loading response…' /> : attempt.responseBody !== undefined ? <BodyViewer value={attempt.responseBody ? decode(attempt.responseBody) : ""} label='Delivery response body' fileName={`attempt-${selected.number}-response.txt`} toolbar={<span className='text-sm font-medium'>Response body</span>} /> : <p className='text-muted text-sm'>You can&apos;t view response bodies in this project.</p>}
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

type AttemptRowProps = {
	attempt: Attempt & { number: number };
	selected: boolean;
	onSelect: (id: string) => void;
	extra?: ReactNode;
};

function AttemptRow({ attempt, selected, onSelect, extra }: AttemptRowProps) {
	const outcome = attemptOutcome(attempt);

	return (
		<button type='button' aria-pressed={selected} onClick={() => onSelect(attempt.id)} className={cn("hover:bg-default flex min-h-10 w-full min-w-0 items-center gap-3 rounded-xl px-3 py-1.5 text-left text-sm transition-colors", selected && "bg-accent-soft hover:bg-accent-soft")}>
			<span className={cn("size-2 shrink-0 rounded-full", outcomeBar[outcome])} aria-hidden='true' />
			<span className='w-12 shrink-0 tabular-nums'>#{formatNumber(attempt.number)}</span>
			<span className={cn("shrink-0 font-medium", outcome === "failed" && "text-danger", outcome === "delivered" && "text-success")}>{attemptResult(attempt)}</span>
			<span className='text-muted min-w-0 flex-1 truncate'>{extra ?? attempt.target_name ?? ""}</span>
			<span className='text-muted shrink-0 text-xs tabular-nums'>{formatTime(attempt.started_at, { seconds: true })}</span>
		</button>
	);
}

function AttemptGroupRow({ group, selectedId, onSelect }: { group: AttemptGroup; selectedId?: string; onSelect: (id: string) => void }) {
	const [expanded, setExpanded] = useState(false);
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
	const containsSelected = group.attempts.some((item) => item.id === selectedId);
	const selectedHidden = containsSelected && !newestFirst.slice(0, 3).some((item) => item.id === selectedId);
	const shown = showAll || selectedHidden ? newestFirst : newestFirst.slice(0, 3);
	const hidden = newestFirst.length - shown.length;

	return (
		<li className='flex min-w-0 flex-col'>
			<button type='button' aria-expanded={expanded || containsSelected} onClick={() => setExpanded((value) => !value)} className={cn("hover:bg-default flex min-h-10 w-full min-w-0 items-center gap-3 rounded-xl px-3 py-1.5 text-left text-sm transition-colors")}>
				<span className={cn("size-2 shrink-0 rounded-full", outcomeBar[group.outcome])} aria-hidden='true' />
				<span className='shrink-0 tabular-nums'>
					#{formatNumber(first.number)}–{formatNumber(last.number)}
				</span>
				<span className={cn("shrink-0 font-medium", group.outcome === "failed" && "text-danger", group.outcome === "delivered" && "text-success")}>
					{attemptResult(first)} ×{formatNumber(group.attempts.length)}
				</span>
				<span className='text-muted min-w-0 flex-1 truncate'>{first.target_name ?? ""}</span>
				<span className='text-muted shrink-0 text-xs tabular-nums'>
					{formatTime(first.started_at)}–{formatTime(last.started_at)}
				</span>
				<IconChevronDown size={16} aria-hidden='true' className={cn("text-muted shrink-0 transition-transform", (expanded || containsSelected) && "rotate-180")} />
			</button>
			{(expanded || containsSelected) && (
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
