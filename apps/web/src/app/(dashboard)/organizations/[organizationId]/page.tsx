"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Label, Meter } from "@heroui/react";
import { IconFolderPlus, IconPlus, IconStack2, IconUserPlus } from "@tabler/icons-react";

import { api } from "@lib/api-client";
import { formatNumber, pluralize } from "@lib/format";
import type { OrganizationPolicy } from "@contracts/organization-policy";
import type { UsageReport } from "@contracts/usage";
import { useDashboard } from "@components/shell/dashboard-context";
import { rememberedWorkspaceId } from "@components/shell/dashboard-shell";
import { BentoGrid } from "@components/ui/bento-grid";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { ScopeActionsMenu } from "@components/scope-actions-menu";
import { Page } from "@components/ui/page-header";
import { EmptyState, NotFoundState } from "@components/ui/page-state";
import { ProblemAlert } from "@components/ui/problem-alert";
import { RefreshHint } from "@components/ui/refresh-hint";
import { StatusChip } from "@components/ui/status-chip";
import { DeliveryAlert, failureAlertsHref, KpiSkeletons, LinkList, ProjectList, RecentExecutions, RecentExecutionsSkeleton, StaleAlert, TrafficKpis, WidgetCard, WorkspaceTile, eventsHref, useOverviewSnapshot } from "@components/overview-widgets";

type MonthUsage = {
	usage: UsageReport;
	policy: OrganizationPolicy;
};

/** This calendar month's usage and the organization's limits; null while loading or when the viewer can't read them. */
function useMonthUsage(organizationId: string, enabled: boolean) {
	const [result, setResult] = useState<{ key: string; data: MonthUsage } | null>(null);

	useEffect(() => {
		if (!enabled) return;
		let active = true;
		const to = new Date();
		const from = new Date(to.getFullYear(), to.getMonth(), 1);
		const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });

		Promise.all([api<UsageReport>(`/organizations/${organizationId}/usage?${query}`), api<OrganizationPolicy>(`/organizations/${organizationId}/policy`)])
			.then(([usage, policy]) => {
				if (active) setResult({ key: organizationId, data: { usage, policy } });
			})
			.catch(() => undefined);

		return () => {
			active = false;
		};
	}, [organizationId, enabled]);

	return enabled && result?.key === organizationId ? result.data : null;
}

type UsageRowProps = {
	label: string;
	used: number;
	/** Null when there is no limit. */
	limit: number | null;
	unit: string;
	/** More than the limit is accepted and charged, so reaching it is no failure. */
	isCharged?: boolean;
};

/** One usage line: a meter against a finite limit, or just the count when there is none. */
function UsageRow({ label, used, limit, unit, isCharged = false }: UsageRowProps) {
	if (limit === null)
		return (
			<div className='flex min-w-0 items-baseline justify-between gap-3 text-sm'>
				<span className='truncate'>{label}</span>
				<span className='text-muted shrink-0 tabular-nums'>{formatNumber(used)}</span>
			</div>
		);

	const ratio = limit > 0 ? used / limit : used > 0 ? 1 : 0;
	const text = `${formatNumber(used)} of ${formatNumber(limit)}`;

	return (
		<Meter aria-label={label} className='w-full' color={ratio >= 1 && !isCharged ? "danger" : ratio >= 0.8 ? "warning" : "accent"} maxValue={Math.max(limit, 1)} minValue={0} value={Math.min(used, Math.max(limit, 1))} valueLabel={`${text} ${unit}`}>
			<Label className='text-sm font-normal'>{label}</Label>
			<Meter.Output className='text-muted text-sm tabular-nums'>{text}</Meter.Output>
			<Meter.Track>
				<Meter.Fill />
			</Meter.Track>
		</Meter>
	);
}

export default function OrganizationPage({ params }: { params: Promise<{ organizationId: string }> }) {
	const { organizationId } = use(params);

	const { organizations, workspaces, projects, reload } = useDashboard();
	const router = useRouter();

	// An empty organization has no traffic to show.
	const scoped = projects.some((project) => project.organization_id === organizationId);
	const place = scoped ? { organizationId } : null;

	const { overview, error, updatedAt, load, isRefreshing, liveStatus } = useOverviewSnapshot(place);

	const [dialog, setDialog] = useState<"workspace" | "project" | null>(null);

	const organization = organizations.find((item) => item.id === organizationId);

	const monthUsage = useMonthUsage(organizationId, Boolean(organization?.permissions.includes("metadata.read")));

	if (!organization) return <NotFoundState title='Organization not found' backHref='/organizations' backLabel='Back to organizations' />;

	const inOrganization = workspaces.filter((item) => item.organization_id === organizationId);
	const orgProjects = projects.filter((project) => project.organization_id === organizationId);
	const creatable = inOrganization.filter((item) => item.permissions.includes("projects.create") && item.permissions.includes("ownership.transfer"));
	const canWorkspace = organization.permissions.includes("workspaces.create") && organization.permissions.includes("ownership.transfer");
	const canProject = creatable.length > 0;
	const canInvite = organization.permissions.includes("members.manage");

	// Recent events and Usage share a row; either one alone takes the full width.
	const showRecent = orgProjects.length > 0 && Boolean(overview || !error);

	const projectCount = (workspaceId: string) => projects.filter((project) => project.workspace_id === workspaceId).length;

	return (
		<Page
			eyebrow='Organization'
			title={organization.name}
			description={`${pluralize(inOrganization.length, "workspace")} · ${pluralize(orgProjects.length, "project")}${scoped ? " · last 24 hours" : ""}`}
			actions={
				<>
					{scoped && <RefreshHint isRefreshing={isRefreshing} />}
					{scoped && <StatusChip domain='live' status={liveStatus} dot />}
					{canInvite && (
						<Link href={`/organizations/${organizationId}/members`} className='button button--secondary'>
							<IconUserPlus size={18} aria-hidden='true' />
							Invite members
						</Link>
					)}
					{canProject ? (
						<Button onPress={() => setDialog("project")}>
							<IconPlus size={18} aria-hidden='true' />
							New project
						</Button>
					) : (
						canWorkspace && (
							<Button onPress={() => setDialog("workspace")}>
								<IconPlus size={18} aria-hidden='true' />
								New workspace
							</Button>
						)
					)}
					<ScopeActionsMenu type='organization' id={organizationId} name={organization.name} permissions={organization.permissions} parentHref='/organizations' contents={`its ${pluralize(inOrganization.length, "workspace")} and ${pluralize(orgProjects.length, "project")}`} />
				</>
			}
		>
			<BentoGrid>
				{scoped && overview && error && <StaleAlert updatedAt={updatedAt} liveStatus={liveStatus} onReconnect={() => void load()} />}
				{scoped && overview && <DeliveryAlert overview={overview} place={place} rulesHref={failureAlertsHref(orgProjects, inOrganization)} />}
				{scoped && !overview && error && (
					<BentoGrid.Item>
						<ProblemAlert status='warning' title='Traffic summary unavailable' cause={error} action={{ label: "Try again", onPress: () => void load() }} />
					</BentoGrid.Item>
				)}
				{scoped && (overview ? <TrafficKpis overview={overview} show={["incoming", "accepted", "executions", "outgoing"]} span={3} /> : !error && <KpiSkeletons count={4} span={3} />)}

				<BentoGrid.Item span={7}>
					<WidgetCard title='Projects' description={pluralize(orgProjects.length, "project")} link={orgProjects.length ? { href: "/projects", label: "All projects" } : undefined}>
						{orgProjects.length ? <ProjectList projects={orgProjects} workspaces={workspaces} showWorkspace={inOrganization.length > 1} /> : <EmptyState bare title={canProject ? "Create the first project" : "No projects shared with you"} description={canProject ? "A project holds the routes that receive webhooks." : "Ask an organization admin for access."} icon={<IconFolderPlus aria-hidden='true' />} />}
					</WidgetCard>
				</BentoGrid.Item>

				<BentoGrid.Item span={5}>
					<WidgetCard
						title='Workspaces'
						description={pluralize(inOrganization.length, "workspace")}
						link={inOrganization.length ? { href: "/workspaces", label: "Manage" } : undefined}
						footer={
							canWorkspace &&
							canProject && (
								<Button size='sm' variant='ghost' onPress={() => setDialog("workspace")} className='text-muted -ml-2'>
									<IconPlus size={16} aria-hidden='true' />
									New workspace
								</Button>
							)
						}
					>
						{inOrganization.length ? (
							<LinkList
								label='Workspaces'
								items={inOrganization.map((item) => ({
									id: item.id,
									href: "/workspaces/" + item.id,
									leading: <WorkspaceTile />,
									title: item.name,
									detail: pluralize(projectCount(item.id), "project"),
								}))}
							/>
						) : (
							<EmptyState bare title='No workspaces shared with you' description='Ask an organization admin for access.' icon={<IconStack2 aria-hidden='true' />} />
						)}
					</WidgetCard>
				</BentoGrid.Item>

				{showRecent && <BentoGrid.Item span={monthUsage ? 7 : 12}>{overview ? <RecentExecutions rows={overview.recent} href={eventsHref(place)} description={`Latest events in ${organization.name}`} /> : <RecentExecutionsSkeleton description={`Latest events in ${organization.name}`} />}</BentoGrid.Item>}

				{monthUsage && (
					<BentoGrid.Item span={showRecent ? 5 : 12}>
						<WidgetCard title='Usage this month' link={{ href: `/organizations/${organizationId}/usage`, label: "Usage and limits" }}>
							<div className='flex min-w-0 flex-col gap-4'>
								<UsageRow label='Accepted requests' used={Number(monthUsage.usage.currentMonth.used)} limit={monthUsage.policy.plan?.monthlyEvents ?? null} unit='accepted requests' isCharged={Boolean(monthUsage.usage.currentMonth.extra)} />
								<UsageRow label='Projects' used={monthUsage.usage.resources.projects} limit={monthUsage.policy.limits.projects} unit='projects' />
								<UsageRow label='Workspaces' used={monthUsage.usage.resources.workspaces} limit={monthUsage.policy.limits.workspaces} unit='workspaces' />
							</div>
						</WidgetCard>
					</BentoGrid.Item>
				)}
			</BentoGrid>

			<CreateScopeDialog
				scope='workspace'
				isOpen={dialog === "workspace"}
				onClose={() => setDialog(null)}
				parentId={organizationId}
				onCreate={async ({ parentId, name, slug }) => {
					const workspace = await api<{ id: string }>("/workspaces", { method: "POST", json: { parentId, name, slug } });
					await reload();
					router.push("/workspaces/" + workspace.id);
				}}
			/>
			<CreateScopeDialog
				scope='project'
				isOpen={dialog === "project"}
				onClose={() => setDialog(null)}
				parents={creatable}
				defaultParentId={creatable.find((item) => item.id === rememberedWorkspaceId(orgProjects))?.id}
				parentLabel='Workspace'
				parentAriaLabel='Project workspace'
				onCreate={async ({ parentId, name, slug }) => {
					const project = await api<{ id: string }>("/projects", { method: "POST", json: { parentId, name, slug } });
					await reload();
					router.push("/projects/" + project.id);
				}}
			/>
		</Page>
	);
}
