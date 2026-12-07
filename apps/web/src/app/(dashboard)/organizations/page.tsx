"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@heroui/react";
import { IconBuildingCommunity, IconPlus } from "@tabler/icons-react";

import { api } from "@lib/api-client";
import { pluralize } from "@lib/format";
import type { OrganizationSummary } from "@types";
import { useDashboard } from "@components/shell/dashboard-context";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { FilterBar } from "@components/ui/filter-bar";
import { Page } from "@components/ui/page-header";
import { EmptyState } from "@components/ui/page-state";
import { ResourceTable } from "@components/ui/resource-table";
import { ScopeAvatar } from "@components/overview-widgets";

/** Search appears only once the list is long enough to need it. */
const filterThreshold = 6;

export default function OrganizationsPage() {
	const { me, organizations, workspaces, projects, reload } = useDashboard();
	const router = useRouter();

	const [query, setQuery] = useState("");
	const [open, setOpen] = useState(false);

	const canCreate = me.permissions.includes("organizations.create") && me.permissions.includes("ownership.transfer");
	const visible = organizations.filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()));

	const workspaceCount = (id: string) => workspaces.filter((workspace) => workspace.organization_id === id).length;

	const projectCount = (id: string) => projects.filter((project) => project.organization_id === id).length;

	return (
		<Page
			title='Organizations'
			description={pluralize(organizations.length, "organization")}
			actions={
				canCreate && (
					<Button onPress={() => setOpen(true)}>
						<IconPlus size={18} aria-hidden='true' />
						New organization
					</Button>
				)
			}
		>
			{(organizations.length > filterThreshold || query) && <FilterBar search={{ value: query, onChange: setQuery, placeholder: "Search organizations" }} />}

			<ResourceTable<OrganizationSummary>
				label='Organizations'
				rows={visible}
				getId={(item) => item.id}
				getHref={(item) => "/organizations/" + item.id}
				columns={[
					{
						id: "organization",
						label: "Organization",
						render: (item) => (
							<>
								<ScopeAvatar name={item.name} />
								<span className='truncate font-medium'>{item.name}</span>
							</>
						),
					},
					{
						id: "workspaces",
						label: "Workspaces",
						width: 128,
						align: "end",
						render: (item) => <span className='tabular-nums'>{workspaceCount(item.id)}</span>,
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
					leading: <ScopeAvatar name={item.name} />,
					title: item.name,
					detail: `${pluralize(workspaceCount(item.id), "workspace")} · ${pluralize(projectCount(item.id), "project")}`,
				})}
				empty={
					query ? (
						<EmptyState
							title='No organizations match'
							description={`“${query}”`}
							action={
								<Button variant='secondary' onPress={() => setQuery("")}>
									Clear search
								</Button>
							}
						/>
					) : (
						<EmptyState title='No organizations shared with you' description='Ask an instance admin to add you to an organization.' icon={<IconBuildingCommunity aria-hidden='true' />} />
					)
				}
			/>

			<CreateScopeDialog
				scope='organization'
				isOpen={open}
				onClose={() => setOpen(false)}
				onCreate={async ({ name, slug }) => {
					const organization = await api<{ id?: string }>("/organizations", { method: "POST", json: { parentId: me.instanceId, name, slug } });
					await reload();
					if (organization?.id) router.push("/organizations/" + organization.id);
				}}
			/>
		</Page>
	);
}
