"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { Button, Card, FieldError, Form, Label, ListBox, Modal, ProgressBar, Select, TextField, Tooltip } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { IconCheck } from "@tabler/icons-react";
import { DialogFooter } from "@components/ui/dialog-form";
import { SlugField, slugify, slugHint, slugPattern } from "@components/ui/slug-field";
import { strategyLabels, type Destination } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { cn } from "@lib/cn";

type NewRouteDialogProps = {
	projectId: string;
	destinations: Destination[];
	/** Start with this destination chosen, for example when the dialog opens from that destination. */
	initialDestinationId?: string;
	/** Start with this route name, for example the destination's name. */
	initialName?: string;
	onClose: () => void;
	onCreated: (routeId: string) => void;
};

/** Name first; the URL name is derived from it and can be edited. The route forwards to a destination or leaves delivery to its scripts. */
export function NewRouteDialog({ projectId, destinations, initialDestinationId, initialName = "", onClose, onCreated }: NewRouteDialogProps) {
	const [name, setName] = useState(initialName);
	const [slug, setSlug] = useState(() => slugify(initialName));
	const [editingSlug, setEditingSlug] = useState(false);
	const [forwardTo, setForwardTo] = useState(initialDestinationId ?? destinations[0]?.id ?? "");
	const [errors, setErrors] = useState<{ name?: string; slug?: string; group?: string }>({});
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy) return;
		const next: typeof errors = {};
		if (!name.trim()) next.name = "Enter a name.";
		if (!slugPattern.test(slug)) next.slug = slugHint;
		if (!forwardTo) next.group = "Choose the destination this route delivers to.";
		setErrors(next);
		if (next.slug) setEditingSlug(true);
		if (Object.keys(next).length) return;

		setBusy(true);
		try {
			const created = await api<{ id: string }>("/projects/" + projectId + "/endpoints", { method: "POST", json: { name: name.trim(), slug, groupId: forwardTo } });
			onCreated(created.id);
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "slug_conflict") {
				setErrors({ slug: "Another route in this project uses this URL name." });
				setEditingSlug(true);
			} else notify.failed("Couldn't create the route", { description: cause instanceof Error ? cause.message : "Try again." });
		} finally {
			setBusy(false);
		}
	}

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
										setErrors((current) => ({ ...current, name: undefined }));
									}}
								>
									<Label>Name</Label>
									<PlainInput placeholder='Payments' />
									<FieldError>{errors.name}</FieldError>
								</TextField>
								<SlugField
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
									value={forwardTo || null}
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
											{destinations.map((destination) => (
												<ListBox.Item key={destination.id} id={destination.id} textValue={destination.name}>
													<span className='flex min-w-0 flex-col'>
														<span className='truncate'>{destination.name}</span>
														<span className='text-muted text-xs'>{strategyLabels[destination.mode].chip}</span>
													</span>
													<ListBox.ItemIndicator />
												</ListBox.Item>
											))}
										</ListBox>
									</Select.Popover>
									<FieldError>{errors.group}</FieldError>
								</Select>
							</Form>
						</Modal.Body>
						<DialogFooter form='new-route' busy={busy} submitLabel='Create route' onCancel={onClose} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

type SetupAction = {
	label: string;
	href?: string;
	onPress?: () => void;
	icon?: ReactNode;
};

type SetupStep = {
	title: string;
	done: boolean;
	/** Why the step can't start yet. Shown as the tooltip of its disabled button. */
	lockedReason?: string;
	actions: SetupAction[];
};

type SetupChecklistProps = {
	steps: SetupStep[];
};

/** The first-run checklist, in dependency order. Each step completes from real state. */
export function SetupChecklist({ steps }: SetupChecklistProps) {
	const done = steps.filter((step) => step.done).length;
	const current = steps.findIndex((step) => !step.done && !step.lockedReason);

	return (
		<Card className='h-full gap-0 p-0'>
			<Card.Header className='flex flex-row items-center justify-between gap-3 px-4 pt-4 pb-3 sm:px-5'>
				<Card.Title className='text-lg'>Get your first event through</Card.Title>
				<span className='flex shrink-0 items-center gap-2'>
					<span className='text-muted text-sm tabular-nums'>
						{done} of {steps.length}
					</span>
					<ProgressBar aria-label='Setup progress' value={done} maxValue={steps.length} className='w-20'>
						<ProgressBar.Track>
							<ProgressBar.Fill />
						</ProgressBar.Track>
					</ProgressBar>
				</span>
			</Card.Header>
			<Card.Content className='p-0'>
				<ol className='flex flex-col'>
					{steps.map((step, index) => {
						const active = index === current;
						const waiting = !step.done && !active;
						const firstAction = step.actions[0];

						return (
							<li key={step.title} className={cn("border-separator grid min-w-0 grid-cols-[2rem_minmax(0,1fr)_auto] items-start gap-3 border-t px-4 py-4 sm:px-5", waiting && "opacity-60")}>
								<span aria-hidden='true' className={cn("flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold", step.done ? "bg-success-soft text-success" : active ? "bg-accent text-accent-foreground" : "bg-default text-muted")}>
									{step.done ? <IconCheck size={16} /> : index + 1}
								</span>
								<div className='flex min-w-0 flex-col gap-0.5'>
									<p className={cn("font-medium", step.done && "text-muted line-through")}>
										<span className='sr-only'>{step.done ? "Done: " : `Step ${index + 1}: `}</span>
										{step.title}
									</p>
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
