"use client";

import { LoadingState } from "@components/ui/page-state";
import { useState } from "react";
import { Button, Modal, Select, ListBox, Label, Chip } from "@heroui/react";
import { DialogFooter } from "@components/ui/dialog-form";
import { IconFileImport } from "@tabler/icons-react";
import { api } from "@lib/api-client";
import { formatScript } from "@lib/script-document";
import { notify } from "@lib/feedback";
import { formatRelative } from "@lib/format";

type Helper = {
	id: string;
	name: string;
	scope: { type: string };
	createdAt?: string;
	exports?: string[];
};

const scopeLabels: Record<string, string> = {
	instance: "Instance",
	organization: "Organization",
	workspace: "Workspace",
	project: "Project",
};

type HelperImportPickerProps = {
	scope: { type: "instance" | "organization" | "workspace" | "project"; id: string };
	body: string;
	disabled?: boolean;
	onImport: (body: string, name: string, revisionId: string) => void;
};

export function HelperImportPicker({ scope, body, disabled, onImport }: HelperImportPickerProps) {
	const [open, setOpen] = useState(false);
	const [helpers, setHelpers] = useState<Helper[]>([]);
	const [selected, setSelected] = useState<Helper | null>(null);
	const [exports, setExports] = useState<string[]>([]);
	const [busy, setBusy] = useState(false);
	const [loadError, setLoadError] = useState("");

	async function show() {
		setLoadError("");
		setSelected(null);
		setExports([]);
		setOpen(true);
		setBusy(true);
		try {
			setHelpers(await api("/shared-code?scopeType=" + scope.type + "&scopeId=" + scope.id));
		} catch (cause) {
			setLoadError(cause instanceof Error ? cause.message : "Check your connection and try again.");
		} finally {
			setBusy(false);
		}
	}

	async function choose(id: string) {
		setBusy(true);
		try {
			const helper = await api<Helper>("/shared-code/" + id);
			setSelected(helper);
			setExports(helper.exports ?? []);
		} catch (cause) {
			notify.failed("Couldn't open that helper", { description: cause instanceof Error ? cause.message : undefined });
		} finally {
			setBusy(false);
		}
	}

	async function insert() {
		if (!selected) return;
		setBusy(true);
		try {
			const result = await api<{ body: string; name: string; revisionId: string }>("/shared-code/" + selected.id + "/import", { method: "POST", json: { scope, body, exports } });
			onImport(await formatScript(result.body), result.name, result.revisionId);
			setOpen(false);
		} catch (cause) {
			notify.failed("Couldn't add the import", { description: cause instanceof Error ? cause.message : undefined, retry: () => void insert() });
		} finally {
			setBusy(false);
		}
	}

	return (
		<>
			<Button variant='secondary' size='sm' isDisabled={disabled} onPress={() => void show()}>
				<IconFileImport size={16} />
				Import helper
			</Button>
			<Modal
				isOpen={open}
				onOpenChange={(value) => {
					if (!busy) setOpen(value);
				}}
			>
				<Modal.Backdrop>
					<Modal.Container size='lg'>
						<Modal.Dialog aria-label='Import helper'>
							<Modal.CloseTrigger />
							<Modal.Header>
								<Modal.Heading>Import helper</Modal.Heading>
							</Modal.Header>
							<Modal.Body className='flex flex-col gap-4'>
								<p className='text-muted text-sm'>Adds an import to the top of the script.</p>
								<Select
									variant='secondary'
									aria-label='Helper revision'
									value={selected?.id ?? null}
									onChange={(value) => {
										if (value) void choose(String(value));
									}}
									isDisabled={busy}
									placeholder='Choose helper'
								>
									<Label>Helper</Label>
									<Select.Trigger>
										<Select.Value />
										<Select.Indicator />
									</Select.Trigger>
									<Select.Popover>
										<ListBox>
											{helpers.map((helper) => (
												<ListBox.Item id={helper.id} key={helper.id} textValue={helper.name}>
													<span className='min-w-0 truncate font-mono'>{helper.name}</span>
													<Chip size='sm' variant='soft'>
														{scopeLabels[helper.scope.type] ?? helper.scope.type}
													</Chip>
													{helper.createdAt && <span className='text-muted text-xs'>{formatRelative(helper.createdAt)}</span>}
													<ListBox.ItemIndicator />
												</ListBox.Item>
											))}
										</ListBox>
									</Select.Popover>
								</Select>
								{selected && (
									<Select variant='secondary' aria-label='Helper exports' selectionMode='multiple' value={exports} onChange={(keys) => setExports(keys.map(String))} placeholder='Select exports'>
										<Label>Exports</Label>
										<Select.Trigger>
											<Select.Value />
											<Select.Indicator />
										</Select.Trigger>
										<Select.Popover>
											<ListBox selectionMode='multiple'>
												{(selected.exports ?? []).map((name) => (
													<ListBox.Item key={name} id={name} textValue={name}>
														{name}
														<ListBox.ItemIndicator />
													</ListBox.Item>
												))}
											</ListBox>
										</Select.Popover>
									</Select>
								)}
								{busy && <LoadingState label='Loading…' />}
								{!busy && loadError && (
									<div role='alert' className='flex flex-wrap items-center gap-2 text-sm'>
										<span className='text-danger'>Couldn&apos;t load helpers. {loadError}</span>
										<Button size='sm' variant='secondary' onPress={() => void show()}>
											Try again
										</Button>
									</div>
								)}
								{!busy && !loadError && !helpers.length && <p className='text-muted text-sm'>No helpers yet. Create one in Shared code.</p>}
							</Modal.Body>
							<DialogFooter submitLabel='Insert import' isDisabled={busy || !selected || !exports.length} onSubmit={() => void insert()} />
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>
		</>
	);
}
