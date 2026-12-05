"use client";

import { IconChevronRight, IconFolders } from "@tabler/icons-react";
import { useState, type FormEvent } from "react";
import { Button, Form, TextField, Input, Label, FieldError, Table, Modal, Select, ListBox } from "@heroui/react";

import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { EmptyState } from "@components/ui/page-state";
import { api } from "@lib/api-client";
import { useFeedbackToast } from "@lib/feedback";

export default function WorkspacesPage() {
	const { organizations, workspaces, projects, reload } = useDashboard();

	const [organizationId, setOrganizationId] = useState("");
	const [query, setQuery] = useState("");
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	useFeedbackToast(error, "", { error: "Workspace could not be created" });

	const owned = organizations.filter((item) => item.permissions.includes("workspaces.create") && item.permissions.includes("ownership.transfer"));
	const canCreate = owned.length > 0;

	async function create(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			await api("/workspaces", { method: "POST", json: { parentId: organizationId, name, slug } });
			await reload();
			setOpen(false);
			setName("");
			setSlug("");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Workspace could not be created");
		} finally {
			setBusy(false);
		}
	}

	return (
		<Page
			title='Workspaces'
			description='Choose a workspace to manage its projects, members and shared settings.'
			actions={
				canCreate && (
					<Button
						onPress={() => {
							setOrganizationId(owned[0]?.id ?? "");
							setOpen(true);
						}}
					>
						Create workspace
					</Button>
				)
			}
		>
			<TextField aria-label='Search workspaces' value={query} onChange={setQuery} className='max-w-sm'>
				<Input variant='secondary' placeholder='Search workspaces…' />
			</TextField>
			{workspaces.length > 0 && (
				<Table>
					<Table.ScrollContainer>
						<Table.Content aria-label='Workspaces' className='w-full'>
							<Table.Header>
								<Table.Column isRowHeader>Workspace</Table.Column>
								<Table.Column>Accessible projects</Table.Column>
								<Table.Column aria-label='Open resource' className='w-12 text-right' />
							</Table.Header>
							<Table.Body>
								{workspaces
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
			{!workspaces.length && <EmptyState title='No workspaces available' description='Project-only access does not grant workspace access. Ask an administrator to add you to a workspace.' icon={<IconFolders aria-hidden='true' />} />}
			<Modal
				isOpen={open}
				onOpenChange={(next) => {
					if (!busy) setOpen(next);
				}}
			>
				<Modal.Backdrop>
					<Modal.Container placement='auto' size='lg'>
						<Modal.Dialog className='max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto'>
							<Modal.CloseTrigger />
							<Modal.Header>
								<Modal.Heading>New workspace</Modal.Heading>
							</Modal.Header>
							<Modal.Body>
								<Form id='new-workspace' onSubmit={create} className='flex flex-col gap-4'>
									<Select variant='secondary' fullWidth id='workspace-organization' isRequired value={organizationId} onChange={(key) => setOrganizationId(String(key ?? ""))}>
										<Label htmlFor='workspace-organization'>Organization</Label>
										<Select.Trigger>
											<Select.Value />
											<Select.Indicator />
										</Select.Trigger>
										<Select.Popover>
											<ListBox>
												{owned.map((item) => (
													<ListBox.Item key={item.id} id={item.id}>
														{item.name}
														<ListBox.ItemIndicator />
													</ListBox.Item>
												))}
											</ListBox>
										</Select.Popover>
									</Select>
									<TextField
										isRequired
										value={name}
										onChange={(next) => {
											setName(next);
											setSlug(
												next
													.toLowerCase()
													.replace(/[^a-z0-9]+/g, "-")
													.replace(/^-|-$/g, ""),
											);
										}}
										maxLength={100}
									>
										<Label>Name</Label>
										<Input variant='secondary' />
										<FieldError />
									</TextField>
									<TextField isRequired value={slug} onChange={setSlug} pattern='[a-z0-9][a-z0-9-]*' maxLength={63}>
										<Label>Slug</Label>
										<Input variant='secondary' />
										<FieldError />
									</TextField>
								</Form>
							</Modal.Body>
							<Modal.Footer>
								<Button variant='ghost' isDisabled={busy} onPress={() => setOpen(false)}>
									Cancel
								</Button>
								<Button type='submit' form='new-workspace' isPending={busy} isDisabled={busy}>
									Create workspace
								</Button>
							</Modal.Footer>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>
		</Page>
	);
}
