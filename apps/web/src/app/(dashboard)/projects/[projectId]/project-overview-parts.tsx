"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { Button, Card, FieldError, Form, Label, ListBox, Modal, ProgressBar, Select, TextField, Tooltip } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { IconCheck, IconPlus } from "@tabler/icons-react";
import { DialogFooter } from "@components/ui/dialog-form";
import { SlugField, slugify, slugHint, slugPattern } from "@components/ui/slug-field";
import { canDeliver, hasProblem, healthyCount, isHealthy, strategyLabels, type Destination } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { cn } from "@lib/cn";
import { createHttpDestination, httpEndpointFailure, HttpEndpointFields, validateHttpEndpoint, type HttpEndpointDraft, type HttpEndpointErrors } from "./targets/new-destination";

/** The Select key of the "create a destination here" choice. */
const newDestinationKey = "__new__";

/** The destination a new route should start with: the one asked for, else the first that can deliver, else the first. */
export function preferredDestination(destinations: Destination[], requested?: string | null) {
	return destinations.find((destination) => destination.id === requested) ?? destinations.find(canDeliver) ?? destinations[0];
}

/** How a destination reads in a picker: its strategy and how many of its targets are healthy, or that it has none. */
export function destinationSummary(destination: Destination) {
	const active = destination.targets.filter((target) => target.enabled).length;

	if (!destination.targets.length) return { text: "No targets yet · events would wait", tone: "warning" as const };
	if (!active) return { text: "All targets off · events would wait", tone: "warning" as const };

	return { text: `${healthyCount(destination)} of ${active} healthy · ${strategyLabels[destination.mode].chip}`, tone: "muted" as const };
}

/** One dot per target: green while healthy, red while failing, grey otherwise. */
export function TargetDots({ destination }: { destination: Destination }) {
	return (
		<span aria-hidden='true' className='flex shrink-0 items-center gap-0.5'>
			{destination.targets.map((target) => (
				<span key={target.id} className={cn("size-2 rounded-full", isHealthy(target) ? "bg-success" : hasProblem(target) ? "bg-danger" : "bg-default")} />
			))}
		</span>
	);
}

type NewRouteDialogProps = {
	projectId: string;
	destinations: Destination[];
	/** Start with this destination chosen, for example when the dialog opens from that destination's card. */
	initialDestinationId?: string | null;
	/** Start with this route name, for example the destination's name. */
	initialName?: string;
	onClose: () => void;
	onCreated: (routeId: string) => void;
	/** A destination created inside the dialog, so the page can show it at once. */
	onDestinationCreated?: (destination: Destination) => void;
};

/**
 * Name first; the route key is derived from it and can be edited. The route delivers to an existing destination, or to a
 * new HTTP endpoint created in the same step, so a project without destinations is not a dead end.
 */
export function NewRouteDialog({ projectId, destinations, initialDestinationId, initialName = "", onClose, onCreated, onDestinationCreated }: NewRouteDialogProps) {
	const [name, setName] = useState(initialName);
	const [slug, setSlug] = useState(() => slugify(initialName));
	const [editingSlug, setEditingSlug] = useState(false);
	const [forwardTo, setForwardTo] = useState(preferredDestination(destinations, initialDestinationId)?.id ?? newDestinationKey);
	const [endpoint, setEndpoint] = useState<HttpEndpointDraft>({ deliveryUrl: "", name: "" });
	const [endpointErrors, setEndpointErrors] = useState<HttpEndpointErrors>({});
	const [created, setCreated] = useState<Destination | null>(null);
	const [errors, setErrors] = useState<{ name?: string; slug?: string; group?: string }>({});
	const [busy, setBusy] = useState(false);

	const creatingDestination = forwardTo === newDestinationKey && !created;

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy) return;
		const next: typeof errors = {};
		if (!name.trim()) next.name = "Enter a name.";
		// A missing name already explains an empty key; only a typed key gets its own error.
		else if (!slugPattern.test(slug)) next.slug = slugHint;
		if (!forwardTo) next.group = "Choose the destination this route delivers to.";
		const nextEndpoint = creatingDestination ? validateHttpEndpoint(endpoint) : {};
		setErrors(next);
		setEndpointErrors(nextEndpoint);
		if (next.slug) setEditingSlug(true);
		if (Object.keys(next).length || Object.keys(nextEndpoint).length) return;

		setBusy(true);
		try {
			let groupId = created?.id ?? forwardTo;
			if (creatingDestination) {
				try {
					const destination = await createHttpDestination(projectId, endpoint);
					setCreated(destination);
					onDestinationCreated?.(destination);
					groupId = destination.id;
				} catch (cause) {
					const fields = httpEndpointFailure(cause);
					if (fields) {
						setEndpointErrors(fields);

						return;
					}

					throw cause;
				}
			}

			const route = await api<{ id: string }>("/projects/" + projectId + "/endpoints", { method: "POST", json: { name: name.trim(), slug, groupId } });
			onCreated(route.id);
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "slug_conflict") {
				setErrors({ slug: "Another route in this project uses this key." });
				setEditingSlug(true);
			} else notify.failed("Couldn't create the route", { description: cause instanceof Error ? cause.message : "Try again." });
		} finally {
			setBusy(false);
		}
	}

	const options = created ? [...destinations.filter((destination) => destination.id !== created.id), created] : destinations;

	return (
		<Modal
			isOpen
			onOpenChange={(open) => {
				if (!open && !busy) onClose();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size='lg'>
					<Modal.Dialog aria-label='New route' className='max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>New route</Modal.Heading>
							<p className='text-muted text-sm'>Gives you a receiving URL for your webhook provider</p>
						</Modal.Header>
						<Modal.Body>
							<Form id='new-route' autoComplete='off' validationBehavior='aria' onSubmit={submit} className='flex flex-col gap-4'>
								<TextField
									autoFocus
									value={name}
									isInvalid={Boolean(errors.name)}
									maxLength={100}
									onChange={(value) => {
										setName(value);
										if (!editingSlug) setSlug(slugify(value));
										setErrors((current) => ({ ...current, name: undefined, slug: undefined }));
									}}
								>
									<Label>Name</Label>
									<PlainInput />
									<FieldError>{errors.name}</FieldError>
								</TextField>
								<SlugField
									label='Route key'
									value={slug}
									editing={editingSlug}
									onEdit={() => setEditingSlug(true)}
									error={errors.slug}
									onChange={(value) => {
										setSlug(value);
										setErrors((current) => ({ ...current, slug: undefined }));
									}}
								/>
								<Select
									fullWidth
									variant='secondary'
									value={created && forwardTo === newDestinationKey ? created.id : forwardTo || null}
									isInvalid={Boolean(errors.group)}
									placeholder='Choose a destination'
									onChange={(key) => {
										setForwardTo(String(key ?? ""));
										setErrors((current) => ({ ...current, group: undefined }));
									}}
								>
									<Label>Delivers to</Label>
									<Select.Trigger>
										<Select.Value />
										<Select.Indicator />
									</Select.Trigger>
									<Select.Popover>
										<ListBox>
											{options.map((destination) => {
												const summary = destinationSummary(destination);

												return (
													<ListBox.Item key={destination.id} id={destination.id} textValue={destination.name}>
														<span className='flex min-w-0 flex-col'>
															<span className='flex min-w-0 items-center gap-2'>
																<span className='truncate'>{destination.name}</span>
																<TargetDots destination={destination} />
															</span>
															<span className={cn("text-xs", summary.tone === "warning" ? "text-warning" : "text-muted")}>{summary.text}</span>
														</span>
														<ListBox.ItemIndicator />
													</ListBox.Item>
												);
											})}
											{!created && (
												<ListBox.Item key={newDestinationKey} id={newDestinationKey} textValue='New HTTP endpoint'>
													<span className='flex min-w-0 items-center gap-2'>
														<IconPlus size={16} aria-hidden='true' className='shrink-0' />
														<span className='flex min-w-0 flex-col'>
															<span className='truncate'>New HTTP endpoint</span>
															<span className='text-muted text-xs'>Your app&apos;s webhook URL</span>
														</span>
													</span>
													<ListBox.ItemIndicator />
												</ListBox.Item>
											)}
										</ListBox>
									</Select.Popover>
									<FieldError>{errors.group}</FieldError>
								</Select>
								{creatingDestination && (
									<div className='border-border flex flex-col gap-4 rounded-xl border p-3'>
										<HttpEndpointFields
											draft={endpoint}
											errors={endpointErrors}
											onChange={(next) => {
												setEndpoint(next);
												setEndpointErrors({});
											}}
										/>
										<p className='text-muted text-xs'>
											App on your laptop or a private network?{" "}
											<Link href={"/projects/" + projectId + "/targets?new=destination&kind=crane&from=project"} className='text-accent hover:underline'>
												Connect a Crane
											</Link>
										</p>
									</div>
								)}
							</Form>
						</Modal.Body>
						<DialogFooter form='new-route' busy={busy} submitLabel='Create route' onCancel={onClose} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

export type SetupAction = {
	label: string;
	href?: string;
	onPress?: () => void;
	icon?: ReactNode;
};

export type SetupStep = {
	title: string;
	/** One line under the title: what the step is for. */
	description?: ReactNode;
	done: boolean;
	/** Why the step can't start yet. Shown as the tooltip of its disabled button. */
	lockedReason?: string;
	actions: SetupAction[];
};

/** The one title of the setup checklist, on the home page and in a project. */
export const setupChecklistTitle = "Get your first event through";

type SetupChecklistProps = {
	steps: SetupStep[];
	/** Puts the checklist away, for example once it is done or when the user doesn't need it. */
	onDismiss?: () => void;
	/** Extra content in the header, such as a "Continue setup" link on the home page. */
	headerAction?: ReactNode;
};

/** The first-run checklist, in dependency order. Each step completes from real state. */
export function SetupChecklist({ steps, onDismiss, headerAction }: SetupChecklistProps) {
	const done = steps.filter((step) => step.done).length;
	const current = steps.findIndex((step) => !step.done && !step.lockedReason);
	const complete = done === steps.length;

	return (
		<Card className='h-full gap-0 p-0'>
			<Card.Header className='flex flex-row flex-wrap items-center justify-between gap-3 px-4 pt-4 pb-3 sm:px-5'>
				<Card.Title className='text-lg'>{complete ? "Your first event went through" : setupChecklistTitle}</Card.Title>
				<span className='flex max-w-full flex-wrap items-center gap-2'>
					<span className='text-muted text-sm tabular-nums'>
						{done} of {steps.length}
					</span>
					<ProgressBar aria-label='Setup progress' value={done} maxValue={steps.length} className='w-20'>
						<ProgressBar.Track>
							<ProgressBar.Fill />
						</ProgressBar.Track>
					</ProgressBar>
					{headerAction}
					{onDismiss && (
						<Button size='sm' variant='ghost' onPress={onDismiss}>
							Dismiss
						</Button>
					)}
				</span>
			</Card.Header>
			<Card.Content className='p-0'>
				<ol className='flex flex-col'>
					{steps.map((step, index) => {
						const active = index === current;
						const waiting = !step.done && !active;
						const firstAction = step.actions[0];

						return (
							<li key={index} className={cn("border-separator grid min-w-0 grid-cols-[2rem_minmax(0,1fr)_auto] items-start gap-3 border-t px-4 py-4 sm:px-5", waiting && "opacity-60")}>
								<span aria-hidden='true' className={cn("flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold", step.done ? "bg-success-soft text-success" : active ? "bg-accent text-accent-foreground" : "bg-default text-muted")}>
									{step.done ? <IconCheck size={16} /> : index + 1}
								</span>
								<div className='flex min-w-0 flex-col gap-0.5'>
									<p className={cn("font-medium", step.done && "text-muted line-through")}>
										<span className='sr-only'>{step.done ? "Done: " : `Step ${index + 1}: `}</span>
										{step.title}
									</p>
									{step.description && !step.done && <p className='text-muted text-sm'>{step.description}</p>}
									{active && step.actions.length > 0 && (
										<div className='mt-3 flex flex-wrap gap-2'>
											{step.actions.map((action, actionIndex) => (
												<SetupActionButton key={action.label} action={action} variant={actionIndex === 0 ? "primary" : "secondary"} />
											))}
										</div>
									)}
								</div>
								{waiting && firstAction ? (
									<Tooltip isDisabled={!step.lockedReason}>
										<Tooltip.Trigger className='inline-flex' tabIndex={step.lockedReason ? 0 : undefined} aria-label={step.lockedReason ? `${firstAction.label}: ${step.lockedReason}` : undefined}>
											<Button size='sm' variant='secondary' isDisabled>
												{firstAction.label}
											</Button>
										</Tooltip.Trigger>
										<Tooltip.Content>{step.lockedReason}</Tooltip.Content>
									</Tooltip>
								) : (
									<span />
								)}
							</li>
						);
					})}
				</ol>
			</Card.Content>
		</Card>
	);
}

type SetupActionButtonProps = {
	action: SetupAction;
	variant: "primary" | "secondary";
};

function SetupActionButton({ action, variant }: SetupActionButtonProps) {
	if (action.href)
		return (
			<Link href={action.href} className={cn("button button--sm", variant === "primary" ? "button--primary" : "button--secondary")}>
				{action.icon}
				{action.label}
			</Link>
		);

	return (
		<Button size='sm' variant={variant} onPress={action.onPress}>
			{action.icon}
			{action.label}
		</Button>
	);
}
