"use client";

import { use, useState } from "react";
import { Button, TextField, Input, Table } from "@heroui/react";

import { IconChevronRight, IconFolders } from "@tabler/icons-react";
import { useDashboard } from "@components/shell/dashboard-context";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState } from "@components/ui/page-state";
import { api } from "@lib/api-client";

export default function OrganizationPage({ params }: { params: Promise<{ organizationId: string }> }) {
	const { organizationId } = use(params);

	const { organizations, workspaces, projects, reload } = useDashboard();

	const [query, setQuery] = useState("");
	const [open, setOpen] = useState(false);

	const organization = organizations.find((item) => item.id === organizationId);
	const inOrganization = workspaces.filter((item) => item.organization_id === organizationId);
	const canCreate = Boolean(organization?.permissions.includes("workspaces.create") && organization.permissions.includes("ownership.transfer"));

	if (!organization) return <ErrorState title='Organization unavailable' description='It may have been removed, or you may no longer have access to it.' />;

	return (
		<Page eyebrow='Organization' title={organization.name} description='Choose a workspace to manage its projects, members and shared settings.' actions={canCreate && <Button onPress={() => setOpen(true)}>Create workspace</Button>}>
			<TextField aria-label='Search workspaces' value={query} onChange={setQuery} className='max-w-sm'>
				<Input variant='secondary' placeholder='Search workspaces…' />
			</TextField>
			{inOrganization.length > 0 && (
				<Table>
					<Table.ScrollContainer>
						<Table.Content aria-label='Workspaces' className='w-full'>
							<Table.Header>
								<Table.Column isRowHeader>Workspace</Table.Column>
								<Table.Column>Accessible projects</Table.Column>
								<Table.Column aria-label='Open resource' className='w-12 text-right' />
							</Table.Header>
							<Table.Body>
								{inOrganization
									.filter((item) => item.name.toLowerCase().includes(query.toLowerCase()))
									.map((item) => (
										<Table.Row id={item.id} key={item.id} href={"/workspaces/" + item.id}>
											<Table.Cell>
												<span className='flex items-center justify-between gap-3'>{item.name}</span>
											</Table.Cell>
											<Table.Cell>{projects.filter((project) => project.workspace_id === item.id).length}</Table.Cell>
											<Table.Cell className='w-12 text-right'>
												<IconChevronRight size={18} aria-hidden='true' className='text-muted ml-auto' />
											</Table.Cell>
										</Table.Row>
									))}
							</Table.Body>
						</Table.Content>
					</Table.ScrollContainer>
				</Table>
			)}
			{!inOrganization.length && <EmptyState title='No workspaces available' description='Project-only access does not grant workspace access. Ask an administrator to add you to a workspace.' icon={<IconFolders aria-hidden='true' />} />}
			<CreateScopeDialog
				scope='workspace'
				isOpen={open}
				onClose={() => setOpen(false)}
				parentId={organizationId}
				onCreate={async ({ parentId, name, slug }) => {
					await api("/workspaces", { method: "POST", json: { parentId, name, slug } });
					await reload();
				}}
			/>
		</Page>
	);
}
