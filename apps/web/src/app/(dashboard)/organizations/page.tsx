"use client";

import Link from "next/link";
import { IconBuilding, IconChevronRight } from "@tabler/icons-react";
import { useState, type FormEvent } from "react";
import { Button, Form, TextField, Input, Label, FieldError, Table, Modal } from "@heroui/react";

import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { EmptyState } from "@components/ui/page-state";
import { api } from "@lib/api-client";
import { useFeedbackToast } from "@lib/feedback";

export default function OrganizationsPage() {
	const { me, organizations, workspaces, reload } = useDashboard();

	const [query, setQuery] = useState("");
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	useFeedbackToast(error, "", { error: "Organization could not be created" });

	const canCreate = me.permissions.includes("organizations.create") && me.permissions.includes("ownership.transfer");

	async function create(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			await api("/organizations", { method: "POST", json: { parentId: me.instanceId, name, slug } });
			await reload();
			setOpen(false);
			setName("");
			setSlug("");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Organization could not be created");
		} finally {
			setBusy(false);
		}
	}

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
								<Modal.Heading>New organization</Modal.Heading>
							</Modal.Header>
							<Modal.Body>
								<Form id='new-organization' onSubmit={create} className='flex flex-col gap-4'>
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
								<Button type='submit' form='new-organization' isPending={busy} isDisabled={busy}>
									Create organization
								</Button>
							</Modal.Footer>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>
		</Page>
	);
}
