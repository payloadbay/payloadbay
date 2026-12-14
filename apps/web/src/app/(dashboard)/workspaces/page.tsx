"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@heroui/react";
import { IconPlus, IconStack2 } from "@tabler/icons-react";

import { api } from "@lib/api-client";
import { pluralize } from "@lib/format";
import type { WorkspaceSummary } from "@types";
import { useDashboard } from "@components/shell/dashboard-context";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { rememberedOrganizationId } from "@components/shell/dashboard-shell";
import { FilterBar } from "@components/ui/filter-bar";
import { Page } from "@components/ui/page-header";
import { EmptyState } from "@components/ui/page-state";
import { ResourceTable } from "@components/ui/resource-table";
import { WorkspaceTile } from "@components/overview-widgets";

/** Search appears only once the list is long enough to need it. */
const filterThreshold = 6;

export default function WorkspacesPage() {
	const { organizations, workspaces, projects, reload } = useDashboard();
	const router = useRouter();

	const [query, setQuery] = useState("");
	const [open, setOpen] = useState(false);

	const owned = organizations.filter((item) => item.permissions.includes("workspaces.create") && item.permissions.includes("ownership.transfer"));
	const multipleOrganizations = new Set(workspaces.map((item) => item.organization_id)).size > 1;
	const visible = workspaces.filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()));

	const projectCount = (id: string) => projects.filter((project) => project.workspace_id === id).length;

	const organizationName = (id: string) => organizations.find((item) => item.id === id)?.name ?? "Workspace access only";

	return (
		<Page
			title='Workspaces'
			description={pluralize(workspaces.length, "workspace")}
			actions={
				owned.length > 0 && (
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
					...(multipleOrganizations
						? [
								{
									id: "organization",
									label: "Organization",
									width: 220,
									optional: true,
									render: (item: WorkspaceSummary) => <span className='text-muted truncate'>{organizationName(item.organization_id)}</span>,
								},
							]
						: []),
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
					detail: [multipleOrganizations ? organizationName(item.organization_id) : "", pluralize(projectCount(item.id), "project")].filter(Boolean).join(" · "),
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
						<EmptyState title='No workspaces shared with you' icon={<IconStack2 aria-hidden='true' />} />
					)
				}
			/>

			<CreateScopeDialog
				scope='workspace'
				isOpen={open}
				onClose={() => setOpen(false)}
				parents={owned}
				defaultParentId={owned.find((item) => item.id === rememberedOrganizationId())?.id}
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
