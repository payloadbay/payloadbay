"use client";

import { useState } from "react";
import { Button, TextField, Label, Input, Table, Select, ListBox } from "@heroui/react";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { EmptyState } from "@components/ui/page-state";
import { Page } from "@components/ui/page-header";
import { IconFolderPlus, IconChevronRight } from "@tabler/icons-react";
import { useDashboard } from "@components/shell/dashboard-context";
import { api } from "@lib/api-client";

export default function DashboardPage() {
	const { organizations, workspaces, projects, reload } = useDashboard();

	const [form, setForm] = useState<"workspace" | "project" | null>(null);
	const [filter, setFilter] = useState("");
	const [query, setQuery] = useState("");

	const owned = workspaces.filter((w) => w.permissions.includes("projects.create") && w.permissions.includes("ownership.transfer"));
	const ownedOrganizations = organizations.filter((item) => item.permissions.includes("workspaces.create") && item.permissions.includes("ownership.transfer"));
	const canWorkspace = ownedOrganizations.length > 0;
	const visible = projects.filter((p) => (!filter || p.workspace_id === filter) && p.name.toLowerCase().includes(query.toLowerCase()));

	function open(next: "workspace" | "project") {
		setForm(next);
	}

	return (
		<Page
			title='Projects'
			description='Choose a project to manage its routes and events.'
			actions={
				<>
					{canWorkspace && (
						<Button variant='secondary' onPress={() => open("workspace")}>
							Create workspace
						</Button>
					)}
					{owned.length > 0 && (
						<Button onPress={() => open("project")}>
							<IconFolderPlus size={18} aria-hidden='true' />
							Create project
						</Button>
					)}
				</>
			}
		>
			<TextField aria-label='Search projects' value={query} onChange={setQuery} className='max-w-sm'>
				<Input variant='secondary' placeholder='Search projects…' />
			</TextField>
			{workspaces.length > 0 && (
				<Select variant='secondary' className='max-w-sm' fullWidth id='workspace-filter' aria-label='Workspace' value={filter} onChange={(key) => setFilter(String(key ?? ""))}>
					<Label htmlFor='workspace-filter'>Workspace</Label>
					<Select.Trigger>
						<Select.Value />
						<Select.Indicator />
					</Select.Trigger>
					<Select.Popover>
						<ListBox>
							<ListBox.Item id=''>
								All accessible projects
								<ListBox.ItemIndicator />
							</ListBox.Item>
							{workspaces.map((w) => (
								<ListBox.Item key={w.id} id={w.id}>
									{w.name}
									<ListBox.ItemIndicator />
								</ListBox.Item>
							))}
						</ListBox>
					</Select.Popover>
				</Select>
			)}
			{form === "workspace" && (
				<CreateScopeDialog
					scope='workspace'
					isOpen
					onClose={() => setForm(null)}
					parents={ownedOrganizations}
					parentLabel='Organization'
					onCreate={async ({ parentId, name, slug }) => {
						await api("/workspaces", { method: "POST", json: { parentId, name, slug } });
						await reload();
					}}
				/>
			)}
			{form === "project" && (
				<CreateScopeDialog
					scope='project'
					isOpen
					onClose={() => setForm(null)}
					parents={owned}
					parentLabel='Workspace'
					parentAriaLabel='Project workspace'
					onCreate={async ({ parentId, name, slug }) => {
						await api("/projects", { method: "POST", json: { parentId, name, slug } });
						await reload();
					}}
				/>
			)}
			{visible.length ? (
				<Table>
					<Table.ScrollContainer>
						<Table.Content aria-label='Projects' className='w-full table-fixed'>
							<Table.Header>
								<Table.Column isRowHeader>Project</Table.Column>
								<Table.Column className='hidden sm:table-cell'>Workspace</Table.Column>
								<Table.Column aria-label='Open project' className='w-12' />
							</Table.Header>
							<Table.Body items={visible}>
								{(project) => (
									<Table.Row id={project.id} href={"/projects/" + project.id}>
										<Table.Cell>
											<span className='block break-all font-medium'>{project.name}</span>
											<span className='text-muted mt-1 block text-xs sm:hidden'>{workspaces.find((workspace) => workspace.id === project.workspace_id)?.name ?? "Workspace"}</span>
											<span className='text-muted mt-1 hidden text-xs sm:block'>{project.slug}</span>
										</Table.Cell>
										<Table.Cell className='hidden sm:table-cell'>{workspaces.find((workspace) => workspace.id === project.workspace_id)?.name ?? "Workspace"}</Table.Cell>
										<Table.Cell>
											<IconChevronRight size={18} aria-hidden='true' />
										</Table.Cell>
									</Table.Row>
								)}
							</Table.Body>
						</Table.Content>
					</Table.ScrollContainer>
				</Table>
			) : (
				<EmptyState title='No projects here yet' description={owned.length ? "Create a project to configure your first ingress route." : "Ask your administrator to give you access to a project."} icon={<IconFolderPlus aria-hidden='true' />} />
			)}
		</Page>
	);
}
