"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Card, Skeleton } from "@heroui/react";
import { IconActivity, IconArrowDown, IconFolderPlus, IconPlugConnected, IconPlus, IconUsers } from "@tabler/icons-react";

import { api } from "@lib/api-client";
import { pluralize } from "@lib/format";
import { useDashboard } from "@components/shell/dashboard-context";
import { BentoGrid } from "@components/ui/bento-grid";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState } from "@components/ui/page-state";
import { RefreshHint } from "@components/ui/refresh-hint";
import { StatusChip } from "@components/ui/status-chip";
import { TrafficChart, TrafficHistogram } from "@components/traffic-chart";
import { DeliveryAlert, IconTile, KpiSkeletons, LinkList, ProjectList, RecentExecutions, RecentExecutionsSkeleton, StaleAlert, TrafficKpis, WidgetCard, useOverviewSnapshot } from "@components/overview-widgets";

const checklist = [
	{ title: "Create a project", detail: "Projects hold routes and the destinations they deliver to." },
	{ title: "Add a route", detail: "Each route gets its own ingress URL to point a provider at." },
	{ title: "Add a destination", detail: "Accepted requests are delivered here, with automatic retries." },
	{ title: "Send a test request", detail: "It shows up on this page within a second, with its delivery result." },
];

const journey = [
	{ title: "Incoming request", detail: "Hits a route. Accepted, rejected, or answered directly." },
	{ title: "Execution", detail: "One processing run. Replays create more." },
	{ title: "Outgoing attempts", detail: "Delivered or failed. Failures retry on a schedule." },
];

export default function DashboardPage() {
	const { me, organizations, projects, workspaces, reload } = useDashboard();
	const { overview, error, updatedAt, load, isRefreshing, liveStatus } = useOverviewSnapshot();
	const router = useRouter();

	const [creating, setCreating] = useState(false);

	// `/overview` covers every visible project; it can name the organization only when there is just one.
	const scopeLabel = organizations.length === 1 ? `All projects in ${organizations[0].name}` : "All projects";

	const creatable = workspaces.filter((workspace) => workspace.permissions.includes("projects.create") && workspace.permissions.includes("ownership.transfer"));
	const canCreate = creatable.length > 0;

	// "Set up failure alerts" opens the notification rules of the closest scope that has them.
	const ruleProjects = projects.filter((project) => project.permissions.includes("notifications.rules.manage"));
	const ruleWorkspace = workspaces.find((workspace) => workspace.permissions.includes("notifications.rules.manage"));
	const rulesHref = ruleProjects.length === 1 && projects.length === 1 ? `/projects/${ruleProjects[0].id}/notifications` : ruleWorkspace ? `/workspaces/${ruleWorkspace.id}/notifications` : ruleProjects[0] ? `/projects/${ruleProjects[0].id}/notifications` : undefined;

	const createDialog = (
		<CreateScopeDialog
			scope='project'
			isOpen={creating}
			onClose={() => setCreating(false)}
			parents={creatable}
			parentLabel='Workspace'
			parentAriaLabel='Project workspace'
			onCreate={async ({ parentId, name, slug }) => {
				const project = await api<{ id: string }>("/projects", { method: "POST", json: { parentId, name, slug } });
				await reload();
				router.push("/projects/" + project.id);
			}}
		/>
	);

	if (!projects.length)
		return (
			<Page title='Overview' description='Welcome to Payload Bay. Nothing has been relayed yet.'>
				<FirstRun canCreate={canCreate} onCreate={() => setCreating(true)} admin={{ channels: me.permissions.includes("settings.manage"), members: me.permissions.includes("members.manage") }} />
				{createDialog}
			</Page>
		);

	const projectsWidget = (
		<WidgetCard
			title='Your projects'
			description={pluralize(projects.length, "project")}
			link={{ href: "/projects", label: "View all" }}
			footer={
				canCreate && (
					<Button size='sm' variant='ghost' onPress={() => setCreating(true)} className='text-muted -ml-2'>
						<IconPlus size={16} aria-hidden='true' />
						New project
					</Button>
				)
			}
		>
			<ProjectList projects={projects} workspaces={workspaces} />
		</WidgetCard>
	);

	return (
		<Page
			title='Overview'
			description={`${scopeLabel} · last 24 hours`}
			actions={
				<>
					<RefreshHint isRefreshing={isRefreshing} />
					<StatusChip domain='live' status={liveStatus} dot />
					<Link href='/events' className='button button--outline'>
						<IconActivity size={18} aria-hidden='true' />
						Events
					</Link>
				</>
			}
		>
			<BentoGrid className='lg:grid-cols-5'>
				{overview && error && <StaleAlert updatedAt={updatedAt} liveStatus={liveStatus} onReconnect={() => void load()} />}

				{overview ? (
					<>
						<DeliveryAlert overview={overview} rulesHref={rulesHref} />
						<TrafficKpis overview={overview} />
						<BentoGrid.Item span={3} className='hidden lg:flex'>
							<WidgetCard title='Incoming requests' description='Per hour, by outcome'>
								<TrafficHistogram overview={overview} direction='incoming' />
							</WidgetCard>
						</BentoGrid.Item>
						<BentoGrid.Item span={2} className='hidden lg:flex'>
							<WidgetCard title='Outgoing attempts' description='Per hour, every retry counted'>
								<TrafficHistogram overview={overview} direction='outgoing' />
							</WidgetCard>
						</BentoGrid.Item>
						<BentoGrid.Item className='lg:hidden'>
							<TrafficChart overview={overview} />
						</BentoGrid.Item>
						<BentoGrid.Item span={3}>
							<RecentExecutions rows={overview.recent} />
						</BentoGrid.Item>
					</>
				) : error ? (
					<BentoGrid.Item span={3}>
						<Card className='justify-center'>
							<ErrorState
								title='Traffic summary unavailable'
								description={`${error}. Routes keep receiving and delivering; only this summary couldn't load.`}
								onRetry={() => void load()}
								secondaryAction={
									<Link href='/events' className='button button--secondary'>
										Open events
									</Link>
								}
							/>
						</Card>
					</BentoGrid.Item>
				) : (
					<>
						<KpiSkeletons count={5} />
						<BentoGrid.Item span={3} className='hidden lg:flex'>
							<ChartSkeleton />
						</BentoGrid.Item>
						<BentoGrid.Item span={2}>
							<ChartSkeleton />
						</BentoGrid.Item>
						<BentoGrid.Item span={3}>
							<RecentExecutionsSkeleton />
						</BentoGrid.Item>
					</>
				)}

				<BentoGrid.Item span={2}>{projectsWidget}</BentoGrid.Item>
			</BentoGrid>
			{createDialog}
		</Page>
	);
}

function ChartSkeleton() {
	return (
		<Card aria-hidden='true' className='gap-4'>
			<Skeleton className='h-4 w-1/3 rounded' />
			<Skeleton className='h-3 w-1/2 rounded' />
			<Skeleton className='h-45 w-full rounded-lg' />
		</Card>
	);
}

/** New instance: the real next steps instead of empty charts. */
function FirstRun({ canCreate, onCreate, admin }: { canCreate: boolean; onCreate: () => void; admin: { channels: boolean; members: boolean } }) {
	if (!canCreate) return <EmptyState title='No projects shared with you' description='Ask an organization admin to add you to a project.' icon={<IconFolderPlus aria-hidden='true' />} />;

	return (
		<BentoGrid>
			<BentoGrid.Item span={8}>
				<Card className='gap-5 p-6'>
					<Card.Header>
						<Card.Title className='text-lg font-semibold'>Relay your first webhook</Card.Title>
						<Card.Description>Four steps from an empty instance to live traffic on this page.</Card.Description>
					</Card.Header>
					<Card.Content>
						<ol className='divide-separator flex flex-col divide-y'>
							{checklist.map((step, index) => (
								<li key={step.title} aria-current={index === 0 ? "step" : undefined} className='flex min-w-0 items-center gap-3.5 py-4'>
									<span aria-hidden='true' className={`flex size-7 shrink-0 items-center justify-center self-start rounded-full text-sm font-semibold tabular-nums ${index === 0 ? "bg-accent text-accent-foreground" : "bg-default text-muted"}`}>
										{index + 1}
									</span>
									<span className='flex min-w-0 flex-1 flex-col'>
										<span className={index === 0 ? "font-medium" : "text-muted font-medium"}>{step.title}</span>
										<span className='text-muted text-sm'>{step.detail}</span>
									</span>
									{index === 0 && (
										<Button size='sm' onPress={onCreate} className='shrink-0'>
											<IconPlus size={16} aria-hidden='true' />
											New project
										</Button>
									)}
								</li>
							))}
						</ol>
					</Card.Content>
				</Card>
			</BentoGrid.Item>
			<BentoGrid.Item span={4}>
				<div className='flex flex-col gap-4'>
					<Card className='gap-3'>
						<Card.Header>
							<Card.Title>How a request travels</Card.Title>
						</Card.Header>
						<Card.Content>
							<ol className='flex flex-col gap-1'>
								{journey.map((stage, index) => (
									<li key={stage.title} className='flex min-w-0 flex-col items-stretch gap-1'>
										{index > 0 && <IconArrowDown size={16} aria-hidden='true' className='text-muted self-center' />}
										<span className='bg-surface-secondary flex min-w-0 flex-col rounded-2xl px-3 py-2.5'>
											<span className='text-sm font-medium'>{stage.title}</span>
											<span className='text-muted text-xs'>{stage.detail}</span>
										</span>
									</li>
								))}
							</ol>
						</Card.Content>
					</Card>
					{(admin.channels || admin.members) && (
						<Card className='gap-3'>
							<Card.Header>
								<Card.Title>Instance setup</Card.Title>
							</Card.Header>
							<Card.Content>
								<LinkList
									label='Instance setup'
									items={[
										...(admin.channels
											? [
													{
														id: "channels",
														href: "/admin/notification-channels",
														leading: <IconTile icon={<IconPlugConnected size={16} />} />,
														title: "Notification modules",
														detail: "Get told when deliveries fail",
													},
												]
											: []),
										...(admin.members
											? [
													{
														id: "members",
														href: "/admin/members",
														leading: <IconTile icon={<IconUsers size={16} />} />,
														title: "Instance members",
														detail: "Invite your team",
													},
												]
											: []),
									]}
								/>
							</Card.Content>
						</Card>
					)}
				</div>
			</BentoGrid.Item>
		</BentoGrid>
	);
}
