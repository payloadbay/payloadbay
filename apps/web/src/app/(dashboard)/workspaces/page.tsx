"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@heroui/react";
import { IconPlus, IconStack2 } from "@tabler/icons-react";

import { api } from "@lib/api-client";
import { pluralize } from "@lib/format";
import type { WorkspaceSummary } from "@types";
import { useDashboard, useOrganizationScope } from "@components/shell/dashboard-context";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { FilterBar } from "@components/ui/filter-bar";
import { Page } from "@components/ui/page-header";
import { EmptyState } from "@components/ui/page-state";
import { ResourceTable } from "@components/ui/resource-table";
import { WorkspaceTile } from "@components/overview-widgets";

/** Search appears only once the list is long enough to need it. */
const filterThreshold = 6;

export default function WorkspacesPage() {
	const { organizations, reload } = useDashboard();
	const scope = useOrganizationScope();

	const workspaces = scope?.workspaces ?? [];
	const projects = scope?.projects ?? [];

	const router = useRouter();

	const [query, setQuery] = useState("");
	const [open, setOpen] = useState(false);

	const owned = organizations.filter((item) => item.permissions.includes("workspaces.create") && item.permissions.includes("ownership.transfer"));
	const canCreate = owned.some((item) => item.id === scope?.id);
	const visible = workspaces.filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()));

	const projectCount = (id: string) => projects.filter((project) => project.workspace_id === id).length;

	return (
		<Page
			title='Workspaces'
			description={pluralize(workspaces.length, "workspace")}
			actions={
				canCreate && (
					<Button onPress={() => setOpen(true)}>
						<IconPlus size={18} aria-hidden='true' />
						New workspace
					</Button>
				)
			}
		>
			{(workspaces.length > filterThreshold || query) && <FilterBar search={{ value: query, onChange: setQuery, placeholder: "Search workspaces" }} />}

			<ResourceTable<WorkspaceSummary>
				label='Workspaces'
				rows={visible}
				getId={(item) => item.id}
				getHref={(item) => "/workspaces/" + item.id}
				columns={[
					{
						id: "workspace",
						label: "Workspace",
						render: (item) => (
							<>
								<WorkspaceTile />
								<span className='truncate font-medium'>{item.name}</span>
							</>
						),
					},
					{
						id: "projects",
						label: "Projects",
						width: 128,
						align: "end",
						render: (item) => <span className='tabular-nums'>{projectCount(item.id)}</span>,
					},
				]}
				mobile={(item) => ({
					leading: <WorkspaceTile />,
					title: item.name,
					detail: pluralize(projectCount(item.id), "project"),
				})}
				empty={
					query ? (
						<EmptyState
							title='No workspaces match'
							description={`“${query}”`}
							action={
								<Button variant='secondary' onPress={() => setQuery("")}>
									Clear search
								</Button>
							}
						/>
					) : (
						<EmptyState title={canCreate ? "Create the first workspace" : "No workspaces shared with you"} description={canCreate ? "A workspace groups projects and carries their members." : undefined} icon={<IconStack2 aria-hidden='true' />} />
					)
				}
			/>

			<CreateScopeDialog
				scope='workspace'
				isOpen={open}
				onClose={() => setOpen(false)}
				parents={owned}
				defaultParentId={scope?.id}
				parentLabel='Organization'
				onCreate={async ({ parentId, name, slug }) => {
					const workspace = await api<{ id: string }>("/workspaces", { method: "POST", json: { parentId, name, slug } });
					await reload();
					router.push("/workspaces/" + workspace.id);
				}}
			/>
		</Page>
	);
}
