"use client";

import { use, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button, Table, Tooltip } from "@heroui/react";

import { IconUsers, IconCode, IconBell, IconChevronRight, IconFolderPlus } from "@tabler/icons-react";
import { api } from "@lib/api-client";
import { useDashboard } from "@components/shell/dashboard-context";
import { CreateScopeDialog } from "@components/ui/dialog-form";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState } from "@components/ui/page-state";

export default function WorkspacePage({ params }: { params: Promise<{ workspaceId: string }> }) {
	const { workspaceId } = use(params);

	const { workspaces, projects, reload } = useDashboard();
	const router = useRouter();

	const [open, setOpen] = useState(false);

	const workspace = workspaces.find((item) => item.id === workspaceId);
	if (!workspace) return <ErrorState title='Workspace unavailable' description='It may have been removed, or you may no longer have access to it.' />;
	const visible = projects.filter((project) => project.workspace_id === workspaceId);

	return (
		<Page
			eyebrow='Workspace'
			title={workspace.name}
			description='Manage projects, members, shared code and notification rules for this workspace.'
			actions={
				<>
					{workspace.permissions.includes("projects.create") && workspace.permissions.includes("ownership.transfer") && <Button onPress={() => setOpen(true)}>Create project</Button>}
					{workspace.permissions.includes("members.manage") && (
						<Tooltip delay={0}>
							<Tooltip.Trigger<"a"> role='link' aria-label='Workspace members' className='button button--secondary button--icon-only inline-flex' render={(props) => <Link {...props} href={"/workspaces/" + workspaceId + "/members"} />}>
								<IconUsers size={18} aria-hidden='true' />
							</Tooltip.Trigger>
							<Tooltip.Content>Workspace members</Tooltip.Content>
						</Tooltip>
					)}
					{workspace.permissions.includes("code.read") && (
						<Tooltip delay={0}>
							<Tooltip.Trigger<"a"> role='link' aria-label='Shared code and middleware' className='button button--secondary button--icon-only inline-flex' render={(props) => <Link {...props} href={"/code/workspace/" + workspaceId} />}>
								<IconCode size={18} aria-hidden='true' />
							</Tooltip.Trigger>
							<Tooltip.Content>Shared code and middleware</Tooltip.Content>
						</Tooltip>
					)}
				</>
			}
		>
			{visible.length ? (
				<Table>
					<Table.ScrollContainer>
						<Table.Content aria-label='Workspace projects'>
							<Table.Header>
								<Table.Column isRowHeader>Project</Table.Column>
								<Table.Column className='text-right'>Actions</Table.Column>
								<Table.Column aria-label='Open resource' className='w-12 text-right' />
							</Table.Header>
							<Table.Body>
								{visible.map((project) => (
									<Table.Row key={project.id} id={project.id} href={"/projects/" + project.id}>
										<Table.Cell>
											<Link href={"/projects/" + project.id} className='flex items-center justify-between gap-3 font-medium'>
												{project.name}
											</Link>
										</Table.Cell>
										<Table.Cell className='text-right [&>div]:justify-end'>
											<div className='flex flex-wrap gap-2'>
												{project.permissions.includes("notifications.rules.manage") && (
													<Tooltip delay={0}>
														<Tooltip.Trigger<"a"> role='link' aria-label={"Notification rules for " + project.name} className='button button--ghost button--icon-only button--sm inline-flex' render={(props) => <Link {...props} href={"/projects/" + project.id + "/notifications"} />}>
															<IconBell size={18} aria-hidden='true' />
														</Tooltip.Trigger>
														<Tooltip.Content>Notification rules</Tooltip.Content>
													</Tooltip>
												)}
											</div>
										</Table.Cell>
										<Table.Cell className='w-12 text-right'>
											<IconChevronRight size={18} aria-hidden='true' className='text-muted ml-auto' />
										</Table.Cell>
									</Table.Row>
								))}
							</Table.Body>
						</Table.Content>
					</Table.ScrollContainer>
				</Table>
			) : (
				<EmptyState title='No accessible projects' description='Projects you can open in this workspace appear here.' icon={<IconFolderPlus aria-hidden='true' />} />
			)}
			<CreateScopeDialog
				scope='project'
				isOpen={open}
				onClose={() => setOpen(false)}
				parentId={workspaceId}
				nameLabel='Project name'
				onCreate={async ({ parentId, name, slug }) => {
					const project = await api<{ id: string }>("/projects", { method: "POST", json: { parentId, name, slug } });
					await reload();
					router.push("/projects/" + project.id);
				}}
			/>
		</Page>
	);
}
