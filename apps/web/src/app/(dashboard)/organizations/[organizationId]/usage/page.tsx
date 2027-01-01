"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { Card, Label, Meter, Skeleton, Table, Tabs } from "@heroui/react";
import { Page } from "@components/ui/page-header";
import { ErrorState } from "@components/ui/page-state";
import { BentoGrid } from "@components/ui/bento-grid";
import { KPI } from "@components/ui/display";
import { StatusChip } from "@components/ui/status-chip";
import { useDashboard, useEdition } from "@components/shell/dashboard-context";
import { useLiveSubscription } from "@components/live-subscription";
import { api } from "@lib/api-client";
import { APP_LOCALE, pluralize, formatDateTimeRange, formatElapsed, formatMemoryTime, formatNumber, formatPercent } from "@lib/format";
import type { ComputeTotals, UsageMetric, UsageReport } from "@contracts/usage";
import { planNames } from "@contracts/plans";
import type { OrganizationPolicy } from "@contracts/organization-policy";

const windows = [
	{ id: "24", label: "24 hours" },
	{ id: "168", label: "7 days" },
	{ id: "720", label: "30 days" },
];

type LimitMeterProps = {
	label: string;
	used: number;
	limit: number;
	/** What is counted, for the spoken value ("3 of 5 workspaces"). */
	unit: string;
	/** More than the limit is accepted and charged, so reaching it is no failure. */
	isCharged?: boolean;
};

/** Used of limit for a finite limit. Warning from 80% and danger at the limit; the text says the same, so colour is never the only signal. */
function LimitMeter({ label, used, limit, unit, isCharged = false }: LimitMeterProps) {
	const ratio = limit > 0 ? used / limit : used > 0 ? 1 : 0;
	const color = ratio >= 1 && !isCharged ? "danger" : ratio >= 0.8 ? "warning" : "accent";
	const text = `${formatNumber(used)} of ${formatNumber(limit)}`;

	return (
		<Meter aria-label={label} className='w-full' color={color} maxValue={Math.max(limit, 1)} minValue={0} value={Math.min(used, Math.max(limit, 1))} valueLabel={`${text} ${unit}${ratio >= 1 ? (isCharged ? ", all included events used" : ", limit reached") : ratio >= 0.8 ? ", close to the limit" : ""}`}>
			<Label className='text-sm'>{label}</Label>
			<Meter.Output className='text-sm tabular-nums'>{text}</Meter.Output>
			<Meter.Track>
				<Meter.Fill />
			</Meter.Track>
		</Meter>
	);
}

/** An unlimited resource: the count with an empty dashed track, no bar. */
function UnlimitedRow({ label, used, detail }: { label: string; used: number | string; detail?: string }) {
	return (
		<div className='flex min-w-0 flex-col gap-1.5'>
			<div className='flex min-w-0 items-baseline justify-between gap-3 text-sm'>
				<span className='truncate font-medium'>{label}</span>
				<span className='text-muted shrink-0 tabular-nums'>
					{typeof used === "number" ? formatNumber(used) : used} / <span>Unlimited</span>
				</span>
			</div>
			<div aria-hidden='true' className='border-border h-1.5 rounded-full border border-dashed' />
			{detail && <p className='text-muted text-xs'>{detail}</p>}
		</div>
	);
}

function count(usage: UsageReport, metric: UsageMetric, part: "window" | "lifetime" = "window") {
	return Number(usage.metrics[metric][part]);
}

export default function OrganizationUsagePage({ params }: { params: Promise<{ organizationId: string }> }) {
	const { organizationId } = use(params);

	const { organizations } = useDashboard();
	const { subscribe, status: liveStatus } = useLiveSubscription();

	const organization = organizations.find((item) => item.id === organizationId);

	const [hours, setHours] = useState("24");
	const [attempt, setAttempt] = useState(0);
	const [result, setResult] = useState<{ key: string; usage: UsageReport; policy: OrganizationPolicy } | null>(null);
	const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

	const requestKey = `${organizationId}:${hours}:${attempt}`;
	const error = failure?.key === requestKey ? failure.message : "";

	useEffect(() => {
		let active = true;
		const to = new Date();
		const from = new Date(to.getTime() - Number(hours) * 3600000);
		const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
		Promise.all([api<UsageReport>(`/organizations/${organizationId}/usage?${query}`), api<OrganizationPolicy>(`/organizations/${organizationId}/policy`)])
			.then(([usage, policy]) => {
				if (active) setResult({ key: requestKey, usage, policy });
			})
			.catch((cause) => {
				if (active) setFailure({ key: requestKey, message: cause instanceof Error ? cause.message : "Usage is unavailable" });
			});

		return () => {
			active = false;
		};
	}, [organizationId, hours, requestKey]);

	// Live: new traffic refreshes the numbers, at most every few seconds.
	useEffect(() => {
		let timer: number | undefined;

		const schedule = () => {
			if (timer !== undefined) return;
			timer = window.setTimeout(() => {
				timer = undefined;
				setAttempt((value) => value + 1);
			}, 3000);
		};

		const stops = (["event.recorded", "event.accepted", "execution.changed", "attempt.completed", "configuration.changed"] as const).map((kind) => subscribe(kind, schedule));

		return () => {
			stops.forEach((stop) => stop());
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [subscribe]);

	// While a live refresh is in flight, keep showing the previous numbers for the same window.
	const data = result && (result.key === requestKey || (!error && result.key.startsWith(`${organizationId}:${hours}:`))) ? result : null;
	const name = organization?.name ?? "This organization";

	return (
		<Page
			title='Usage and limits'
			description={data ? `${name} · ${formatDateTimeRange(data.usage.from, data.usage.to)}` : name}
			actions={
				<>
					<StatusChip domain='live' status={liveStatus} dot />
					<Tabs selectedKey={hours} onSelectionChange={(key) => setHours(String(key))} variant='secondary'>
						<Tabs.ListContainer>
							<Tabs.List aria-label='Usage window'>
								{windows.map((window) => (
									<Tabs.Tab key={window.id} id={window.id}>
										{window.label}
										<Tabs.Indicator />
									</Tabs.Tab>
								))}
							</Tabs.List>
						</Tabs.ListContainer>
					</Tabs>
				</>
			}
		>
			{error && !data ? <ErrorState title='Usage is unavailable.' description={error} retryLabel='Try again' onRetry={() => setAttempt((value) => value + 1)} size='page' /> : !data ? <UsageSkeleton /> : <UsageView usage={data.usage} policy={data.policy} />}
		</Page>
	);
}

function UsageView({ usage, policy }: { usage: UsageReport; policy: OrganizationPolicy }) {
	const { billingHref } = useEdition({ type: "organization", id: policy.organizationId });

	const incoming = count(usage, "ingress.recorded");
	const accepted = count(usage, "ingress.accepted");
	const executions = count(usage, "execution.created");
	const replays = count(usage, "execution.replayed");
	const succeeded = count(usage, "execution.succeeded");
	const failed = count(usage, "execution.failed");
	const outgoing = count(usage, "delivery.attempt.started");
	const processing = count(usage, "processing.attempt.started");

	const outcomes = [
		{ label: "Executions succeeded", value: succeeded },
		{ label: "Executions failed", value: failed, danger: failed > 0 },
		{ label: "Replays", value: replays },
		{ label: "Processing attempts", value: processing },
		{ label: "Outgoing attempts", value: outgoing },
	];

	return (
		<BentoGrid>
			<BentoGrid.Item span={3} mobile='half'>
				<KPI title='Incoming requests' value={incoming} description={`Lifetime ${formatNumber(count(usage, "ingress.recorded", "lifetime"))}`} />
			</BentoGrid.Item>
			<BentoGrid.Item span={3} mobile='half'>
				<KPI title='Accepted' value={accepted} trend={incoming > 0 ? { direction: "neutral", label: formatPercent(accepted / incoming) } : undefined} description={`Lifetime ${formatNumber(count(usage, "ingress.accepted", "lifetime"))}`} />
			</BentoGrid.Item>
			<BentoGrid.Item span={3} mobile='half'>
				<KPI
					title='Executions'
					value={executions}
					segments={
						succeeded + failed > 0
							? [
									{ value: succeeded, color: "success", label: "Succeeded" },
									{ value: failed, color: "danger", label: "Failed" },
								]
							: undefined
					}
					segmentsLabel={`${formatNumber(succeeded)} succeeded, ${formatNumber(failed)} failed`}
					description={`${formatNumber(replays)} ${replays === 1 ? "replay" : "replays"} · lifetime ${formatNumber(count(usage, "execution.created", "lifetime"))}`}
				/>
			</BentoGrid.Item>
			<BentoGrid.Item span={3} mobile='half'>
				<KPI title='Outgoing attempts' value={outgoing} description={`Lifetime ${formatNumber(count(usage, "delivery.attempt.started", "lifetime"))}`} />
			</BentoGrid.Item>

			<BentoGrid.Item span={7}>
				<Card className='gap-4 p-5'>
					<div className='flex min-w-0 items-center justify-between gap-3'>
						<h2 className='font-semibold'>Limits</h2>
						{billingHref && policy.plan ? (
							<Link href={billingHref} className='link text-xs'>
								{planNames[policy.plan.id]} plan
							</Link>
						) : (
							<span className='text-muted text-xs'>{policy.plan ? `${planNames[policy.plan.id]} plan` : "Set by instance admins"}</span>
						)}
					</div>
					<div className='flex min-w-0 flex-col gap-4'>
						{policy.limits.workspaces !== null ? <LimitMeter label='Workspaces' used={usage.resources.workspaces} limit={policy.limits.workspaces} unit='workspaces' /> : <UnlimitedRow label='Workspaces' used={usage.resources.workspaces} />}
						{policy.limits.projects !== null ? <LimitMeter label='Projects' used={usage.resources.projects} limit={policy.limits.projects} unit='projects' /> : <UnlimitedRow label='Projects' used={usage.resources.projects} />}
						{policy.plan &&
							(policy.plan.monthlyEvents !== null ? (
								<div className='flex min-w-0 flex-col gap-1'>
									<LimitMeter label='Events this month' used={Number(usage.currentMonth.used)} limit={policy.plan.monthlyEvents} unit='events' isCharged={acceptsExtra(usage.currentMonth, policy.plan.monthlyEvents)} />
									<p className='text-muted text-xs'>
										Starts again on {resetDay(usage.currentMonth.to)} (UTC)
										{usage.currentMonth.extra && extraEventsNote(Number(usage.currentMonth.used) - policy.plan.monthlyEvents, usage.currentMonth.extra.limit)}
									</p>
								</div>
							) : (
								<UnlimitedRow label='Events this month' used={Number(usage.currentMonth.used)} />
							))}
						{policy.limits.admission && usage.admission ? (
							<div className='flex min-w-0 flex-col gap-1'>
								<LimitMeter label='Accepted requests in the configured window' used={Number(usage.admission.used)} limit={policy.limits.admission.limit} unit='accepted requests' />
								<p className='text-muted text-xs'>{formatDateTimeRange(policy.limits.admission.from, policy.limits.admission.to)} · doesn&apos;t reset on its own</p>
							</div>
						) : (
							!policy.plan && <UnlimitedRow label='Accepted requests' used={count(usage, "ingress.accepted")} />
						)}
						{policy.plan?.retentionDays && (
							<div className='flex min-w-0 items-baseline justify-between gap-3 text-sm'>
								<span className='truncate font-medium'>Completed events are kept</span>
								<span className='text-muted shrink-0 tabular-nums'>{pluralize(policy.plan.retentionDays, "day")}</span>
							</div>
						)}
						<div className='flex min-w-0 items-baseline justify-between gap-3 text-sm'>
							<span className='truncate font-medium'>Concurrent processing</span>
							<span className='text-muted shrink-0 tabular-nums'>{policy.processingConcurrency === 0 ? "Paused" : `${formatNumber(policy.processingConcurrency)} at a time`}</span>
						</div>
					</div>
				</Card>
			</BentoGrid.Item>

			<BentoGrid.Item span={5}>
				<Card className='gap-4 p-5'>
					<h2 className='font-semibold'>Outcomes</h2>
					<dl className='flex min-w-0 flex-col'>
						{outcomes.map((item) => (
							<div key={item.label} className='border-separator flex min-w-0 items-baseline justify-between gap-3 border-b py-2 text-sm last:border-b-0'>
								<dt className='text-muted truncate'>{item.label}</dt>
								<dd className={item.danger ? "text-danger font-medium tabular-nums" : "font-medium tabular-nums"}>{formatNumber(item.value)}</dd>
							</div>
						))}
					</dl>
				</Card>
			</BentoGrid.Item>

			<BentoGrid.Item span={4}>
				<Card className='gap-4 p-5'>
					<h2 className='font-semibold'>Script compute</h2>
					<dl className='flex min-w-0 flex-col'>
						{computeRows(usage.compute.window).map((item) => (
							<div key={item.label} className='border-separator flex min-w-0 items-baseline justify-between gap-3 border-b py-2 text-sm last:border-b-0'>
								<dt className='text-muted truncate'>{item.label}</dt>
								<dd className='font-medium tabular-nums'>{item.value}</dd>
							</div>
						))}
					</dl>
					<p className='text-muted text-xs'>Measured for information. There is no limit on compute.</p>
				</Card>
			</BentoGrid.Item>

			<BentoGrid.Item span={8}>
				<MonthsCard months={usage.months} />
			</BentoGrid.Item>
		</BentoGrid>
	);
}

function computeRows(compute: ComputeTotals) {
	return [
		{ label: "Script runs", value: formatNumber(Number(compute.runs)) },
		{ label: "CPU time", value: formatElapsed(Number(compute.cpuMs)) },
		{ label: "Memory time", value: formatMemoryTime(Number(compute.memoryMibMs)) },
		{ label: "Script runtime", value: formatElapsed(Number(compute.wallMs)) },
	];
}

/** Whether the next request beyond the plan is still accepted and charged. */
function acceptsExtra({ used, extra }: UsageReport["currentMonth"], included: number) {
	return extra !== null && (extra.limit === null || Number(used) < included + Number(extra.limit));
}

/** What happens beyond the plan when extra events are charged. */
function extraEventsNote(extra: number, limit: string | null) {
	const allowed = limit === null ? "" : ` of ${formatNumber(Number(limit))} allowed`;
	if (extra > 0) return ` · ${formatNumber(extra)}${allowed} extra events, charged on top of the plan`;
	if (limit === "0") return " · extra events are turned off";

	return ` · after that, ${limit === null ? "" : `up to ${formatNumber(Number(limit))} `}extra events are charged on top of the plan`;
}

function resetDay(at: string) {
	return new Intl.DateTimeFormat(APP_LOCALE, { month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(at));
}

function monthLabel(month: string) {
	return new Intl.DateTimeFormat(APP_LOCALE, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
}

/** Calendar months, so a month can be compared with the one before; months count in UTC on every device. */
function MonthsCard({ months }: { months: UsageReport["months"] }) {
	return (
		<Card className='gap-4 p-5'>
			<div className='flex min-w-0 items-center justify-between gap-3'>
				<h2 className='font-semibold'>By month</h2>
				<span className='text-muted text-xs'>Calendar months in UTC</span>
			</div>
			{months.length === 0 ? (
				<p className='text-muted text-sm'>Months appear here after the first request.</p>
			) : (
				<Table variant='secondary'>
					<Table.ScrollContainer>
						<Table.Content aria-label='Usage by month'>
							<Table.Header>
								<Table.Column isRowHeader>Month</Table.Column>
								<Table.Column>Accepted requests</Table.Column>
								<Table.Column>Executions</Table.Column>
								<Table.Column>Outgoing attempts</Table.Column>
								<Table.Column>CPU time</Table.Column>
								<Table.Column>Memory time</Table.Column>
							</Table.Header>
							<Table.Body>
								{months.map((item) => (
									<Table.Row key={item.month} id={item.month}>
										<Table.Cell className='font-medium whitespace-nowrap'>{monthLabel(item.month)}</Table.Cell>
										<Table.Cell className='tabular-nums'>{formatNumber(Number(item.metrics["ingress.accepted"]))}</Table.Cell>
										<Table.Cell className='tabular-nums'>{formatNumber(Number(item.metrics["execution.created"]))}</Table.Cell>
										<Table.Cell className='tabular-nums'>{formatNumber(Number(item.metrics["delivery.attempt.started"]))}</Table.Cell>
										<Table.Cell className='tabular-nums whitespace-nowrap'>{formatElapsed(Number(item.compute.cpuMs))}</Table.Cell>
										<Table.Cell className='tabular-nums whitespace-nowrap'>{formatMemoryTime(Number(item.compute.memoryMibMs))}</Table.Cell>
									</Table.Row>
								))}
							</Table.Body>
						</Table.Content>
					</Table.ScrollContainer>
				</Table>
			)}
		</Card>
	);
}

function UsageSkeleton() {
	return (
		<div role='status' aria-busy='true' aria-live='polite'>
			<span className='sr-only'>Loading usage…</span>
			<BentoGrid>
				{[0, 1, 2, 3].map((index) => (
					<BentoGrid.Item key={index} span={3} mobile='half'>
						<Card className='h-32 gap-3 p-4' aria-hidden='true'>
							<Skeleton className='h-3 w-1/2 rounded' />
							<Skeleton className='h-6 w-1/3 rounded' />
							<Skeleton className='mt-auto h-3 w-2/3 rounded' />
						</Card>
					</BentoGrid.Item>
				))}
				<BentoGrid.Item span={7}>
					<Card className='h-64 gap-3 p-5' aria-hidden='true'>
						<Skeleton className='h-4 w-1/4 rounded' />
					</Card>
				</BentoGrid.Item>
				<BentoGrid.Item span={5}>
					<Card className='h-64 gap-3 p-5' aria-hidden='true'>
						<Skeleton className='h-4 w-1/4 rounded' />
					</Card>
				</BentoGrid.Item>
			</BentoGrid>
		</div>
	);
}
