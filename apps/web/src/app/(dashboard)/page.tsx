"use client";

import { useLiveSubscription } from "@components/live-subscription";
import { LoadingState, ErrorState, EmptyState } from "@components/ui/page-state";
import { Page } from "@components/ui/page-header";
import { PageSection } from "@components/ui/page-section";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Card, Table } from "@heroui/react";
import { IconActivity, IconChevronRight, IconFolderPlus } from "@tabler/icons-react";
import { TrafficChart } from "@components/traffic-chart";
import type { TrafficSnapshot as Overview } from "@types";
import { useDashboard } from "@components/shell/dashboard-context";
import { api } from "@lib/api-client";
import { useFeedbackToast } from "@lib/feedback";

const states: Record<string, string> = {
	queued: "Queued",
	running: "Processing",
	retry_wait: "Retry scheduled",
	succeeded: "Completed",
	failed_terminal: "Failed",
};

export default function DashboardPage() {
	const { projects, workspaces } = useDashboard();
	const { subscribe } = useLiveSubscription();

	const [overview, setOverview] = useState<Overview | null>(null);
	const [error, setError] = useState("");

	// The page explains a failed first load itself; a toast only covers failed refreshes.
	useFeedbackToast(overview ? error : "", "", { error: "Overview unavailable" });

	const load = useCallback(async () => {
		try {
			setOverview(await api<Overview>("/overview"));
			setError("");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Overview unavailable");
		}
	}, []);

	useEffect(() => {
		void api<Overview>("/overview")
			.then(setOverview)
			.catch((cause) => setError(cause instanceof Error ? cause.message : "Overview unavailable"));
		let timer: ReturnType<typeof setTimeout> | undefined;

		const refresh = () => {
			if (!timer)
				timer = setTimeout(() => {
					timer = undefined;
					void load();
				}, 150);
		};

		const unsubscribe = (["event.recorded", "event.accepted", "events.pruned", "execution.changed", "attempt.completed", "resync-required"] as const).map((kind) => subscribe(kind, refresh));

		return () => {
			for (const stop of unsubscribe) stop();
			if (timer) clearTimeout(timer);
		};
	}, [load, subscribe]);

	return (
		<Page
			title='Overview'
			description='Traffic and processing across your accessible projects / last 24 hourly buckets, UTC.'
			actions={
				<Link href='/projects' className='button button--secondary'>
					Browse projects
				</Link>
			}
		>
			{!overview ? (
				error ? (
					<ErrorState size='page' title='Overview unavailable' description={error} retryLabel='Retry loading overview' onRetry={() => void load()} />
				) : (
					<LoadingState size='page' label='Loading traffic…' />
				)
			) : (
				<>
					<div className='grid gap-4 sm:grid-cols-3'>
						{[
							{ label: "Incoming requests", value: overview.totals.ingress, detail: `${overview.totals.accepted} accepted / ${overview.totals.rejected} rejected / ${overview.totals.responded} response only / ${overview.totals.errored} ingress errors` },
							{ label: "Processing executions", value: overview.totals.executions, detail: "Includes manually replayed executions" },
							{ label: "Outgoing attempts", value: overview.totals.deliveries, detail: `${overview.totals.delivered} delivered / ${overview.totals.failed} failed` },
						].map((metric) => (
							<Card key={metric.label}>
								<Card.Header>
									<Card.Description>{metric.label}</Card.Description>
									<Card.Title className='text-3xl tabular-nums'>{metric.value.toLocaleString()}</Card.Title>
								</Card.Header>
								<Card.Content className='text-muted text-sm'>{metric.detail}</Card.Content>
							</Card>
						))}
					</div>
					<TrafficChart overview={overview} />
					<PageSection title='Recent executions'>
						{overview.recent.length ? (
							<Table>
								<Table.ScrollContainer>
									<Table.Content aria-label='Recent executions' className='w-full'>
										<Table.Header>
											<Table.Column isRowHeader>Route / project</Table.Column>
											<Table.Column>Status</Table.Column>
											<Table.Column className='hidden sm:table-cell'>Started</Table.Column>
											<Table.Column aria-label='Open resource' className='w-12 text-right' />
										</Table.Header>
										<Table.Body>
											{overview.recent.map((item) => (
												<Table.Row key={item.id} id={item.id} href={`/projects/${item.project_id}/routes/${item.endpoint_id}?section=events`}>
													<Table.Cell>
														<span className='flex items-center justify-between gap-3 font-medium'>{item.endpoint_name}</span>
														<span className='text-muted text-xs'>{item.project_name}</span>
													</Table.Cell>
													<Table.Cell>
														<span className={item.state === "failed_terminal" ? "text-danger" : item.state === "succeeded" ? "text-success" : "text-muted"}>{states[item.state] ?? item.state}</span>
														<span className='text-muted block text-xs'>Attempt {item.attempt_number}</span>
													</Table.Cell>
													<Table.Cell className='hidden sm:table-cell'>{new Date(item.created_at).toLocaleString()}</Table.Cell>
													<Table.Cell className='w-12 text-right'>
														<IconChevronRight size={18} aria-hidden='true' className='text-muted ml-auto' />
													</Table.Cell>
												</Table.Row>
											))}
										</Table.Body>
									</Table.Content>
								</Table.ScrollContainer>
							</Table>
						) : (
							<EmptyState title='No executions yet' description='Open a project to publish a route and send a test request.' icon={<IconActivity />} />
						)}
					</PageSection>
				</>
			)}
			<PageSection
				title='Your projects'
				actions={
					<Link href='/projects' className='text-accent text-sm'>
						View all
					</Link>
				}
			>
				{projects.length ? (
					<Table>
						<Table.ScrollContainer>
							<Table.Content aria-label='Projects' className='w-full'>
								<Table.Header>
									<Table.Column isRowHeader>Project</Table.Column>
									<Table.Column>Workspace</Table.Column>
									<Table.Column aria-label='Open resource' className='w-12 text-right' />
								</Table.Header>
								<Table.Body>
									{projects.slice(0, 5).map((project) => (
										<Table.Row key={project.id} id={project.id} href={"/projects/" + project.id}>
											<Table.Cell>
												<span className='flex items-center justify-between gap-3'>{project.name}</span>
											</Table.Cell>
											<Table.Cell>{workspaces.find((item) => item.id === project.workspace_id)?.name ?? "Project access only"}</Table.Cell>
											<Table.Cell className='w-12 text-right'>
												<IconChevronRight size={18} aria-hidden='true' className='text-muted ml-auto' />
											</Table.Cell>
										</Table.Row>
									))}
								</Table.Body>
							</Table.Content>
						</Table.ScrollContainer>
					</Table>
				) : (
					<EmptyState
						title='No projects yet'
						description='Projects hold the routes that receive and forward requests.'
						icon={<IconFolderPlus />}
						action={
							<Link href='/projects' className='button button--secondary'>
								Create your first project
							</Link>
						}
					/>
				)}
			</PageSection>
		</Page>
	);
}
