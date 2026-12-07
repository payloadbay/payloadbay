"use client";

import { formatElapsed, formatNumber, formatPercent, pluralize } from "@lib/format";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { Card, Chip } from "@heroui/react";
import { IconArrowRight, IconCircleCheck, IconInbox } from "@tabler/icons-react";
import { KPI } from "@components/ui/display";
import { useDashboard } from "@components/shell/dashboard-context";
import { EmptyState, ErrorState, NoAccessState, TableSkeleton } from "@components/ui/page-state";
import { Page } from "@components/ui/page-header";
import { BentoGrid } from "@components/ui/bento-grid";
import { TimeHistogram, HistogramLegend, outcomeColors, type HistogramSeries } from "@components/ui/time-histogram";
import { ResourceTable } from "@components/ui/resource-table";
import { StatusChip } from "@components/ui/status-chip";
import { Tooltip } from "@components/ui/tooltip";
import { RelativeTime } from "@components/ui/relative-time";
import { useApiResource } from "@lib/use-api-resource";
import { RefreshHint } from "@components/ui/refresh-hint";
import type { JobAdministration } from "@contracts/jobs";

/** How often the snapshot is loaded again while the page is open. */
const REFRESH_INTERVAL_MS = 30_000;

const jobKinds: Record<string, string> = {
	invitation_mail: "Invitation email",
	otp_mail: "Sign-in code email",
	notification_mail: "Alert email",
	channel_test: "Module test",
	event_retention: "Retention sweep",
	email: "Email",
};

const jobLabel = (kind: string) => jobKinds[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1).replace(/[_-]+/g, " ");

const duration = (secondsValue: number) => (secondsValue === 0 ? "0 s" : formatElapsed(secondsValue * 1000));

const activitySeries: HistogramSeries[] = [
	{ key: "succeeded", label: "Delivered", color: outcomeColors.delivered },
	{ key: "failed", label: "Failed", color: outcomeColors.failed },
];

type Lane = JobAdministration["backlog"][number];

type Job = JobAdministration["items"][number];

/** A card with a title (and optional one-line description) on the left and meta or actions on the right. */
type PanelCardProps = {
	title: string;
	description?: string;
	meta?: ReactNode;
	children: ReactNode;
};

function PanelCard({ title, description, meta, children }: PanelCardProps) {
	return (
		<Card className='min-w-0 gap-4 p-5'>
			<div className='flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2'>
				<div className='flex min-w-0 flex-col'>
					<h2 className='text-sm font-medium'>{title}</h2>
					{description && <p className='text-muted text-sm'>{description}</p>}
				</div>
				{meta && <div className='text-muted flex min-w-0 flex-wrap items-center gap-4 text-sm'>{meta}</div>}
			</div>
			{children}
		</Card>
	);
}

export default function JobsPage() {
	const { me } = useDashboard();

	const authorized = me.permissions.includes("jobs.read");

	const { data, error, isRefreshing, refresh } = useApiResource<JobAdministration>(authorized ? "/jobs" : null);

	// The snapshot is loaded again in the background; a failed refresh keeps the last result.
	const loaded = data !== undefined;

	useEffect(() => {
		if (!loaded) return;
		const timer = window.setInterval(() => {
			if (document.visibilityState === "visible") void refresh();
		}, REFRESH_INTERVAL_MS);

		return () => window.clearInterval(timer);
	}, [loaded, refresh]);

	if (!authorized)
		return (
			<Page title='Jobs and queues'>
				<NoAccessState title='Job administration is restricted' description='Ask an instance owner for job access. Project access does not include instance administration.' />
			</Page>
		);

	const due = data ? data.backlog.reduce((sum, lane) => sum + lane.dueCount, 0) : 0;
	const overdue = data ? Math.max(0, ...data.backlog.map((lane) => lane.oldestDueSeconds)) : 0;
	const succeeded = data ? data.series.reduce((sum, point) => sum + point.succeeded, 0) : 0;
	const failed = data ? data.series.reduce((sum, point) => sum + point.failed, 0) : 0;
	const attempts = succeeded + failed;

	return (
		<Page
			title='Jobs and queues'
			description='All organizations · last 24 hours'
			meta={
				data && (
					<>
						<StatusChip domain='live' status='connected' dot />
						<RefreshHint isRefreshing={isRefreshing} />
					</>
				)
			}
		>
			{error && !data ? (
				<ErrorState title='Job status is unavailable.' description={error.message} onRetry={() => void refresh()} />
			) : !data ? (
				<TableSkeleton label='Loading jobs and queues' columns={4} />
			) : (
				<BentoGrid>
					<BentoGrid.Item span={3} mobile='half'>
						<KPI title='Due deliveries' value={due} description={due === 0 ? "Nothing waiting" : "Ready to run now"} />
					</BentoGrid.Item>
					<BentoGrid.Item span={3} mobile='half'>
						<KPI title='Oldest overdue' value={duration(overdue)} description={overdue === 0 ? "No overdue deliveries" : "Longest wait past its due time"} />
					</BentoGrid.Item>
					<BentoGrid.Item span={3} mobile='half'>
						<KPI
							title='Successful attempts'
							value={succeeded}
							badge={
								attempts > 0 ? (
									<Chip size='sm' variant='soft' color='success'>
										{formatPercent(succeeded / attempts)}
									</Chip>
								) : undefined
							}
							chart={<KPI.Chart data={data.series} dataKey='succeeded' color='var(--success)' height={40} label='Successful attempts per hour' />}
							description='Including retries'
						/>
					</BentoGrid.Item>
					<BentoGrid.Item span={3} mobile='half'>
						<KPI
							title='Failed attempts'
							value={failed}
							badge={
								attempts > 0 ? (
									<Chip size='sm' variant='soft' color={failed > 0 ? "danger" : "default"}>
										{formatPercent(failed / attempts)} failed
									</Chip>
								) : undefined
							}
							chart={<KPI.Chart data={data.series} dataKey='failed' color='var(--danger)' height={40} label='Failed attempts per hour' />}
							segments={
								attempts > 0
									? [
											{ value: succeeded, color: "success", label: "Delivered" },
											{ value: failed, color: "danger", label: "Failed" },
										]
									: undefined
							}
							segmentsLabel={`${formatNumber(succeeded)} of ${formatNumber(attempts)} delivered`}
						/>
					</BentoGrid.Item>

					<BentoGrid.Item span={12}>
						<PanelCard
							title='Delivery activity'
							description='Attempts per hour, every retry counted'
							meta={
								<>
									<HistogramLegend series={activitySeries} totals={{ succeeded, failed }} />
									<Link href='/events?state=delivery_failed,failed_terminal' className='text-accent inline-flex items-center gap-1 text-sm font-medium'>
										Failed attempts in Events
										<IconArrowRight size={16} aria-hidden='true' />
									</Link>
								</>
							}
						>
							<TimeHistogram data={data.series.map((point) => ({ time: point.hour, succeeded: point.succeeded, failed: point.failed }))} series={activitySeries} height={200} label='Aggregate delivery outcomes over 24 hours' />
						</PanelCard>
					</BentoGrid.Item>

					<BentoGrid.Item span={6}>
						<PanelCard title='Due delivery backlog' meta='By priority'>
							<ResourceTable<Lane>
								label='Due delivery backlog'
								rows={data.backlog}
								getId={(lane) => String(lane.priority)}
								columns={[
									{
										id: "priority",
										label: "Priority",
										render: (lane) => <span className='font-medium'>{lane.priority}</span>,
									},
									{
										id: "due",
										label: "Due",
										width: 80,
										align: "end",
										render: (lane) => formatNumber(lane.dueCount),
									},
									{
										id: "age",
										label: "Oldest age",
										width: 110,
										align: "end",
										render: (lane) => duration(lane.oldestQueuedSeconds),
									},
									{
										id: "overdue",
										label: "Oldest overdue",
										width: 130,
										align: "end",
										render: (lane) => duration(lane.oldestDueSeconds),
									},
								]}
								mobile={(lane) => ({
									title: `Priority ${lane.priority}`,
									meta: pluralize(lane.dueCount, "due delivery", "due deliveries"),
									detail: `Oldest ${duration(lane.oldestQueuedSeconds)} · overdue ${duration(lane.oldestDueSeconds)}`,
								})}
								empty={<EmptyState bare icon={<IconCircleCheck aria-hidden='true' className='text-success' />} title='No deliveries are due' description='Lanes appear here when deliveries are waiting.' />}
							/>
						</PanelCard>
					</BentoGrid.Item>

					<BentoGrid.Item span={6}>
						<PanelCard title='Platform jobs' meta='Active first'>
							<ResourceTable<Job>
								label='Platform jobs'
								rows={data.items}
								getId={(job) => job.id}
								columns={[
									{
										id: "job",
										label: "Job",
										render: (job) => (
											<Tooltip delay={300}>
												<Tooltip.Trigger className='min-w-0 truncate font-medium' aria-label={`${jobLabel(job.kind)}, job ID ${job.id}`}>
													{jobLabel(job.kind)}
												</Tooltip.Trigger>
												<Tooltip.Content className='font-mono text-xs'>{job.id}</Tooltip.Content>
											</Tooltip>
										),
									},
									{
										id: "status",
										label: "Status",
										width: 110,
										render: (job) => <StatusChip domain='job' status={job.state} dot />,
									},
									{
										id: "attempts",
										label: "Attempts",
										width: 84,
										optional: true,
										render: (job) => `${formatNumber(job.attemptNumber)} / ${formatNumber(job.maxAttempts)}`,
									},
									{
										id: "due",
										label: "Due",
										width: 112,
										render: (job) => <RelativeTime value={job.dueAt} />,
									},
								]}
								mobile={(job) => ({
									title: jobLabel(job.kind),
									meta: <RelativeTime value={job.dueAt} />,
									leading: <StatusChip domain='job' status={job.state} dot />,
									detail: `${formatNumber(job.attemptNumber)} / ${formatNumber(job.maxAttempts)} attempts`,
								})}
								empty={<EmptyState bare icon={<IconInbox aria-hidden='true' />} title='No platform jobs yet' description='Background jobs appear here when they run.' />}
							/>
						</PanelCard>
					</BentoGrid.Item>
				</BentoGrid>
			)}
		</Page>
	);
}
