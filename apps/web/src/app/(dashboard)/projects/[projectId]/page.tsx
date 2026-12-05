"use client";

import { Page } from "@components/ui/page-header";
import { PageSection } from "@components/ui/page-section";
import { EmptyState, ErrorState, LoadingState } from "@components/ui/page-state";
import { useFeedbackToast } from "@lib/feedback";
import { use, useState, useEffect, useCallback, type FormEvent } from "react";
import { AlertDialog, Button, Table, Form, TextField, Label, Input, FieldError, Modal, Tooltip, Chip, Select, ListBox } from "@heroui/react";
import { DialogFooter } from "@components/ui/dialog-form";
import { IconRoute, IconPlus, IconPlugConnected, IconPencil, IconChevronRight, IconTrash } from "@tabler/icons-react";
import { api } from "@lib/api-client";
import type { getDestination } from "@domain/destinations";
import type { ProjectSummary } from "@types";

type IngressRoute = {
	id: string;
	name: string;
	slug: string;
	active_publication_id: string | null;
	paused: boolean;
	config_version: number;
	forward_group_id?: string | null;
	forward_group_name?: string | null;
};
type TargetGroupChoice = { id: string; name: string };
type DestinationDetail = Awaited<ReturnType<typeof getDestination>>;

type Destination = {
	id: string;
	name: string;
	is_default: boolean;
	version: number;
};

export default function ProjectPage({ params }: { params: Promise<{ projectId: string }> }) {
	const { projectId } = use(params);

	const [project, setProject] = useState<ProjectSummary | null>(null);
	const [routes, setRoutes] = useState<IngressRoute[]>([]);
	const [destinations, setDestinations] = useState<Destination[]>([]);
	const [groups, setGroups] = useState<TargetGroupChoice[]>([]);
	const [routeGroup, setRouteGroup] = useState("");
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [form, setForm] = useState<"route" | "destination" | null>(null);
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");
	const [url, setUrl] = useState("");
	const [busy, setBusy] = useState(false);
	const [editingDestination, setEditingDestination] = useState<DestinationDetail | null>(null);

	const [deleting, setDeleting] = useState<{
		type: "endpoint" | "destination";
		id: string;
		name: string;
		version: number;
	} | null>(null);

	async function removeResource() {
		if (!deleting) return;
		setBusy(true);
		try {
			await api("/" + (deleting.type === "endpoint" ? "endpoints/" : "destinations/") + deleting.id, { method: "DELETE", version: deleting.version });
			setDeleting(null);
			receive(await fetchData());
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not delete resource");
		} finally {
			setBusy(false);
		}
	}

	// A failed first load is explained inline with a retry; the toast covers later action failures.
	useFeedbackToast(project ? error : "", "", { error: "Project error", success: "Success" });

	const fetchData = useCallback(() => Promise.all([api<ProjectSummary>("/projects/" + projectId), api<IngressRoute[]>("/projects/" + projectId + "/endpoints"), api<Destination[]>("/projects/" + projectId + "/destinations"), api<TargetGroupChoice[]>("/projects/" + projectId + "/target-groups").catch(() => [])]), [projectId]);

	const receive = useCallback(([p, r, d, g]: [ProjectSummary, IngressRoute[], Destination[], TargetGroupChoice[]]) => {
		setProject(p);
		setRoutes(r);
		setDestinations(d);
		setGroups(g);
		setError("");
		setLoading(false);
	}, []);

	const failed = useCallback((cause: unknown) => {
		setError(cause instanceof Error ? cause.message : "Project unavailable");
		setLoading(false);
	}, []);

	const load = useCallback(async () => {
		try {
			receive(await fetchData());
		} catch (cause) {
			failed(cause);
		}
	}, [fetchData, receive, failed]);

	useEffect(() => {
		let active = true;
		fetchData().then(
			(data) => {
				if (active) receive(data);
			},
			(cause) => {
				if (active) failed(cause);
			},
		);

		return () => {
			active = false;
		};
	}, [fetchData, receive, failed]);

	async function saveConfiguration(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			if (editingDestination) {
				await api("/destinations/" + editingDestination.id, {
					method: "PUT",
					version: editingDestination.version,
					json: {
						name,
						url,
						method: editingDestination.http.method,
						headers: editingDestination.http.headers,
						secretRefs: editingDestination.secretRefs,
						concurrency: editingDestination.concurrency,
						isDefault: editingDestination.isDefault,
					},
				});
			} else if (form === "route" && routeGroup) await api("/projects/" + projectId + "/forward-endpoints", { method: "POST", json: { name, slug, groupId: routeGroup } });
			else await api("/projects/" + projectId + (form === "route" ? "/endpoints" : "/destinations"), { method: "POST", json: form === "route" ? { name, slug } : { name, url } });
			setForm(null);
			setName("");
			setSlug("");
			setUrl("");
			await load();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not create configuration");
		} finally {
			setBusy(false);
		}
	}

	function open(next: "route" | "destination") {
		setEditingDestination(null);
		setForm(next);
		setName("");
		setSlug("");
		setUrl("");
		setRouteGroup("");
		setError("");
	}

	async function editDestination(id: string) {
		setBusy(true);
		setError("");
		try {
			const destination = await api<DestinationDetail>("/destinations/" + id);
			setEditingDestination(destination);
			setName(destination.name);
			setUrl(destination.http.url);
			setForm("destination");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Destination unavailable");
		} finally {
			setBusy(false);
		}
	}

	if (loading) return <LoadingState label='Loading project…' size='page' />;
	if (!project) return <ErrorState size='page' title='Project unavailable' description={error || undefined} onRetry={() => void load()} />;

	return (
		<Page eyebrow='Project' title={project.name} description='Set a destination, publish an ingress route, then receive your first event.'>
			{form && (
				<Modal
					isOpen={Boolean(form)}
					onOpenChange={(open) => {
						if (!open && !busy) setForm(null);
					}}
				>
					<Modal.Backdrop>
						<Modal.Container placement='auto' size='lg'>
							<Modal.Dialog className='max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto'>
								<Modal.CloseTrigger />
								<Modal.Header>
									<Modal.Heading>{form === "route" ? "New ingress route" : editingDestination ? "Edit destination" : "New destination"}</Modal.Heading>
									<p className='text-muted text-sm'>{form === "route" ? "A receiving address with editable verification and processing code." : "The application that receives your events. Private network addresses are supported."}</p>
								</Modal.Header>
								<Modal.Body>
									<Form id='project-configuration' onSubmit={saveConfiguration} className='flex flex-col gap-4'>
										<TextField
											isRequired
											name='name'
											value={name}
											onChange={(value) => {
												setName(value);
												setSlug(
													value
														.toLowerCase()
														.replace(/[^a-z0-9]+/g, "-")
														.replace(/^-|-$/g, ""),
												);
											}}
										>
											<Label>Name</Label>
											<Input variant='secondary' />
											<FieldError />
										</TextField>
										{form === "route" ? (
											<>
												<TextField isRequired value={slug} onChange={setSlug} pattern='[a-z0-9][a-z0-9-]*'>
													<Label>Slug</Label>
													<Input variant='secondary' />
													<FieldError />
												</TextField>
												{groups.length > 0 && (
													<Select variant='secondary' fullWidth aria-label='Deliver events to' value={routeGroup || "scripts"} onChange={(key) => setRouteGroup(key === "scripts" ? "" : String(key))}>
														<Label>Deliver events to</Label>
														<Select.Trigger>
															<Select.Value />
															<Select.Indicator />
														</Select.Trigger>
														<Select.Popover>
															<ListBox>
																<ListBox.Item id='scripts' textValue='Destinations, with my own scripts'>
																	Destinations, with my own scripts
																	<ListBox.ItemIndicator />
																</ListBox.Item>
																{groups.map((group) => (
																	<ListBox.Item key={group.id} id={group.id} textValue={"Target group " + group.name}>
																		Target group: {group.name}
																		<ListBox.ItemIndicator />
																	</ListBox.Item>
																))}
															</ListBox>
														</Select.Popover>
													</Select>
												)}
											</>
										) : (
											<TextField isRequired type='url' value={url} onChange={setUrl}>
												<Label>Destination URL</Label>
												<Input variant='secondary' placeholder='https://your-app.example/events' />
												<FieldError />
											</TextField>
										)}
									</Form>
								</Modal.Body>
								<DialogFooter form='project-configuration' busy={busy} submitLabel={form === "route" ? "Create ingress route" : editingDestination ? "Save destination" : "Create destination"} onCancel={() => setForm(null)} />
							</Modal.Dialog>
						</Modal.Container>
					</Modal.Backdrop>
				</Modal>
			)}
			<PageSection
				title='Destinations'
				actions={
					project.permissions.includes("destinations.configure") && (
						<Button variant='secondary' onPress={() => open("destination")}>
							<IconPlus size={18} />
							Add destination
						</Button>
					)
				}
			>
				{destinations.length ? (
					<Table>
						<Table.ScrollContainer>
							<Table.Content aria-label='Destinations' className='w-full'>
								<Table.Header>
									<Table.Column isRowHeader>Destination</Table.Column>
									<Table.Column>Delivery target</Table.Column>
									<Table.Column className='text-right'>Actions</Table.Column>
								</Table.Header>
								<Table.Body>
									{destinations.map((destination) => (
										<Table.Row key={destination.id} id={destination.id} onAction={project.permissions.includes("destinations.configure") ? () => void editDestination(destination.id) : undefined}>
											<Table.Cell>
												{project.permissions.includes("destinations.configure") ? (
													<Button variant='ghost' className='h-auto justify-start px-0 font-medium' isDisabled={busy} onPress={() => void editDestination(destination.id)}>
														{destination.name}
													</Button>
												) : (
													destination.name
												)}
											</Table.Cell>
											<Table.Cell>
												{destination.is_default ? "Default" : "Additional"} / v{destination.version}
											</Table.Cell>
											<Table.Cell className='text-right [&>div]:justify-end'>
												{project.permissions.includes("destinations.configure") && (
													<div className='flex justify-end gap-2'>
														<Tooltip delay={0}>
															<Button isIconOnly size='sm' variant='ghost' aria-label={"Edit destination " + destination.name} isDisabled={busy} onPress={() => void editDestination(destination.id)}>
																<IconPencil size={18} aria-hidden='true' />
															</Button>
															<Tooltip.Content>Edit destination</Tooltip.Content>
														</Tooltip>
														<Button
															isIconOnly
															variant='danger-soft'
															size='sm'
															aria-label={"Delete destination " + destination.name}
															isDisabled={busy}
															onPress={() =>
																setDeleting({
																	type: "destination",
																	id: destination.id,
																	name: destination.name,
																	version: destination.version,
																})
															}
														>
															<IconTrash size={18} />
														</Button>
													</div>
												)}
											</Table.Cell>
										</Table.Row>
									))}
								</Table.Body>
							</Table.Content>
						</Table.ScrollContainer>
					</Table>
				) : (
					<EmptyState title='No destinations yet' description='Add the application that should receive your events.' icon={<IconPlugConnected />} />
				)}
			</PageSection>
			<PageSection
				title='Ingress routes'
				actions={
					project.permissions.includes("endpoints.configure") && (
						<Button variant='secondary' onPress={() => open("route")}>
							<IconPlus size={18} />
							Add ingress route
						</Button>
					)
				}
			>
				{routes.length ? (
					<Table>
						<Table.ScrollContainer>
							<Table.Content aria-label='Ingress routes' className='w-full'>
								<Table.Header>
									<Table.Column isRowHeader>Route</Table.Column>
									<Table.Column>Status</Table.Column>
									<Table.Column className='text-right'>Actions</Table.Column>
									<Table.Column aria-label='Open resource' className='w-12 text-right' />
								</Table.Header>
								<Table.Body>
									{routes.map((route) => (
										<Table.Row key={route.id} id={route.id} href={"/projects/" + projectId + "/routes/" + route.id}>
											<Table.Cell>
												<span className='flex items-center justify-between gap-3'>{route.name}</span>
											</Table.Cell>
											<Table.Cell>
												<div className='flex flex-wrap gap-2'>
													<Chip size='sm' color={route.active_publication_id ? "success" : "default"}>
														{route.active_publication_id ? "Published" : "Draft"}
													</Chip>
													{route.forward_group_name && (
														<Chip size='sm' variant='soft'>
															Forwards to {route.forward_group_name}
														</Chip>
													)}
													{route.paused && (
														<Chip size='sm' color='warning'>
															Delivery paused
														</Chip>
													)}
												</div>
											</Table.Cell>
											<Table.Cell className='text-right'>
												{project.permissions.includes("endpoints.configure") && (
													<Button
														isIconOnly
														variant='danger-soft'
														size='sm'
														aria-label={"Delete route " + route.name}
														isDisabled={busy}
														onPress={() =>
															setDeleting({
																type: "endpoint",
																id: route.id,
																name: route.name,
																version: route.config_version,
															})
														}
													>
														<IconTrash size={18} />
													</Button>
												)}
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
					<EmptyState title='No ingress routes yet' description='Create a route for your webhook provider, then configure and publish its scripts.' icon={<IconRoute />} />
				)}
			</PageSection>
			<AlertDialog
				isOpen={deleting !== null}
				onOpenChange={(next) => {
					if (!next && !busy) setDeleting(null);
				}}
			>
				<AlertDialog.Backdrop isKeyboardDismissDisabled={false}>
					<AlertDialog.Container>
						<AlertDialog.Dialog>
							<AlertDialog.Header>
								<AlertDialog.Icon status='danger' />
								<AlertDialog.Heading>Delete {deleting?.name}?</AlertDialog.Heading>
							</AlertDialog.Header>
							<AlertDialog.Body>
								<p>This removes unused configuration. Resources with saved history or related settings cannot be deleted.</p>
							</AlertDialog.Body>
							<AlertDialog.Footer>
								<Button variant='secondary' isDisabled={busy} onPress={() => setDeleting(null)}>
									Cancel
								</Button>
								<Button variant='danger' isDisabled={busy} onPress={() => void removeResource()}>
									Delete
								</Button>
							</AlertDialog.Footer>
						</AlertDialog.Dialog>
					</AlertDialog.Container>
				</AlertDialog.Backdrop>
			</AlertDialog>
		</Page>
	);
}
