"use client";

import Link from "next/link";
import { IconBuilding, IconChevronRight } from "@tabler/icons-react";
import { useState } from "react";
import { Button, TextField, Input, Table } from "@heroui/react";

import { useDashboard } from "@components/shell/dashboard-context";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { Page } from "@components/ui/page-header";
import { EmptyState } from "@components/ui/page-state";
import { api } from "@lib/api-client";

export default function OrganizationsPage() {
	const { me, organizations, workspaces, reload } = useDashboard();

	const [query, setQuery] = useState("");
	const [open, setOpen] = useState(false);

	const canCreate = me.permissions.includes("organizations.create") && me.permissions.includes("ownership.transfer");

	return (
		<Page title='Organizations' description='Choose an organization to manage its workspaces, members and shared code.' actions={canCreate && <Button onPress={() => setOpen(true)}>Create organization</Button>}>
			<TextField aria-label='Search organizations' value={query} onChange={setQuery} className='max-w-sm'>
				<Input variant='secondary' placeholder='Search organizations…' />
			</TextField>
			{organizations.length > 0 && (
				<Table>
					<Table.ScrollContainer>
						<Table.Content aria-label='Organizations' className='w-full'>
							<Table.Header>
								<Table.Column isRowHeader>Organization</Table.Column>
								<Table.Column>Accessible workspaces</Table.Column>
								<Table.Column aria-label='Open resource' className='w-12 text-right' />
							</Table.Header>
							<Table.Body>
								{organizations
									.filter((item) => item.name.toLowerCase().includes(query.toLowerCase()))
									.map((item) => (
										<Table.Row id={item.id} key={item.id} href={"/organizations/" + item.id}>
											<Table.Cell>
												<Link href={"/organizations/" + item.id} className='flex items-center justify-between gap-3 font-medium'>
													{item.name}
												</Link>
											</Table.Cell>
											<Table.Cell>{workspaces.filter((workspace) => workspace.organization_id === item.id).length}</Table.Cell>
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
			{!organizations.length && <EmptyState title='No organizations available' description='Workspace-only or project-only access does not grant organization access.' icon={<IconBuilding aria-hidden='true' />} />}
			<CreateScopeDialog
				scope='organization'
				isOpen={open}
				onClose={() => setOpen(false)}
				onCreate={async ({ name, slug }) => {
					await api("/organizations", { method: "POST", json: { parentId: me.instanceId, name, slug } });
					await reload();
				}}
			/>
		</Page>
	);
}
