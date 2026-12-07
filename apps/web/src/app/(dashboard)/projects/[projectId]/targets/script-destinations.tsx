"use client";

import { useState, type FormEvent } from "react";
import { Button, Card, Chip, Description, FieldError, Form, Input, Label, Modal, TextField } from "@heroui/react";
import { IconCode, IconPencil, IconPlus, IconTrash } from "@tabler/icons-react";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { DialogFooter } from "@components/ui/dialog-form";
import { EmptyState } from "@components/ui/page-state";
import { ResourceTable } from "@components/ui/resource-table";
import { RowMenu } from "@components/ui/row-menu";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { failureMessage, FormModal } from "./destination-dialogs";

/** A destination that route scripts send to by name (`ctx.destinations.send(...)`). */
export type ScriptDestination = {
	id: string;
	name: string;
	is_default: boolean;
	version: number;
};

type ScriptDestinationDetail = {
	id: string;
	name: string;
	http: { url: string; method: string; headers: Record<string, string> };
	secretRefs: unknown;
	concurrency: number;
	isDefault: boolean;
	version: number;
};

type ScriptDestinationsProps = {
	projectId: string;
	destinations: ScriptDestination[];
	canEdit: boolean;
	onChanged: () => void;
};

/** Script destinations, listed under Destinations so there is one word for "where events go". */
export function ScriptDestinations({ projectId, destinations, canEdit, onChanged }: ScriptDestinationsProps) {
	const [editing, setEditing] = useState<{ detail?: ScriptDestinationDetail } | null>(null);
	const [removing, setRemoving] = useState<ScriptDestination | null>(null);

	async function edit(destination: ScriptDestination) {
		try {
			setEditing({ detail: await api<ScriptDestinationDetail>("/destinations/" + destination.id) });
		} catch (cause) {
			notify.failed("Couldn't open " + destination.name, { description: failureMessage(cause, "Try again."), retry: () => void edit(destination) });
		}
	}

	async function remove(destination: ScriptDestination) {
		try {
			await api("/destinations/" + destination.id, { method: "DELETE", version: destination.version });
			onChanged();
		} catch (cause) {
			const inUse = cause instanceof ApiFailure && cause.status === 409;
			notify.failed("Couldn't delete " + destination.name, { description: inUse ? "It has delivery history or a newer change. Reload and check where it's used." : failureMessage(cause, "Try again.") });
			throw cause;
		}
	}

	if (destinations.length === 0 && !canEdit) return null;

	return (
		<Card className='gap-3 p-4'>
			<Card.Header className='flex flex-row flex-wrap items-start justify-between gap-3'>
				<div className='min-w-0'>
					<Card.Title className='flex items-center gap-2 text-base'>
						<IconCode size={18} aria-hidden='true' className='text-muted shrink-0' />
						Script destinations
					</Card.Title>
					<Card.Description>URLs your route scripts send to by name.</Card.Description>
				</div>
				{canEdit && (
					<Button size='sm' variant='secondary' onPress={() => setEditing({})}>
						<IconPlus size={16} aria-hidden='true' />
						Add script destination
					</Button>
				)}
			</Card.Header>
			<Card.Content>
				<ResourceTable
					label='Script destinations'
					rows={destinations}
					getId={(row) => row.id}
					onRowAction={canEdit ? (row) => void edit(row) : undefined}
					columns={[
						{ id: "name", label: "Name", render: (row) => <span className='truncate font-medium'>{row.name}</span> },
						{
							id: "use",
							label: "Used by",
							width: 220,
							render: (row) =>
								row.is_default ? (
									<Chip size='sm' variant='soft'>
										Default for scripts
									</Chip>
								) : (
									<span className='text-muted text-sm'>Scripts that name it</span>
								),
						},
					]}
					renderMenu={
						canEdit
							? (row) => (
									<RowMenu
										label={"Actions for " + row.name}
										items={[
											{
												id: "edit",
												label: "Edit",
												icon: <IconPencil />,
												onAction: () => void edit(row),
											},
											{
												id: "delete",
												label: "Delete…",
												icon: <IconTrash />,
												danger: true,
												onAction: () => setRemoving(row),
											},
										]}
									/>
								)
							: undefined
					}
					mobile={(row) => ({ title: row.name, detail: row.is_default ? "Default for scripts" : "Scripts that name it" })}
					empty={<EmptyState bare title='No script destinations' description='Add one if your route scripts send events by name.' icon={<IconCode />} />}
				/>
			</Card.Content>
			{editing && (
				<ScriptDestinationDialog
					projectId={projectId}
					detail={editing.detail}
					onClose={() => setEditing(null)}
					onSaved={() => {
						setEditing(null);
						onChanged();
					}}
				/>
			)}
			<ConfirmDialog isOpen={removing !== null} onClose={() => setRemoving(null)} title={`Delete ${removing?.name ?? ""}?`} confirmLabel='Delete' onConfirm={() => (removing ? remove(removing) : undefined)}>
				Scripts that send to it by name stop delivering. A destination with delivery history can&apos;t be deleted.
			</ConfirmDialog>
		</Card>
	);
}

type ScriptDestinationDialogProps = {
	projectId: string;
	detail?: ScriptDestinationDetail;
	onClose: () => void;
	onSaved: () => void;
};

function ScriptDestinationDialog({ projectId, detail, onClose, onSaved }: ScriptDestinationDialogProps) {
	const [name, setName] = useState(detail?.name ?? "");
	const [url, setUrl] = useState(detail?.http.url ?? "");
	const [errors, setErrors] = useState<{ name?: string; url?: string }>({});
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const next: typeof errors = {};
		if (!name.trim()) next.name = "Enter a name.";
		if (!/^https?:\/\/\S+$/.test(url)) next.url = "Enter a URL that starts with http:// or https://.";
		setErrors(next);
		if (Object.keys(next).length) return;

		setBusy(true);
		try {
			if (detail)
				await api("/destinations/" + detail.id, {
					method: "PUT",
					version: detail.version,
					json: {
						name: name.trim(),
						url,
						method: detail.http.method,
						headers: detail.http.headers,
						secretRefs: detail.secretRefs,
						concurrency: detail.concurrency,
						isDefault: detail.isDefault,
					},
				});
			else await api("/projects/" + projectId + "/destinations", { method: "POST", json: { name: name.trim(), url } });
			onSaved();
		} catch (cause) {
			const changed = cause instanceof ApiFailure && cause.code === "version_conflict";
			notify.failed("Couldn't save " + (name.trim() || "the destination"), { description: changed ? "Someone changed it meanwhile. Close and open it again." : failureMessage(cause, "Try again.") });
		} finally {
			setBusy(false);
		}
	}

	return (
		<FormModal title={detail ? "Edit script destination" : "Add script destination"} onClose={onClose} busy={busy}>
			<Modal.Body>
				<Form id='script-destination-form' validationBehavior='aria' onSubmit={submit} className='flex flex-col gap-4'>
					<TextField
						autoFocus
						value={name}
						isInvalid={Boolean(errors.name)}
						onChange={(value) => {
							setName(value);
							setErrors((current) => ({ ...current, name: undefined }));
						}}
						maxLength={100}
					>
						<Label>Name</Label>
						<Input variant='secondary' />
						{errors.name ? <FieldError>{errors.name}</FieldError> : <Description>Scripts use this name to send events here.</Description>}
					</TextField>
					<TextField
						value={url}
						isInvalid={Boolean(errors.url)}
						onChange={(value) => {
							setUrl(value);
							setErrors((current) => ({ ...current, url: undefined }));
						}}
					>
						<Label>URL</Label>
						<Input variant='secondary' inputMode='url' placeholder='https://your-app.example/events' />
						<FieldError>{errors.url}</FieldError>
					</TextField>
				</Form>
			</Modal.Body>
			<DialogFooter form='script-destination-form' busy={busy} submitLabel={detail ? "Save" : "Add script destination"} onCancel={onClose} />
		</FormModal>
	);
}
