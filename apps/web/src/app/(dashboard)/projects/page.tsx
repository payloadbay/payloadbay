"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button, Card } from "@heroui/react";
import { IconChevronRight, IconFolder, IconFolderPlus, IconPlus, IconStack2 } from "@tabler/icons-react";

import { api } from "@lib/api-client";
import { pluralize } from "@lib/format";
import type { ProjectSummary } from "@types";
import { useDashboard, useOrganizationScope } from "@components/shell/dashboard-context";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { rememberedWorkspaceId } from "@components/shell/dashboard-shell";
import { FilterBar, FilterSelect } from "@components/ui/filter-bar";
import { Page } from "@components/ui/page-header";
import { EmptyState } from "@components/ui/page-state";
import { ResourceTable } from "@components/ui/resource-table";

/** Search and the workspace filter appear only once there is something to narrow down. */
const filterThreshold = 6;

type ProjectTileProps = {
	/** `table` is the compact tile beside the name; `card` is the 40 px tile of a phone card row. */
	size?: "table" | "card";
};

function ProjectTile({ size = "table" }: ProjectTileProps) {
	return (
		<span aria-hidden='true' className={`bg-accent-soft text-accent-soft-foreground flex shrink-0 items-center justify-center ${size === "card" ? "size-10 rounded-xl" : "size-8 rounded-lg"}`}>
			<IconFolder size={size === "card" ? 18 : 16} />
		</span>
	);
}

export default function ProjectsPage() {
	const { organizations, reload } = useDashboard();
	const scope = useOrganizationScope();

	const projects = scope?.projects ?? [];
	const workspaces = scope?.workspaces ?? [];

	const router = useRouter();
	const pathname = usePathname();
	const search = useSearchParams();

	const [dialog, setDialog] = useState<"workspace" | "project" | null>(null);

	const query = search.get("q") ?? "";
	const filter = search.get("workspace") ?? "";

	function setParam(key: string, value: string) {
		const next = new URLSearchParams(search.toString());
		if (value) next.set(key, value);
		else next.delete(key);
		router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
	}

	const creatable = workspaces.filter((item) => item.permissions.includes("projects.create") && item.permissions.includes("ownership.transfer"));
	const ownedOrganizations = organizations.filter((item) => item.permissions.includes("workspaces.create") && item.permissions.includes("ownership.transfer"));
	const canProject = creatable.length > 0;
	const canWorkspace = ownedOrganizations.some((item) => item.id === scope?.id);

	const workspaceIds = new Set(projects.map((project) => project.workspace_id));
	const showFilters = projects.length > filterThreshold || workspaceIds.size > 1 || Boolean(query || filter);
	const filterWorkspace = workspaces.find((item) => item.id === filter);

	const visible = projects.filter((project) => (!filter || project.workspace_id === filter) && project.name.toLowerCase().includes(query.trim().toLowerCase()));

	// Group by workspace while every workspace is shown; a single workspace needs no group headers.
	const groups = !filter && workspaceIds.size > 1 ? workspaces.filter((item) => visible.some((project) => project.workspace_id === item.id)).map((item) => ({ workspace: item, rows: visible.filter((project) => project.workspace_id === item.id) })) : [{ workspace: undefined, rows: visible }];
	const ungrouped = !filter && workspaceIds.size > 1 ? visible.filter((project) => !workspaces.some((item) => item.id === project.workspace_id)) : [];

	// The filters go, the organization a link asked for stays.
	const clearFilters = () => router.replace(search.get("organization") ? `${pathname}?organization=${search.get("organization")}` : pathname, { scroll: false });

	const table = (rows: ProjectSummary[], label: string) => (
		<ResourceTable<ProjectSummary>
			label={label}
			rows={rows}
			getId={(project) => project.id}
			getHref={(project) => "/projects/" + project.id}
			columns={[
				{
					id: "project",
					label: "Project",
					render: (project) => (
						<>
							<ProjectTile />
							<span className='flex min-w-0 flex-col'>
								<span className='truncate font-medium'>{project.name}</span>
								<span className='text-muted truncate font-mono text-xs'>{project.slug}</span>
							</span>
						</>
					),
				},
				...(groups.length === 1
					? [
							{
								id: "workspace",
								label: "Workspace",
								width: 240,
								optional: true,
								render: (project: ProjectSummary) => <span className='text-muted truncate'>{workspaces.find((item) => item.id === project.workspace_id)?.name ?? "Project access only"}</span>,
							},
						]
					: []),
			]}
			mobile={(project) => ({
				leading: <ProjectTile size='card' />,
				title: project.name,
				detail: (
					<>
						<span className='truncate font-mono'>{project.slug}</span>
						{groups.length === 1 && <span className='shrink-0'>· {workspaces.find((item) => item.id === project.workspace_id)?.name ?? "Project access only"}</span>}
					</>
				),
			})}
		/>
	);

	return (
		<Page
			title='Projects'
			description={workspaceIds.size > 1 ? `${pluralize(projects.length, "project")} in ${pluralize(workspaceIds.size, "workspace")}` : pluralize(projects.length, "project")}
			actions={
				canProject ? (
					<Button onPress={() => setDialog("project")}>
						<IconPlus size={18} aria-hidden='true' />
						New project
					</Button>
				) : (
					canWorkspace && (
						<Button variant='secondary' onPress={() => setDialog("workspace")}>
							<IconPlus size={18} aria-hidden='true' />
							New workspace
						</Button>
					)
				)
			}
		>
			{showFilters && (
				<FilterBar search={{ value: query, onChange: (value) => setParam("q", value), placeholder: "Search projects" }} active={filterWorkspace ? [{ id: "workspace", label: `Workspace: ${filterWorkspace.name}`, onRemove: () => setParam("workspace", "") }] : []} onClearAll={clearFilters}>
					{workspaces.length > 1 && <FilterSelect label='Workspace' value={filter} options={[{ id: "", label: "All workspaces" }, ...workspaces.map((item) => ({ id: item.id, label: item.name }))]} onChange={(value) => setParam("workspace", value)} />}
				</FilterBar>
			)}

			{!projects.length ? (
				<EmptyState
					title={canProject ? "Create the first project" : canWorkspace ? "Create the first workspace" : "No projects shared with you"}
					description={canProject ? "A project holds the routes that receive webhooks and the destinations they relay to." : canWorkspace ? "Projects live in workspaces, and this organization has none yet." : "Ask an organization admin for access."}
					icon={<IconFolderPlus aria-hidden='true' />}
					action={
						canProject && (
							<Button onPress={() => setDialog("project")}>
								<IconPlus size={18} aria-hidden='true' />
								New project
							</Button>
						)
					}
				/>
			) : !visible.length ? (
				<EmptyState
					title='No projects match'
					description={[query && `“${query}”`, filterWorkspace && `in ${filterWorkspace.name}`].filter(Boolean).join(" ") || "Try other filters."}
					action={
						<Button variant='secondary' onPress={clearFilters}>
							Clear all filters
						</Button>
					}
				/>
			) : groups.length === 1 ? (
				table(visible, "Projects")
			) : (
				<div className='flex flex-col gap-6'>
					{groups.map(({ workspace, rows }) => (
						<section key={workspace!.id} aria-labelledby={`group-${workspace!.id}`} className='flex min-w-0 flex-col gap-2'>
							<div className='flex min-w-0 items-center gap-2'>
								<h2 id={`group-${workspace!.id}`} className='min-w-0 truncate text-sm font-semibold'>
									{workspace!.name}
								</h2>
								<span className='text-muted shrink-0 text-sm'>· {pluralize(rows.length, "project")}</span>
								<Link href={"/workspaces/" + workspace!.id} className='text-accent ml-auto flex shrink-0 items-center gap-1 text-sm'>
									Open workspace
									<IconChevronRight size={16} aria-hidden='true' />
								</Link>
							</div>
							{table(rows, `Projects in ${workspace!.name}`)}
						</section>
					))}
					{ungrouped.length > 0 && table(ungrouped, "Projects with direct access")}
				</div>
			)}

			{canWorkspace && canProject && workspaces.length <= 1 && (
				<Card variant='transparent' className='border-border flex-row flex-wrap items-center gap-4 border p-4'>
					<span aria-hidden='true' className='bg-surface-tertiary text-muted flex size-9 shrink-0 items-center justify-center rounded-xl'>
						<IconStack2 size={18} />
					</span>
					<div className='min-w-0 flex-[1_1_14rem]'>
						<p className='font-medium'>Need to separate teams or environments?</p>
						<p className='text-muted text-sm'>Workspaces group projects and carry their own members, shared code and notification rules.</p>
					</div>
					<Button size='sm' variant='secondary' onPress={() => setDialog("workspace")} className='shrink-0'>
						<IconPlus size={16} aria-hidden='true' />
						New workspace
					</Button>
				</Card>
			)}

			<CreateScopeDialog
				scope='workspace'
				isOpen={dialog === "workspace"}
				onClose={() => setDialog(null)}
				parents={ownedOrganizations}
				defaultParentId={scope?.id}
				parentLabel='Organization'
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
				defaultParentId={filter || creatable.find((item) => item.id === rememberedWorkspaceId(projects))?.id}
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
