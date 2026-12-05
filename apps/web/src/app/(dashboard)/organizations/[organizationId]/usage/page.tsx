"use client";

import { use, useEffect, useState } from "react";
import { Button, Label, ListBox, Meter, Select, Table } from "@heroui/react";

import { Page } from "@components/ui/page-header";
import { PageSection } from "@components/ui/page-section";
import { ErrorState, TableSkeleton } from "@components/ui/page-state";
import { api } from "@lib/api-client";
import { usageMetrics, type UsageMetric, type UsageReport } from "@contracts/usage";
import type { OrganizationPolicy } from "@contracts/organization-policy";

const metricLabels: Record<UsageMetric, string> = {
	"ingress.recorded": "Incoming requests",
	"ingress.accepted": "Accepted requests",
	"execution.created": "Executions created",
	"execution.replayed": "Replays created",
	"processing.attempt.started": "Processing attempts",
	"delivery.attempt.started": "Managed delivery attempts",
	"execution.succeeded": "Successful executions",
	"execution.failed": "Failed executions",
};

type LimitMeterProps = {
	label: string;
	used: number;
	limit: number;
	/** What is counted, for the spoken value ("3 of 5 workspaces"). */
	unit: string;
};

/** Used of limit for a finite limit. Warning from 80% and danger at the limit; the text says the same, so colour is never the only signal. */
function LimitMeter({ label, used, limit, unit }: LimitMeterProps) {
	const ratio = limit > 0 ? used / limit : used > 0 ? 1 : 0;
	const color = ratio >= 1 ? "danger" : ratio >= 0.8 ? "warning" : "accent";
	const text = `${used.toLocaleString()} of ${limit.toLocaleString()}`;

	return (
		<Meter aria-label={label} className='w-full' color={color} maxValue={Math.max(limit, 1)} minValue={0} value={Math.min(used, Math.max(limit, 1))} valueLabel={`${text} ${unit}${ratio >= 1 ? ", limit reached" : ratio >= 0.8 ? ", close to the limit" : ""}`}>
			<Label>{label}</Label>
			<Meter.Output>{text}</Meter.Output>
			<Meter.Track>
				<Meter.Fill />
			</Meter.Track>
		</Meter>
	);
}

export default function OrganizationUsagePage({ params }: { params: Promise<{ organizationId: string }> }) {
	const { organizationId } = use(params);

	const [hours, setHours] = useState("24");
	const [attempt, setAttempt] = useState(0);
	const [result, setResult] = useState<{ key: string; usage: UsageReport; policy: OrganizationPolicy } | null>(null);
	const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

	const requestKey = `${organizationId}:${hours}:${attempt}`;
	const error = failure?.key === requestKey ? failure.message : "";
	const data = result?.key === requestKey ? result : null;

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

	return (
		<Page
			title='Usage and limits'
			description='Operational counts for this organization. Retries count as attempts; a replay creates a new execution.'
			actions={
				<Button variant='secondary' onPress={() => setAttempt((value) => value + 1)}>
					Refresh
				</Button>
			}
		>
			<Select className='w-full sm:w-56' variant='secondary' id='usage-window' aria-label='Usage window' value={hours} onChange={(key) => setHours(String(key ?? ""))}>
				<Label htmlFor='usage-window'>Usage window</Label>
				<Select.Trigger>
					<Select.Value />
					<Select.Indicator />
				</Select.Trigger>
				<Select.Popover>
					<ListBox>
						<ListBox.Item id='24'>
							Last 24 hours
							<ListBox.ItemIndicator />
						</ListBox.Item>
						<ListBox.Item id='168'>
							Last 7 days
							<ListBox.ItemIndicator />
						</ListBox.Item>
						<ListBox.Item id='720'>
							Last 30 days
							<ListBox.ItemIndicator />
						</ListBox.Item>
					</ListBox>
				</Select.Popover>
			</Select>
			{!data && !error ? (
				<TableSkeleton label='Loading usage…' rows={8} columns={3} />
			) : !data ? (
				<ErrorState title='Usage is unavailable.' description={error} retryLabel='Try again' onRetry={() => setAttempt((value) => value + 1)} size='page' />
			) : (
				<>
					<p className='text-muted text-sm'>
						Usage window: {new Date(data.usage.from).toLocaleString()} – {new Date(data.usage.to).toLocaleString()}. Window end is excluded.
					</p>
					<Table>
						<Table.ScrollContainer>
							<Table.Content aria-label='Organization usage' className='w-full min-w-80'>
								<Table.Header>
									<Table.Column isRowHeader>Activity</Table.Column>
									<Table.Column>Selected window</Table.Column>
									<Table.Column>Lifetime</Table.Column>
								</Table.Header>
								<Table.Body>
									{usageMetrics.map((metric) => (
										<Table.Row id={metric} key={metric}>
											<Table.Cell>{metricLabels[metric]}</Table.Cell>
											<Table.Cell>{BigInt(data.usage.metrics[metric].window).toLocaleString()}</Table.Cell>
											<Table.Cell>{BigInt(data.usage.metrics[metric].lifetime).toLocaleString()}</Table.Cell>
										</Table.Row>
									))}
								</Table.Body>
							</Table.Content>
						</Table.ScrollContainer>
					</Table>
					<PageSection title='Current limits' description='Instance operators manage these limits. Work that was already accepted is kept.'>
						{(data.policy.limits.workspaces !== null || data.policy.limits.projects !== null || data.usage.admission !== null) && (
							<div className='mb-4 grid gap-5 sm:grid-cols-2'>
								{data.policy.limits.workspaces !== null && <LimitMeter label='Workspaces' used={data.usage.resources.workspaces} limit={data.policy.limits.workspaces} unit='workspaces' />}
								{data.policy.limits.projects !== null && <LimitMeter label='Projects' used={data.usage.resources.projects} limit={data.policy.limits.projects} unit='projects' />}
								{data.policy.limits.admission && data.usage.admission && <LimitMeter label='Accepted requests in the configured window' used={Number(data.usage.admission.used)} limit={data.policy.limits.admission.limit} unit='accepted requests' />}
							</div>
						)}
						<Table>
							<Table.ScrollContainer>
								<Table.Content aria-label='Organization limits' className='w-full'>
									<Table.Header>
										<Table.Column isRowHeader>Resource</Table.Column>
										<Table.Column>Limit</Table.Column>
									</Table.Header>
									<Table.Body>
										<Table.Row id='workspaces'>
											<Table.Cell>Workspaces</Table.Cell>
											<Table.Cell>{data.policy.limits.workspaces ?? "Unlimited"}</Table.Cell>
										</Table.Row>
										<Table.Row id='projects'>
											<Table.Cell>Projects</Table.Cell>
											<Table.Cell>{data.policy.limits.projects ?? "Unlimited"}</Table.Cell>
										</Table.Row>
										<Table.Row id='admission'>
											<Table.Cell>Accepted requests</Table.Cell>
											<Table.Cell>{data.policy.limits.admission ? `${data.policy.limits.admission.limit.toLocaleString()} in the configured window` : "Unlimited"}</Table.Cell>
										</Table.Row>
										<Table.Row id='processing'>
											<Table.Cell>Concurrent processing</Table.Cell>
											<Table.Cell>{data.policy.processingConcurrency === 0 ? "Paused" : data.policy.processingConcurrency}</Table.Cell>
										</Table.Row>
									</Table.Body>
								</Table.Content>
							</Table.ScrollContainer>
						</Table>
						{data.policy.limits.admission && (
							<p className='text-muted text-sm'>
								Acceptance window (UTC): {data.policy.limits.admission.from} – {data.policy.limits.admission.to}. This window does not reset automatically.
							</p>
						)}
					</PageSection>
				</>
			)}
		</Page>
	);
}
