"use client";

import { useId, useState, type ReactNode } from "react";
import { Button, Chip, Label, Modal, Spinner, TextField } from "@heroui/react";
import { IconAlertTriangle, IconChevronRight, IconX } from "@tabler/icons-react";
import { nodeTitle } from "@contracts/flow";
import { PlainInput } from "@components/ui/plain-input";
import { RelativeTime } from "@components/ui/relative-time";
import { RowMenu } from "@components/ui/row-menu";
import { cn } from "@lib/cn";
import { pluralize } from "@lib/format";
import { changeNote, type FlowChange, type SetupTask } from "./flow-model";
import { NodeIcon } from "./flow-icons";

export type VersionRow = {
	id: string;
	number: number;
	note: string | null;
	by: string | null;
	at: string;
	current: boolean;
};

type VersionsPanelProps = {
	versions: VersionRow[];
	/** "draft" or a version id. */
	selected: string;
	changes: number;
	published: boolean;
	canRestore: boolean;
	/** The version being restored, shown with a spinner in place of its menu. */
	restoring: string | null;
	/** The version whose flow is still loading. */
	loading: string | null;
	onSelect: (id: string) => void;
	onRestore: (id: string) => void;
	onClose: () => void;
};

/** The route's published versions beside the canvas: look at one, or make it the draft again. Same width as the test run. */
export function VersionsPanel({ versions, selected, changes, published, canRestore, restoring, loading, onSelect, onRestore, onClose }: VersionsPanelProps) {
	return (
		<aside aria-label='Versions' className='border-border bg-surface flex w-90 shrink-0 flex-col border-l max-md:absolute max-md:inset-0 max-md:z-20 max-md:w-full'>
			<div className='border-border flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4'>
				<span className='flex-1 text-sm font-semibold'>Versions</span>
				<Button isIconOnly size='sm' variant='ghost' aria-label='Close versions' className='size-7 min-w-0' onPress={onClose}>
					<IconX size={16} aria-hidden='true' />
				</Button>
			</div>
			<div className='min-h-0 flex-1 overflow-y-auto pb-2'>
				<Row selected={selected === "draft"} title='Draft' detail={!published ? "Not published yet" : changes ? pluralize(changes, "change") : "Same as the published version"} onPress={() => onSelect("draft")} />
				{versions.map((version) => (
					<Row
						key={version.id}
						selected={selected === version.id}
						title={version.note || `Version ${version.number}`}
						detail={
							<>
								{version.note ? `Version ${version.number} · ` : ""}
								<RelativeTime value={version.at} />
								{version.by ? ` · ${version.by}` : ""}
							</>
						}
						onPress={() => onSelect(version.id)}
						extra={
							<>
								{version.current && (
									<Chip size='sm' variant='soft' color='accent' className='shrink-0'>
										Current
									</Chip>
								)}
								{restoring === version.id || loading === version.id ? (
									<span className='grid size-9 shrink-0 place-items-center md:size-8'>
										<Spinner size='sm' aria-label={restoring === version.id ? `Restoring version ${version.number}` : `Loading version ${version.number}`} />
									</span>
								) : (
									<RowMenu
										label={`Actions for version ${version.number}`}
										items={[
											{ id: "look", label: "Look at it", onAction: () => onSelect(version.id) },
											{
												id: "restore",
												label: "Restore to draft",
												isDisabled: !canRestore || Boolean(restoring),
												onAction: () => onRestore(version.id),
											},
										]}
									/>
								)}
							</>
						}
					/>
				))}
			</div>
		</aside>
	);
}

type RowProps = {
	selected: boolean;
	title: string;
	detail: ReactNode;
	onPress: () => void;
	extra?: ReactNode;
};

function Row({ selected, title, detail, onPress, extra }: RowProps) {
	return (
		<div className={cn("mx-2 mt-1 flex min-h-14 items-center gap-2 rounded-lg py-2 pr-1 pl-3", selected ? "bg-surface-secondary" : "hover:bg-surface-secondary")}>
			<button type='button' aria-current={selected || undefined} onClick={onPress} className='min-w-0 flex-1 text-left outline-none'>
				<span className='block truncate text-sm font-medium'>{title}</span>
				<span className='text-muted block truncate text-xs'>{detail}</span>
			</button>
			{extra}
		</div>
	);
}

/** Why the last publish failed, with the nodes it names. */
export type PublishProblem = { message: string; nodes: { id: string; title: string }[] };

type PublishDialogProps = {
	isOpen: boolean;
	onClose: () => void;
	version: number;
	tasks: SetupTask[];
	changes: FlowChange[];
	first: boolean;
	untested: boolean;
	/** The failure of the last try, shown until the note changes or the dialog closes. */
	problem: PublishProblem | null;
	onOpen: (nodeId: string) => void;
	onPublish: (note: string) => Promise<boolean>;
};

/** Publishing: either the setup that is still missing, or the new version with an optional note. Enter publishes. */
export function PublishDialog({ isOpen, onClose, version, tasks, changes, first, untested, problem, onOpen, onPublish }: PublishDialogProps) {
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);

	const formId = useId();

	const blocked = tasks.length > 0;
	const shownProblem = failed && !busy ? problem : null;

	const close = () => {
		setFailed(false);
		onClose();
	};

	const submit = async () => {
		if (busy) return;
		setBusy(true);
		setFailed(false);
		const done = await onPublish(note.trim());
		setBusy(false);
		if (done) {
			setNote("");
			close();
		} else setFailed(true);
	};

	return (
		<Modal isOpen={isOpen} onOpenChange={(open) => !open && !busy && close()}>
			<Modal.Backdrop>
				<Modal.Container placement='center' size='md'>
					<Modal.Dialog>
						<Modal.Header>
							<Modal.Heading>{blocked ? "Finish setup first" : `Publish version ${version}`}</Modal.Heading>
						</Modal.Header>
						<Modal.Body>
							{blocked ? (
								<>
									<p className='text-muted mb-3 text-sm'>{tasks.length === 1 ? "One node isn't ready. Requests would stop there." : `${tasks.length} things are left. Requests would stop at them.`}</p>
									<ul className='flex flex-col gap-1'>
										{tasks.map((task, index) => (
											<li key={index}>
												<button
													type='button'
													onClick={() => {
														close();
														onOpen(task.node.id);
													}}
													className='hover:bg-surface-secondary flex min-h-12 w-full min-w-0 items-center gap-3 rounded-lg px-2 text-left'
												>
													<NodeIcon node={task.node} size={20} connected={false} />
													<span className='min-w-0 flex-1'>
														<span className='block truncate text-sm font-medium'>{nodeTitle(task.node)}</span>
														<span className='text-warning block truncate text-xs'>{task.text}</span>
													</span>
													<IconChevronRight size={16} aria-hidden='true' className='text-muted shrink-0' />
												</button>
											</li>
										))}
									</ul>
								</>
							) : (
								<form
									id={formId}
									className='flex flex-col gap-3'
									onSubmit={(event) => {
										event.preventDefault();
										void submit();
									}}
								>
									<p className='text-sm'>New requests use it right away. Events already received keep their version.</p>
									{changes.length > 0 && <p className='text-muted text-sm'>{changeNote(changes, first)}.</p>}
									{untested && (
										<p className='text-warning flex items-center gap-2 text-sm'>
											<IconAlertTriangle size={16} aria-hidden='true' className='shrink-0' />
											Not tested since your last change.
										</p>
									)}
									<TextField
										value={note}
										onChange={(value) => {
											setNote(value);
											setFailed(false);
										}}
										maxLength={500}
									>
										<Label>
											Note <span className='text-muted text-xs font-normal'>Optional</span>
										</Label>
										<PlainInput autoFocus placeholder='What changed, for the version list' />
									</TextField>
									{shownProblem && (
										<div role='alert' className='flex min-w-0 flex-col gap-1'>
											<p className='text-danger flex min-w-0 items-start gap-2 text-sm'>
												<IconAlertTriangle size={16} aria-hidden='true' className='mt-0.5 shrink-0' />
												<span className='min-w-0 break-words'>{shownProblem.message}</span>
											</p>
											{shownProblem.nodes.length > 0 && (
												<div className='flex flex-wrap gap-1 pl-6'>
													{shownProblem.nodes.map((node) => (
														<Button
															key={node.id}
															size='sm'
															variant='ghost'
															onPress={() => {
																close();
																onOpen(node.id);
															}}
														>
															Open {node.title}
															<IconChevronRight size={16} aria-hidden='true' />
														</Button>
													))}
												</div>
											)}
										</div>
									)}
								</form>
							)}
						</Modal.Body>
						<Modal.Footer>
							<Button variant='ghost' onPress={close} isDisabled={busy}>
								{blocked ? "Close" : "Cancel"}
							</Button>
							{!blocked && (
								<Button type='submit' form={formId} isPending={busy}>
									{busy && <Spinner size='sm' color='current' aria-hidden='true' />}
									Publish version {version}
								</Button>
							)}
						</Modal.Footer>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
