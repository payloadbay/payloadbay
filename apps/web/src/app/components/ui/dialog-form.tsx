"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { Button, FieldError, Form, Input, Label, ListBox, Modal, Select, TextField, toast } from "@heroui/react";

export interface DialogFooterProps {
	/** Primary action label. It is always the rightmost control. */
	submitLabel: ReactNode;
	/** Submit the form with this id; omit for a plain press action. */
	form?: string;
	/** Submit the enclosing form (when the footer sits inside the `Form`). */
	submit?: boolean;
	onSubmit?: () => void;
	/** Pending state: disables both actions and shows progress on the primary action. */
	busy?: boolean;
	isDisabled?: boolean;
	/** Use `danger` only for a destructive primary action. */
	variant?: "primary" | "danger";
	cancelLabel?: ReactNode;
	/** Leave unset to close through the enclosing Modal. */
	onCancel?: () => void;
}

/** The single modal footer convention: secondary cancel on the left, one primary action rightmost. */
export function DialogFooter({ submitLabel, form, submit = false, onSubmit, busy = false, isDisabled = false, variant = "primary", cancelLabel = "Cancel", onCancel }: DialogFooterProps) {
	return (
		<Modal.Footer>
			<Button variant='secondary' slot={onCancel ? undefined : "close"} isDisabled={busy} onPress={onCancel}>
				{cancelLabel}
			</Button>
			<Button type={form || submit ? "submit" : "button"} form={form} variant={variant} isPending={busy} isDisabled={busy || isDisabled} onPress={onSubmit}>
				{submitLabel}
			</Button>
		</Modal.Footer>
	);
}

export type CreateScope = "organization" | "workspace" | "project";

export interface CreateScopeValues {
	parentId: string;
	name: string;
	slug: string;
}

export interface CreateScopeDialogProps {
	scope: CreateScope;
	isOpen: boolean;
	onClose: () => void;
	/** Resolve to close the dialog; throw to keep it open with the entered values and show a failure toast. */
	onCreate: (values: CreateScopeValues) => Promise<void>;
	/** Parent choices. Omit when the parent is fixed (and pass `parentId`). */
	parents?: { id: string; name: string }[];
	parentLabel?: string;
	parentAriaLabel?: string;
	defaultParentId?: string;
	/** Fixed parent, sent as `parentId` when no choice is offered. */
	parentId?: string;
	nameLabel?: string;
}

export function slugify(value: string) {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
}

/** One create dialog for organizations, workspaces and projects: parent choice, name, derived slug and the shared footer. */
export function CreateScopeDialog({ isOpen, onClose, ...props }: CreateScopeDialogProps) {
	const [busy, setBusy] = useState(false);

	return (
		<Modal
			isOpen={isOpen}
			onOpenChange={(next) => {
				if (!next && !busy) onClose();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size='lg'>
					<Modal.Dialog className='max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto'>
						<CreateScopeContent {...props} busy={busy} setBusy={setBusy} onClose={onClose} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

function CreateScopeContent({ scope, onClose, onCreate, parents, parentLabel = "Parent", parentAriaLabel, defaultParentId, parentId: fixedParentId = "", nameLabel = "Name", busy, setBusy }: Omit<CreateScopeDialogProps, "isOpen"> & { busy: boolean; setBusy: (busy: boolean) => void }) {
	const [parent, setParent] = useState(defaultParentId ?? parents?.[0]?.id ?? "");
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");
	const [editingSlug, setEditingSlug] = useState(false);
	const [nameError, setNameError] = useState("");
	const [slugError, setSlugError] = useState("");

	const formId = "create-" + scope;

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy) return;
		if (!name.trim()) {
			setNameError(`Enter a name for the ${scope}.`);

			return;
		}

		if (!slug) {
			setSlugError("Enter a URL slug.");
			setEditingSlug(true);

			return;
		}

		setBusy(true);
		try {
			await onCreate({ parentId: parents ? parent : fixedParentId, name, slug });
			onClose();
		} catch (cause) {
			toast.danger(`Couldn't create the ${scope}`, { description: cause instanceof Error ? cause.message : undefined, timeout: 10000 });
		} finally {
			setBusy(false);
		}
	}

	return (
		<>
			<Modal.CloseTrigger />
			<Modal.Header>
				<Modal.Heading>New {scope}</Modal.Heading>
			</Modal.Header>
			<Modal.Body>
				<Form id={formId} onSubmit={submit} className='flex flex-col gap-4'>
					{parents && (
						<Select variant='secondary' fullWidth id={formId + "-parent"} aria-label={parentAriaLabel} value={parent} onChange={(key) => setParent(String(key ?? ""))}>
							<Label htmlFor={formId + "-parent"}>{parentLabel}</Label>
							<Select.Trigger>
								<Select.Value />
								<Select.Indicator />
							</Select.Trigger>
							<Select.Popover>
								<ListBox>
									{parents.map((item) => (
										<ListBox.Item key={item.id} id={item.id}>
											{item.name}
											<ListBox.ItemIndicator />
										</ListBox.Item>
									))}
								</ListBox>
							</Select.Popover>
						</Select>
					)}
					<TextField
						autoFocus
						value={name}
						isInvalid={Boolean(nameError)}
						onChange={(next) => {
							setName(next);
							setNameError("");
							if (!editingSlug) {
								setSlug(slugify(next));
								setSlugError("");
							}
						}}
						maxLength={100}
					>
						<Label>{nameLabel}</Label>
						<Input variant='secondary' />
						<FieldError>{nameError}</FieldError>
					</TextField>
					{editingSlug ? (
						<TextField
							value={slug}
							isInvalid={Boolean(slugError)}
							onChange={(next) => {
								setSlug(next);
								setSlugError("");
							}}
							pattern='[a-z0-9][a-z0-9-]*'
							maxLength={63}
						>
							<Label>URL slug</Label>
							<Input variant='secondary' className='font-mono' />
							<FieldError>{slugError || "Use lowercase letters, numbers and hyphens."}</FieldError>
						</TextField>
					) : (
						<p className='text-muted flex min-w-0 items-center gap-1 text-xs'>
							<span className='shrink-0'>URL slug:</span>
							<span className='text-foreground min-w-0 truncate font-mono'>{slug || "—"}</span>
							<Button size='sm' variant='ghost' className='h-6 shrink-0 px-2' onPress={() => setEditingSlug(true)}>
								Edit
							</Button>
						</p>
					)}
				</Form>
			</Modal.Body>
			<DialogFooter form={formId} busy={busy} submitLabel={`Create ${scope}`} onCancel={onClose} />
		</>
	);
}
