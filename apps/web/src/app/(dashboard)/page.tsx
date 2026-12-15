"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Card, Skeleton } from "@heroui/react";
import { IconActivity, IconFolderPlus, IconPlugConnected, IconPlus, IconStack2, IconUsers } from "@tabler/icons-react";

import { api } from "@lib/api-client";
import { useApiResource } from "@lib/use-api-resource";
import { canDeliver, type Destination } from "@components/destinations-shared";
import { SetupChecklist, type SetupStep } from "./projects/[projectId]/project-overview-parts";
import { pluralize } from "@lib/format";
import { useDashboard, useOrganizationScope } from "@components/shell/dashboard-context";
import { BentoGrid } from "@components/ui/bento-grid";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { rememberedWorkspaceId } from "@components/shell/dashboard-shell";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState } from "@components/ui/page-state";
import { RefreshHint } from "@components/ui/refresh-hint";
import { StatusChip } from "@components/ui/status-chip";
import { TrafficChart, TrafficHistogram } from "@components/traffic-chart";
import { DeliveryAlert, IconTile, KpiSkeletons, LinkList, ProjectList, RecentExecutions, RecentExecutionsSkeleton, StaleAlert, TrafficKpis, WidgetCard, eventsHref, useOverviewSnapshot } from "@components/overview-widgets";

/** The same steps, in the same order, as the checklist inside a project. Only the first one can start before there is a project. */
const lockedReason = "Create a project first";

const firstRunSteps = (onCreate: () => void): SetupStep[] => [
	{
		title: "Create a project",
		description: "A project holds your routes and where they deliver.",
		done: false,
		actions: [{ label: "New project", onPress: onCreate, icon: <IconPlus size={16} aria-hidden='true' /> }],
	},
	{
		title: "Add a destination",
		description: "Where events go: your app's webhook URL or a local app.",
		done: false,
		lockedReason,
		actions: [{ label: "Add destination" }],
	},
	{
		title: "Create a route",
		description: "Gives you a receiving URL for your webhook provider.",
		done: false,
		lockedReason,
		actions: [{ label: "Create route" }],
	},
	{
		title: "Send a test event",
		description: "See it arrive in your app.",
		done: false,
		lockedReason,
		actions: [{ label: "Send test event" }],
	},
];

export default function DashboardPage() {
	const { me, reload } = useDashboard();
	const scope = useOrganizationScope();

	const projects = scope?.projects ?? [];
	const workspaces = scope?.workspaces ?? [];
	const place = scope && projects.length ? { organizationId: scope.id } : null;

	const { overview, error, updatedAt, load, isRefreshing, liveStatus } = useOverviewSnapshot(place);
	const router = useRouter();

	const [creating, setCreating] = useState(false);

	const scopeLabel = scope?.organization ? `All projects in ${scope.name}` : "Projects shared with you";

	const creatable = workspaces.filter((workspace) => workspace.permissions.includes("projects.create") && workspace.permissions.includes("ownership.transfer"));
	const canCreate = creatable.length > 0;
	const canWorkspace = Boolean(scope?.organization?.permissions.includes("workspaces.create") && scope.organization.permissions.includes("ownership.transfer"));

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
			defaultParentId={creatable.find((item) => item.id === rememberedWorkspaceId(projects))?.id}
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
			<Page title='Overview'>
				<FirstRun canCreate={canCreate} canWorkspace={canWorkspace} onCreate={() => setCreating(true)} admin={{ channels: me.permissions.includes("settings.manage"), members: me.permissions.includes("members.manage") }} />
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
					<Link href={eventsHref(place)} className='button button--outline'>
						<IconActivity size={18} aria-hidden='true' />
						Events
					</Link>
				</>
			}
		>
			<BentoGrid className='lg:grid-cols-5'>
				{projects.length === 1 && <ContinueSetup projectId={projects[0].id} />}
				{overview && error && <StaleAlert updatedAt={updatedAt} liveStatus={liveStatus} onReconnect={() => void load()} />}

				{overview ? (
					<>
						<DeliveryAlert overview={overview} place={place} rulesHref={rulesHref} />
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
							<RecentExecutions rows={overview.recent} href={eventsHref(place)} />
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
									<Link href={eventsHref(place)} className='button button--secondary'>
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

type FirstRunProps = {
	canCreate: boolean;
	canWorkspace: boolean;
	onCreate: () => void;
	admin: { channels: boolean; members: boolean };
};

/** New instance: the real next steps instead of empty charts. */
function FirstRun({ canCreate, canWorkspace, onCreate, admin }: FirstRunProps) {
	if (!canCreate && canWorkspace)
		return (
			<EmptyState
				title='Create the first workspace'
				description='Projects live in workspaces, and this organization has none yet.'
				icon={<IconStack2 aria-hidden='true' />}
				action={
					<Link href='/workspaces' className='button button--primary'>
						Open workspaces
					</Link>
				}
			/>
		);

	if (!canCreate) return <EmptyState title='No projects shared with you' icon={<IconFolderPlus aria-hidden='true' />} />;

	return (
		<BentoGrid>
			<BentoGrid.Item span={8}>
				<SetupChecklist steps={firstRunSteps(onCreate)} />
			</BentoGrid.Item>
			<BentoGrid.Item span={4}>
				<div className='flex flex-col gap-4'>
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
														title: "Notification channels",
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

type SetupRoute = { id: string };

/** A single project that hasn't delivered an event yet keeps its setup checklist on the home page, with the way back to it. */
function ContinueSetup({ projectId }: { projectId: string }) {
	const doneKey = "payloadbay:project-setup-done:" + projectId;

	const [putAway, setPutAway] = useState(true);

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect -- the dismissal is stored in the browser, as on the project page
		setPutAway(window.localStorage.getItem(doneKey) === "1");
	}, [doneKey]);

	const delivered = useApiResource<{ items: unknown[] }>(putAway ? null : "/projects/" + projectId + "/events?limit=1&state=delivered");
	const routes = useApiResource<SetupRoute[]>(putAway || !delivered.data || delivered.data.items.length ? null : "/projects/" + projectId + "/endpoints");
	const destinations = useApiResource<Destination[]>(putAway || !delivered.data || delivered.data.items.length ? null : "/projects/" + projectId + "/target-groups");

	if (putAway || !routes.data || !destinations.data) return null;

	const projectHref = "/projects/" + projectId;
	const hasDestination = destinations.data.some(canDeliver);
	const hasRoute = routes.data.length > 0;

	const steps: SetupStep[] = [
		{ title: "Create a project", done: true, actions: [] },
		{
			title: "Add a destination",
			description: "Where events go: your app's webhook URL or a local app.",
			done: hasDestination,
			actions: [{ label: "Add destination", href: projectHref + "?new=destination" }],
		},
		{
			title: "Create a route",
			description: "Gives you a receiving URL for your webhook provider.",
			done: hasRoute,
			lockedReason: hasDestination ? undefined : "Add a destination first",
			actions: [{ label: "Create route", href: projectHref + "?new=route" }],
		},
		{
			title: "Send a test event",
			description: "See it arrive in your app.",
			done: false,
			lockedReason: hasRoute ? undefined : "Create a route first",
			actions: [{ label: "Continue in project", href: projectHref }],
		},
	];

	return (
		<BentoGrid.Item span={5}>
			<SetupChecklist
				steps={steps}
				onDismiss={() => {
					window.localStorage.setItem(doneKey, "1");
					setPutAway(true);
				}}
				headerAction={
					<Link href={projectHref} className='button button--sm button--secondary'>
						Continue setup
					</Link>
				}
			/>
		</BentoGrid.Item>
	);
}
