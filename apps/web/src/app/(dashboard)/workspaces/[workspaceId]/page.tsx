"use client";

import { use, useState, type ComponentType } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Chip } from "@heroui/react";
import { IconBellBolt, IconChevronRight, IconClipboardList, IconCode, IconFolderPlus, IconKey, IconPlus, IconShieldCheck, IconUsers } from "@tabler/icons-react";

import { api } from "@lib/api-client";
import { useApiResource } from "@lib/use-api-resource";
import { pluralize } from "@lib/format";
import { useDashboard } from "@components/shell/dashboard-context";
import { BentoGrid } from "@components/ui/bento-grid";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { ScopeActionsMenu } from "@components/scope-actions-menu";
import { Page } from "@components/ui/page-header";
import { EmptyState, NotFoundState } from "@components/ui/page-state";
import { ProblemAlert } from "@components/ui/problem-alert";
import { RefreshHint } from "@components/ui/refresh-hint";
import { StatusChip } from "@components/ui/status-chip";
import { DeliveryAlert, KpiSkeletons, ProjectList, StaleAlert, TrafficKpis, WidgetCard, useOverviewSnapshot } from "@components/overview-widgets";

type SetupRow = {
	id: string;
	label: string;
	href: string;
	icon: ComponentType<{ size?: number; className?: string; "aria-hidden"?: "true" }>;
	state?: string;
	recommended?: boolean;
};

export default function WorkspacePage({ params }: { params: Promise<{ workspaceId: string }> }) {
	const { workspaceId } = use(params);

	const { workspaces, projects, reload } = useDashboard();

	// An empty workspace has no traffic to show.
	const scoped = projects.some((project) => project.workspace_id === workspaceId);
	const place = scoped ? { workspaceId } : null;

	const { overview, error, updatedAt, load, isRefreshing, liveStatus } = useOverviewSnapshot(place);
	const router = useRouter();

	const [open, setOpen] = useState(false);

	const workspace = workspaces.find((item) => item.id === workspaceId);
	const permissions = workspace?.permissions ?? [];
	const canMembers = permissions.includes("members.manage");
	const canRules = permissions.includes("notifications.rules.manage");

	// Setup rows show their state in a few words when the viewer may read it.
	const members = useApiResource<unknown[]>(canMembers ? `/members?scopeType=workspace&scopeId=${workspaceId}` : null);
	const rules = useApiResource<unknown[]>(canRules ? `/workspaces/${workspaceId}/notification-rules` : null);

	const counts = { members: members.data?.length, rules: rules.data?.length };

	if (!workspace) return <NotFoundState title='Workspace not found' backHref='/workspaces' backLabel='Back to workspaces' />;

	const visible = projects.filter((project) => project.workspace_id === workspaceId);
	const canCreate = permissions.includes("projects.create") && permissions.includes("ownership.transfer");
	// New projects bring their own rule, so a workspace rule is only suggested while a project has none.
	const uncovered = visible.some((project) => !project.has_alert_rule);

	const setup: SetupRow[] = [
		...(canMembers
			? [
					{
						id: "members",
						label: "Members",
						href: `/workspaces/${workspaceId}/members`,
						icon: IconUsers,
						state: counts.members === undefined ? undefined : pluralize(counts.members, "member"),
					},
				]
			: []),
		...(canRules
			? [
					{
						id: "rules",
						label: "Notification rules",
						href: `/workspaces/${workspaceId}/notifications`,
						icon: IconBellBolt,
						state: counts.rules === undefined ? undefined : counts.rules ? pluralize(counts.rules, "rule") : "None",
						recommended: counts.rules === 0 && uncovered,
					},
				]
			: []),
		...(permissions.includes("endpoints.configure")
			? [
					{
						id: "protection",
						label: "Request protection",
						href: `/workspaces/${workspaceId}/protection`,
						icon: IconShieldCheck,
					},
				]
			: []),
		...(permissions.includes("code.read")
			? [
					{
						id: "code",
						label: "Shared code",
						href: `/code/workspace/${workspaceId}`,
						icon: IconCode,
					},
				]
			: []),
		...(permissions.includes("tokens.manage")
			? [
					{
						id: "api-keys",
						label: "API keys",
						href: `/workspaces/${workspaceId}/api-keys`,
						icon: IconKey,
					},
				]
			: []),
		...(permissions.includes("audit.read")
			? [
					{
						id: "audit",
						label: "Audit log",
						href: `/workspaces/${workspaceId}/audit`,
						icon: IconClipboardList,
					},
				]
			: []),
	];

	return (
		<Page
			eyebrow='Workspace'
			title={workspace.name}
			description={`${pluralize(visible.length, "project")}${scoped ? " · last 24 hours" : ""}`}
			actions={
				<>
					{scoped && <RefreshHint isRefreshing={isRefreshing} />}
					{scoped && <StatusChip domain='live' status={liveStatus} dot />}
					{canCreate && (
						<Button onPress={() => setOpen(true)}>
							<IconPlus size={18} aria-hidden='true' />
							New project
						</Button>
					)}
					<ScopeActionsMenu type='workspace' id={workspaceId} name={workspace.name} permissions={workspace.permissions} parentHref={`/organizations/${workspace.organization_id}`} contents={`its ${pluralize(visible.length, "project")}`} />
				</>
			}
		>
			<BentoGrid>
				{scoped && overview && error && <StaleAlert updatedAt={updatedAt} liveStatus={liveStatus} onReconnect={() => void load()} />}
				{scoped && overview && <DeliveryAlert overview={overview} place={place} rulesHref={canRules && uncovered ? `/workspaces/${workspaceId}/notifications` : undefined} rulesLabel='Add notification rule' />}
				{scoped &&
					(overview ? (
						<TrafficKpis overview={overview} show={["incoming", "accepted", "executions", "outgoing"]} span={3} />
					) : error ? (
						<BentoGrid.Item>
							<ProblemAlert status='warning' title='Traffic summary unavailable' cause={error} action={{ label: "Try again", onPress: () => void load() }} />
						</BentoGrid.Item>
					) : (
						<KpiSkeletons count={4} span={3} />
					))}

				<BentoGrid.Item span={setup.length ? 7 : 12}>
					<WidgetCard
						title='Projects'
						description={pluralize(visible.length, "project")}
						link={visible.length > 5 ? { href: `/projects?workspace=${workspaceId}`, label: "All projects" } : undefined}
						footer={
							canCreate &&
							visible.length > 0 && (
								<Button size='sm' variant='ghost' onPress={() => setOpen(true)} className='text-muted -ml-2'>
									<IconPlus size={16} aria-hidden='true' />
									New project
								</Button>
							)
						}
					>
						{visible.length ? (
							<ProjectList projects={visible} workspaces={workspaces} showWorkspace={false} limit={visible.length > 5 ? 5 : visible.length} />
						) : (
							<EmptyState
								bare
								title={canCreate ? "Create the first project" : "No projects shared with you"}
								description={canCreate ? "A project holds the routes that receive webhooks." : "Ask a workspace admin for access."}
								icon={<IconFolderPlus aria-hidden='true' />}
								action={
									canCreate && (
										<Button variant='secondary' onPress={() => setOpen(true)}>
											New project
										</Button>
									)
								}
							/>
						)}
					</WidgetCard>
				</BentoGrid.Item>

				{setup.length > 0 && (
					<BentoGrid.Item span={5}>
						<WidgetCard title='Workspace setup'>
							<ul aria-label='Workspace setup' className='-mx-2 flex flex-col'>
								{setup.map((row) => {
									const Icon = row.icon;

									return (
										<li key={row.id}>
											<Link href={row.href} className='hover:bg-default active:bg-default flex min-h-11 min-w-0 items-center gap-3 rounded-xl px-2 py-2'>
												<Icon size={18} aria-hidden='true' className='text-muted shrink-0' />
												<span className='min-w-0 flex-1 truncate text-sm font-medium'>{row.label}</span>
												{row.recommended && (
													<Chip size='sm' variant='soft' color='accent' className='shrink-0'>
														<Chip.Label>Recommended</Chip.Label>
													</Chip>
												)}
												{row.state && <span className='text-muted shrink-0 text-xs'>{row.state}</span>}
												<IconChevronRight size={16} aria-hidden='true' className='text-muted shrink-0' />
											</Link>
										</li>
									);
								})}
							</ul>
						</WidgetCard>
					</BentoGrid.Item>
				)}
			</BentoGrid>
			<CreateScopeDialog
				scope='project'
				isOpen={open}
				onClose={() => setOpen(false)}
				parentId={workspaceId}
				onCreate={async ({ parentId, name, slug }) => {
					const project = await api<{ id: string }>("/projects", { method: "POST", json: { parentId, name, slug } });
					await reload();
					router.push("/projects/" + project.id);
				}}
			/>
		</Page>
	);
}
