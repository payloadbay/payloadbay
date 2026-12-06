"use client";

import { use, useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertDialog, Button, Checkbox, CheckboxGroup, Chip, Description, FieldError, Form, Input, Label, ListBox, Modal, NumberField, Radio, RadioGroup, Select, Switch, Table, TextArea, TextField, toast } from "@heroui/react";
import { IconArrowDown, IconArrowUp, IconCheck, IconCopy, IconKey, IconPencil, IconPlus, IconRoute, IconTarget, IconTrash } from "@tabler/icons-react";
import { Page } from "@components/ui/page-header";
import { PageSection } from "@components/ui/page-section";
import { EmptyState, ErrorState, LoadingState, NoAccessState } from "@components/ui/page-state";
import { DialogFooter } from "@components/ui/dialog-form";
import { DurationField } from "@components/duration-field";
import { api, ApiFailure } from "@lib/api-client";
import { durationUnits, formatDuration } from "@lib/duration";
import { parseHeaderLines } from "@lib/header-lines";
import { describeAction, describeCondition, lowerFirst, type RoutingAction, type RoutingCondition, type RoutingRule } from "@lib/routing";
import type { ProjectSummary } from "@types";

type Mode = "single" | "broadcast";

type RunnerState = "never_connected" | "connected" | "disconnected" | "delivery_failed";

type Target = {
	id: string;
	groupId: string;
	name: string;
	kind: "http" | "runner";
	position: number;
	enabled: boolean;
	deliveryUrl: string | null;
	healthUrl: string | null;
	hasDeliveryHeaders: boolean;
	hasHealthHeaders: boolean;
	healthIntervalSeconds: number;
	healthTimeoutMs: number;
	deliveryTimeoutMs: number;
	runner?: { hasCredential: boolean; state: RunnerState; lastSeenAt: string | null };
	health: {
		healthy: boolean;
		lastCheckedAt: string | null;
		lastStatus: number | null;
		lastError: string | null;
	};
};

type Group = {
	id: string;
	name: string;
	maxWaitSeconds: number;
	mode: Mode;
	routingRules: RoutingRule[];
	defaultAction: RoutingAction | null;
	version: number;
	targets: Target[];
};

type RouteSummary = { id: string; name: string; forward_group_id: string | null };

const modeLabels: Record<Mode, { title: string; description: string }> = {
	single: { title: "Deliver to the first healthy target", description: "Each event goes to one target: the first healthy one in priority order." },
	broadcast: { title: "Deliver to every target", description: "Each event goes to all targets, and each one is retried on its own." },
};

const runnerLabels: Record<RunnerState, string> = {
	never_connected: "Not connected yet",
	connected: "Connected",
	disconnected: "Disconnected",
	delivery_failed: "Paused after a failed delivery",
};

const docsUrl = "https://github.com/payloadbay/payloadbay/blob/master/docs/runner/forwarding-target.md";

function failureMessage(cause: unknown, fallback: string) {
	return cause instanceof Error ? cause.message : fallback;
}

function stateOf(target: Target): { label: string; color: "success" | "danger" | "warning" | "default" } {
	if (!target.enabled) return { label: "Turned off", color: "default" };
	if (target.runner) return { label: runnerLabels[target.runner.state], color: target.runner.state === "connected" ? "success" : target.runner.state === "never_connected" ? "default" : target.runner.state === "delivery_failed" ? "warning" : "danger" };

	return target.health.healthy ? { label: "Healthy", color: "success" } : { label: "Unhealthy", color: "danger" };
}

function lastStatusOf(target: Target) {
	if (target.runner) return "—";
	if (target.health.lastStatus) return "HTTP " + target.health.lastStatus;

	return target.health.lastError ? "No answer" : "—";
}

export default function TargetsPage({ params }: { params: Promise<{ projectId: string }> }) {
	const { projectId } = use(params);

	const [project, setProject] = useState<ProjectSummary | null>(null);
	const [groups, setGroups] = useState<Group[]>([]);
	const [routes, setRoutes] = useState<RouteSummary[]>([]);
	const [loading, setLoading] = useState(true);
	const [failure, setFailure] = useState<{ message: string; forbidden: boolean } | null>(null);

	const [groupForm, setGroupForm] = useState<{ group?: Group } | null>(null);
	const [routingFor, setRoutingFor] = useState<Group | null>(null);
	const [targetForm, setTargetForm] = useState<{ group: Group; target?: Target } | null>(null);
	const [runnerFor, setRunnerFor] = useState<{ target: Target; token?: string } | null>(null);
	const [confirming, setConfirming] = useState<{
		title: string;
		body: string;
		action: string;
		run: () => Promise<void>;
	} | null>(null);
	const [confirmBusy, setConfirmBusy] = useState(false);

	const load = useCallback(async () => {
		try {
			const [nextProject, nextGroups, nextRoutes] = await Promise.all([api<ProjectSummary>("/projects/" + projectId), api<Group[]>("/projects/" + projectId + "/target-groups"), api<RouteSummary[]>("/projects/" + projectId + "/endpoints")]);
			setProject(nextProject);
			setGroups(nextGroups);
			setRoutes(nextRoutes);
			setFailure(null);
		} catch (cause) {
			setFailure({ message: failureMessage(cause, "Delivery targets are unavailable"), forbidden: cause instanceof ApiFailure && cause.status === 403 });
		} finally {
			setLoading(false);
		}
	}, [projectId]);

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect -- the first load reads the project and its groups from the API
		void load();
	}, [load]);

	async function confirmed() {
		if (!confirming) return;
		setConfirmBusy(true);
		try {
			await confirming.run();
			setConfirming(null);
			await load();
		} catch (cause) {
			toast.danger("That could not be done", { description: failureMessage(cause, "Try again."), timeout: 8000 });
		} finally {
			setConfirmBusy(false);
		}
	}

	if (loading) return <LoadingState label='Loading delivery targets…' size='page' />;
	if (failure?.forbidden)
		return (
			<Page title='Delivery targets'>
				<NoAccessState title='You cannot view delivery targets' description='Ask a project administrator for access to this project.' />
			</Page>
		);
	if (failure || !project) return <ErrorState size='page' title='Delivery targets unavailable' description={failure?.message} onRetry={() => void load()} />;

	const canEdit = project.permissions.includes("destinations.configure");

	function removeGroup(group: Group) {
		setConfirming({
			title: `Delete ${group.name}?`,
			body: "The group and its targets are removed. Events already received are kept.",
			action: "Delete group",
			run: async () => {
				try {
					await api("/target-groups/" + group.id, { method: "DELETE" });
				} catch (cause) {
					if (cause instanceof ApiFailure && cause.code === "group_in_use") throw new Error("A route still sends events to this group. Delete that route first.");
					throw cause;
				}
			},
		});
	}

	function removeTarget(target: Target) {
		setConfirming({
			title: `Delete ${target.name}?`,
			body: "It stops receiving events. Events already received are kept.",
			action: "Delete target",
			run: async () => {
				try {
					await api("/targets/" + target.id, { method: "DELETE" });
				} catch (cause) {
					if (cause instanceof ApiFailure && cause.code === "target_in_routing") throw new Error("A routing rule still uses this target. Remove it from the rules first.");
					throw cause;
				}
			},
		});
	}

	return (
		<Page
			title='Delivery targets'
			description='Groups of applications that receive your events, with the health of each one.'
			actions={
				canEdit && (
					<Button variant='primary' onPress={() => setGroupForm({})}>
						<IconPlus size={18} aria-hidden='true' />
						New group
					</Button>
				)
			}
		>
			{groups.length === 0 && (
				<EmptyState
					title='No target groups yet'
					description='Create a group to send events to the first healthy application or to all of them.'
					icon={<IconTarget />}
					action={
						canEdit && (
							<Button variant='secondary' onPress={() => setGroupForm({})}>
								New group
							</Button>
						)
					}
				/>
			)}
			{groups.map((group) => {
				const users = routes.filter((route) => route.forward_group_id === group.id).map((route) => route.name);
				const receiving = group.mode === "single" ? group.targets.find((target) => target.enabled && (target.runner ? target.runner.state === "connected" : target.health.healthy)) : undefined;

				return (
					<PageSection
						key={group.id}
						card
						title={group.name}
						description={`${modeLabels[group.mode].title}. Waits up to ${formatDuration(group.maxWaitSeconds)} for a target to be ready.`}
						actions={
							canEdit && (
								<>
									<Button variant='secondary' onPress={() => setTargetForm({ group })}>
										<IconPlus size={18} aria-hidden='true' />
										Add target
									</Button>
									<Button isIconOnly size='sm' variant='ghost' aria-label={"Edit group " + group.name} onPress={() => setGroupForm({ group })}>
										<IconPencil size={18} aria-hidden='true' />
									</Button>
									<Button isIconOnly size='sm' variant='danger-soft' aria-label={"Delete group " + group.name} onPress={() => removeGroup(group)}>
										<IconTrash size={18} aria-hidden='true' />
									</Button>
								</>
							)
						}
					>
						<p className='text-muted mb-3 text-sm'>{users.length ? "Used by " + users.join(", ") : "No route sends events to this group yet."}</p>
						{group.targets.length ? (
							<Table>
								<Table.ScrollContainer>
									<Table.Content aria-label={"Targets in " + group.name} className='w-full min-w-[44rem]'>
										<Table.Header>
											<Table.Column isRowHeader>Target</Table.Column>
											<Table.Column>Priority</Table.Column>
											<Table.Column>State</Table.Column>
											<Table.Column>Last check</Table.Column>
											<Table.Column>Last status</Table.Column>
											<Table.Column className='text-right'>Actions</Table.Column>
										</Table.Header>
										<Table.Body>
											{group.targets.map((target) => {
												const state = stateOf(target);

												return (
													<Table.Row key={target.id} id={target.id}>
														<Table.Cell>
															<div className='flex min-w-0 flex-col gap-1'>
																<span className='flex flex-wrap items-center gap-2 font-medium'>
																	{target.name}
																	<Chip size='sm' variant='soft'>
																		{target.kind === "runner" ? "Runner" : "HTTP"}
																	</Chip>
																	{receiving?.id === target.id && (
																		<Chip size='sm' color='accent' variant='soft'>
																			Receiving events
																		</Chip>
																	)}
																</span>
																{target.deliveryUrl && <span className='text-muted max-w-xs truncate text-sm'>{target.deliveryUrl}</span>}
																<span className='md:hidden'>
																	<Chip size='sm' color={state.color} variant='soft'>
																		{state.label}
																	</Chip>
																</span>
															</div>
														</Table.Cell>
														<Table.Cell>{target.position}</Table.Cell>
														<Table.Cell>
															<Chip size='sm' color={state.color} variant='soft'>
																{state.label}
															</Chip>
														</Table.Cell>
														<Table.Cell>{target.health.lastCheckedAt ? <time dateTime={target.health.lastCheckedAt}>{new Date(target.health.lastCheckedAt).toLocaleString()}</time> : "Not checked yet"}</Table.Cell>
														<Table.Cell>{lastStatusOf(target)}</Table.Cell>
														<Table.Cell className='text-right'>
															{canEdit && (
																<div className='flex justify-end gap-2'>
																	{target.kind === "runner" && (
																		<Button isIconOnly size='sm' variant='ghost' aria-label={"Runner token for " + target.name} onPress={() => setRunnerFor({ target })}>
																			<IconKey size={18} aria-hidden='true' />
																		</Button>
																	)}
																	<Button isIconOnly size='sm' variant='ghost' aria-label={"Edit target " + target.name} onPress={() => setTargetForm({ group, target })}>
																		<IconPencil size={18} aria-hidden='true' />
																	</Button>
																	<Button isIconOnly size='sm' variant='danger-soft' aria-label={"Delete target " + target.name} onPress={() => removeTarget(target)}>
																		<IconTrash size={18} aria-hidden='true' />
																	</Button>
																</div>
															)}
														</Table.Cell>
													</Table.Row>
												);
											})}
										</Table.Body>
									</Table.Content>
								</Table.ScrollContainer>
							</Table>
						) : (
							<EmptyState
								bare
								title='No targets in this group'
								description='Add the application that should receive events.'
								icon={<IconTarget />}
								action={
									canEdit && (
										<Button variant='secondary' onPress={() => setTargetForm({ group })}>
											Add target
										</Button>
									)
								}
							/>
						)}
						<RoutingOverview group={group} canEdit={canEdit} onEdit={() => setRoutingFor(group)} />
					</PageSection>
				);
			})}
			{groupForm && (
				<GroupDialog
					projectId={projectId}
					group={groupForm.group}
					onClose={() => setGroupForm(null)}
					onSaved={() => {
						setGroupForm(null);
						void load();
					}}
				/>
			)}
			{routingFor && (
				<RoutingDialog
					group={routingFor}
					onClose={() => setRoutingFor(null)}
					onSaved={() => {
						setRoutingFor(null);
						void load();
					}}
				/>
			)}
			{targetForm && (
				<TargetDialog
					group={targetForm.group}
					target={targetForm.target}
					onClose={() => setTargetForm(null)}
					onSaved={(saved, token) => {
						setTargetForm(null);
						if (saved.kind === "runner") setRunnerFor({ target: saved, token });
						void load();
					}}
				/>
			)}
			{runnerFor && (
				<RunnerDialog
					key={runnerFor.target.id}
					target={runnerFor.target}
					initialToken={runnerFor.token}
					onClose={() => setRunnerFor(null)}
					onChanged={() => void load()}
					onRevoke={() => {
						const target = runnerFor.target;
						setRunnerFor(null);
						setConfirming({
							title: `Revoke the token for ${target.name}?`,
							body: "The Runner using it disconnects and this target stops receiving events until you generate a new token.",
							action: "Revoke token",
							run: () => api("/targets/" + target.id + "/runner", { method: "DELETE" }),
						});
					}}
				/>
			)}
			<AlertDialog
				isOpen={confirming !== null}
				onOpenChange={(next) => {
					if (!next && !confirmBusy) setConfirming(null);
				}}
			>
				<AlertDialog.Backdrop isKeyboardDismissDisabled={false}>
					<AlertDialog.Container>
						<AlertDialog.Dialog>
							<AlertDialog.Header>
								<AlertDialog.Icon status='danger' />
								<AlertDialog.Heading>{confirming?.title}</AlertDialog.Heading>
							</AlertDialog.Header>
							<AlertDialog.Body>
								<p>{confirming?.body}</p>
							</AlertDialog.Body>
							<AlertDialog.Footer>
								<Button variant='secondary' isDisabled={confirmBusy} onPress={() => setConfirming(null)}>
									Cancel
								</Button>
								<Button variant='danger' isPending={confirmBusy} onPress={() => void confirmed()}>
									{confirming?.action}
								</Button>
							</AlertDialog.Footer>
						</AlertDialog.Dialog>
					</AlertDialog.Container>
				</AlertDialog.Backdrop>
			</AlertDialog>
		</Page>
	);
}

type FormModalProps = {
	title: string;
	onClose: () => void;
	busy: boolean;
	wide?: boolean;
	children: React.ReactNode;
};

function FormModal({ title, onClose, busy, wide, children }: FormModalProps) {
	return (
		<Modal
			isOpen
			onOpenChange={(next) => {
				if (!next && !busy) onClose();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size={wide ? "cover" : "lg"}>
					<Modal.Dialog aria-label={title} className={"max-h-[calc(100dvh-2rem)] w-full overflow-y-auto " + (wide ? "max-w-3xl" : "max-w-lg")}>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>{title}</Modal.Heading>
						</Modal.Header>
						{children}
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

type GroupDialogProps = {
	projectId: string;
	group?: Group;
	onClose: () => void;
	onSaved: () => void;
};

function GroupDialog({ projectId, group, onClose, onSaved }: GroupDialogProps) {
	const [name, setName] = useState(group?.name ?? "");
	const [mode, setMode] = useState<Mode>(group?.mode ?? "single");
	const [maxWait, setMaxWait] = useState(group?.maxWaitSeconds ?? 86400);
	const [nameError, setNameError] = useState("");
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setBusy(true);
		try {
			const json = { name, mode, maxWaitSeconds: maxWait };
			if (group) await api("/target-groups/" + group.id, { method: "PATCH", json });
			else await api("/projects/" + projectId + "/target-groups", { method: "POST", json });
			onSaved();
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "name_conflict") setNameError("A group with this name already exists.");
			else toast.danger("The group could not be saved", { description: failureMessage(cause, "Try again."), timeout: 8000 });
		} finally {
			setBusy(false);
		}
	}

	return (
		<FormModal title={group ? "Edit group" : "New group"} onClose={onClose} busy={busy}>
			<Modal.Body>
				<Form id='target-group-form' onSubmit={submit} className='flex flex-col gap-4'>
					<TextField
						isRequired
						autoFocus
						value={name}
						isInvalid={Boolean(nameError)}
						onChange={(next) => {
							setName(next);
							setNameError("");
						}}
						maxLength={100}
					>
						<Label>Group name</Label>
						<Input variant='secondary' />
						<FieldError>{nameError}</FieldError>
					</TextField>
					<RadioGroup variant='secondary' value={mode} onChange={(next) => setMode(next as Mode)}>
						<Label>How events are delivered</Label>
						{(Object.keys(modeLabels) as Mode[]).map((key) => (
							<Radio key={key} value={key}>
								<Radio.Content>
									<Radio.Control>
										<Radio.Indicator />
									</Radio.Control>
									{modeLabels[key].title}
								</Radio.Content>
								<Description>{modeLabels[key].description}</Description>
							</Radio>
						))}
					</RadioGroup>
					<DurationField label='Longest wait for a target' value={maxWait} onChange={setMaxWait} units={[durationUnits.minutes, durationUnits.hours, durationUnits.days]} min={60} max={2592000} description='An event that finds no ready target is kept and retried for this long.' />
				</Form>
			</Modal.Body>
			<DialogFooter form='target-group-form' busy={busy} submitLabel={group ? "Save group" : "Create group"} onCancel={onClose} />
		</FormModal>
	);
}

type TargetDialogProps = {
	group: Group;
	target?: Target;
	onClose: () => void;
	onSaved: (saved: Target, token?: string) => void;
};

function TargetDialog({ group, target, onClose, onSaved }: TargetDialogProps) {
	const [kind, setKind] = useState<"http" | "runner">(target?.kind ?? "http");
	const [name, setName] = useState(target?.name ?? "");
	const [position, setPosition] = useState(target?.position ?? Math.max(0, ...group.targets.map((item) => item.position)) + 1);
	const [enabled, setEnabled] = useState(target?.enabled ?? true);
	const [deliveryUrl, setDeliveryUrl] = useState(target?.deliveryUrl ?? "");
	const [healthUrl, setHealthUrl] = useState(target?.healthUrl ?? "");
	const [deliveryHeaders, setDeliveryHeaders] = useState("");
	const [healthHeaders, setHealthHeaders] = useState("");
	const [clearDeliveryHeaders, setClearDeliveryHeaders] = useState(false);
	const [clearHealthHeaders, setClearHealthHeaders] = useState(false);
	const [checkEvery, setCheckEvery] = useState(target?.healthIntervalSeconds ?? 15);
	const [healthTimeout, setHealthTimeout] = useState((target?.healthTimeoutMs ?? 5000) / 1000);
	const [deliveryTimeout, setDeliveryTimeout] = useState((target?.deliveryTimeoutMs ?? 15000) / 1000);
	const [nameError, setNameError] = useState("");
	const [busy, setBusy] = useState(false);

	const http = kind === "http";

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setBusy(true);
		try {
			const common = { name, position, enabled };
			let json: Record<string, unknown> = common;
			if (http) {
				const delivery = parseHeaderLines(deliveryHeaders).headers;
				const health = parseHeaderLines(healthHeaders).headers;
				json = {
					...common,
					deliveryUrl,
					healthUrl: healthUrl || deliveryUrl,
					healthIntervalSeconds: checkEvery,
					healthTimeoutMs: Math.round(healthTimeout * 1000),
					deliveryTimeoutMs: Math.round(deliveryTimeout * 1000),
					...(Object.keys(delivery).length ? { deliveryHeaders: delivery } : clearDeliveryHeaders ? { deliveryHeaders: {} } : {}),
					...(Object.keys(health).length ? { healthHeaders: health } : clearHealthHeaders ? { healthHeaders: {} } : {}),
				};
			}

			if (target) {
				onSaved(await api<Target>("/targets/" + target.id, { method: "PATCH", json }));

				return;
			}

			const created = await api<Target>("/target-groups/" + group.id + "/targets", { method: "POST", json: { kind, ...json } });
			let token: string | undefined;
			if (kind === "runner") {
				try {
					token = (await api<{ token: string }>("/targets/" + created.id + "/runner", { method: "POST" })).token;
				} catch {
					// The Runner step opens without a token and offers to generate one.
				}
			}

			onSaved(created, token);
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "name_conflict") setNameError("A target with this name already exists in the group.");
			else toast.danger("The target could not be saved", { description: failureMessage(cause, "Try again."), timeout: 8000 });
		} finally {
			setBusy(false);
		}
	}

	const title = target ? "Edit target" : "New target";

	return (
		<FormModal title={title} onClose={onClose} busy={busy}>
			<Modal.Body>
				<Form id='target-form' onSubmit={submit} className='flex flex-col gap-4'>
					{!target && (
						<RadioGroup variant='secondary' value={kind} onChange={(next) => setKind(next as "http" | "runner")}>
							<Label>Kind of target</Label>
							<Radio value='http'>
								<Radio.Content>
									<Radio.Control>
										<Radio.Indicator />
									</Radio.Control>
									Application with a web address
								</Radio.Content>
								<Description>Events are sent to its address, and its health is checked.</Description>
							</Radio>
							<Radio value='runner'>
								<Radio.Content>
									<Radio.Control>
										<Radio.Indicator />
									</Radio.Control>
									Application on a private computer
								</Radio.Content>
								<Description>A Runner on that computer picks up events. No public address needed.</Description>
							</Radio>
						</RadioGroup>
					)}
					<TextField
						isRequired
						autoFocus
						value={name}
						isInvalid={Boolean(nameError)}
						onChange={(next) => {
							setName(next);
							setNameError("");
						}}
						maxLength={100}
					>
						<Label>Name</Label>
						<Input variant='secondary' />
						<FieldError>{nameError}</FieldError>
					</TextField>
					{http && (
						<>
							<TextField isRequired type='url' value={deliveryUrl} onChange={setDeliveryUrl}>
								<Label>Address that receives events</Label>
								<Input variant='secondary' placeholder='https://your-app.example/events' />
								<FieldError />
							</TextField>
							<TextField type='url' value={healthUrl} onChange={setHealthUrl}>
								<Label>Address to check</Label>
								<Input variant='secondary' placeholder='Same as above' />
								<Description>Leave empty to check the address that receives events.</Description>
								<FieldError />
							</TextField>
							<HeaderField label='Headers sent with events' saved={Boolean(target?.hasDeliveryHeaders)} value={deliveryHeaders} onChange={setDeliveryHeaders} clear={clearDeliveryHeaders} onClear={setClearDeliveryHeaders} />
							<HeaderField label='Headers sent with checks' saved={Boolean(target?.hasHealthHeaders)} value={healthHeaders} onChange={setHealthHeaders} clear={clearHealthHeaders} onClear={setClearHealthHeaders} />
						</>
					)}
					<NumberField variant='secondary' isRequired value={position} onChange={setPosition} minValue={1} maxValue={1000}>
						<Label>Priority</Label>
						<NumberField.Group>
							<NumberField.DecrementButton />
							<NumberField.Input />
							<NumberField.IncrementButton />
						</NumberField.Group>
						<Description>Lower numbers are tried first.</Description>
						<FieldError />
					</NumberField>
					{http && (
						<>
							<DurationField label='Check every' value={checkEvery} onChange={setCheckEvery} units={[durationUnits.seconds, durationUnits.minutes]} min={2} max={3600} />
							<DurationField label='Wait for a check' value={healthTimeout} onChange={setHealthTimeout} units={[durationUnits.seconds]} min={1} max={30} />
							<DurationField label='Wait for a delivery' value={deliveryTimeout} onChange={setDeliveryTimeout} units={[durationUnits.seconds]} min={1} max={60} />
						</>
					)}
					<Switch isSelected={enabled} onChange={setEnabled}>
						<Switch.Control>
							<Switch.Thumb />
						</Switch.Control>
						<Switch.Content>
							<Label>Receives events</Label>
						</Switch.Content>
					</Switch>
				</Form>
			</Modal.Body>
			<DialogFooter form='target-form' busy={busy} submitLabel={target ? "Save target" : kind === "runner" ? "Create and get token" : "Create target"} onCancel={onClose} />
		</FormModal>
	);
}

/** Write-only headers: saved values are never shown, a new entry replaces them. */
type HeaderFieldProps = {
	label: string;
	saved: boolean;
	value: string;
	onChange: (next: string) => void;
	clear: boolean;
	onClear: (next: boolean) => void;
};

function HeaderField({ label, saved, value, onChange, clear, onClear }: HeaderFieldProps) {
	return (
		<div className='flex flex-col gap-2'>
			<TextField value={value} onChange={onChange} validate={(next) => parseHeaderLines(next).error ?? null}>
				<Label>{label}</Label>
				<TextArea variant='secondary' rows={2} placeholder={saved ? "Saved. Type new headers to replace them." : "Authorization: Bearer your-key"} autoComplete='off' spellCheck={false} className='font-mono' />
				<Description>One per line, as Name: value. Saved values are hidden.</Description>
				<FieldError />
			</TextField>
			{saved && (
				<Checkbox isSelected={clear} onChange={onClear}>
					<Checkbox.Control>
						<Checkbox.Indicator />
					</Checkbox.Control>
					<Checkbox.Content>
						<Label>Remove the saved headers</Label>
					</Checkbox.Content>
				</Checkbox>
			)}
		</div>
	);
}

type RunnerDialogProps = {
	target: Target;
	initialToken?: string;
	onClose: () => void;
	onChanged: () => void;
	onRevoke: () => void;
};

function RunnerDialog({ target, initialToken, onClose, onChanged, onRevoke }: RunnerDialogProps) {
	const [token, setToken] = useState(initialToken ?? "");
	const [hasCredential, setHasCredential] = useState(target.runner?.hasCredential || Boolean(initialToken));
	const [copied, setCopied] = useState(false);
	const [busy, setBusy] = useState(false);

	async function generate() {
		setBusy(true);
		try {
			setToken((await api<{ token: string }>("/targets/" + target.id + "/runner", { method: "POST" })).token);
			setHasCredential(true);
			onChanged();
		} catch (cause) {
			toast.danger("The token could not be created", { description: failureMessage(cause, "Try again."), timeout: 8000 });
		} finally {
			setBusy(false);
		}
	}

	async function copy() {
		try {
			await navigator.clipboard.writeText(token);
			setCopied(true);
		} catch {
			toast.danger("Copy did not work", { description: "Select the token and copy it by hand.", timeout: 8000 });
		}
	}

	const state = target.runner?.state ?? "never_connected";

	return (
		<FormModal title={token ? "Your Runner token" : "Runner for " + target.name} onClose={onClose} busy={busy}>
			<Modal.Body className='flex flex-col gap-4'>
				{token ? (
					<>
						<p>Copy this token now. It is shown only once. If you lose it, generate a new one.</p>
						<div className='flex items-end gap-2'>
							<TextField isReadOnly className='min-w-0 flex-1' value={token}>
								<Label>Runner token</Label>
								<Input variant='secondary' className='font-mono' onFocus={(event) => event.currentTarget.select()} />
							</TextField>
							<Button variant='secondary' onPress={() => void copy()} aria-label={copied ? "Token copied" : "Copy token"}>
								{copied ? <IconCheck size={18} aria-hidden='true' /> : <IconCopy size={18} aria-hidden='true' />}
								{copied ? "Copied" : "Copy"}
							</Button>
						</div>
						<ol className='flex list-decimal flex-col gap-1 pl-5 text-sm'>
							<li>Install the Runner on the computer that runs your application.</li>
							<li>Start it with this token.</li>
							<li>This target shows as Connected once the Runner is running.</li>
						</ol>
						<a className='text-accent text-sm underline' href={docsUrl} target='_blank' rel='noreferrer'>
							Read the Runner guide
						</a>
					</>
				) : (
					<>
						<p className='flex items-center gap-2'>
							Status:
							<Chip size='sm' color={state === "connected" ? "success" : state === "never_connected" ? "default" : "danger"} variant='soft'>
								{hasCredential ? runnerLabels[state] : "No token yet"}
							</Chip>
						</p>
						<p className='text-muted text-sm'>{hasCredential ? "Generating a new token disconnects the Runner that uses the current one." : "Generate a token to connect a Runner to this target."}</p>
						{hasCredential && (
							<div>
								<Button variant='danger-soft' onPress={onRevoke}>
									Revoke token
								</Button>
							</div>
						)}
					</>
				)}
			</Modal.Body>
			{token ? (
				<Modal.Footer>
					<Button variant='primary' onPress={onClose}>
						Done
					</Button>
				</Modal.Footer>
			) : (
				<DialogFooter submitLabel={hasCredential ? "Generate new token" : "Generate token"} onSubmit={() => void generate()} busy={busy} onCancel={onClose} cancelLabel='Close' />
			)}
		</FormModal>
	);
}

function nameOfTarget(group: Group) {
	return (id: string) => group.targets.find((target) => target.id === id)?.name ?? "a removed target";
}

function RoutingOverview({ group, canEdit, onEdit }: { group: Group; canEdit: boolean; onEdit: () => void }) {
	const nameOf = nameOfTarget(group);
	const empty = group.routingRules.length === 0 && !group.defaultAction;

	return (
		<section aria-label={"Routing rules for " + group.name} className='border-separator mt-4 flex flex-col gap-2 border-t pt-4'>
			<div className='flex flex-wrap items-center justify-between gap-2'>
				<h3 className='font-semibold'>Routing rules</h3>
				{canEdit && group.targets.length > 0 && (
					<Button size='sm' variant='secondary' onPress={onEdit}>
						<IconRoute size={16} aria-hidden='true' />
						Edit routing
					</Button>
				)}
			</div>
			{empty ? (
				<p className='text-muted text-sm'>No rules. {modeLabels[group.mode].description} Add rules to send some events to a different target, to copy events to another target, or to pick a healthy target at random.</p>
			) : (
				<>
					<ol className='flex list-decimal flex-col gap-1 pl-5 text-sm'>
						{group.routingRules.map((rule, index) => (
							<li key={index}>
								{rule.name && <span className='font-medium'>{rule.name}: </span>}
								If {lowerFirst(describeCondition(rule.when))}, {lowerFirst(describeAction(rule.then, nameOf))}.
							</li>
						))}
					</ol>
					<p className='text-sm'>Otherwise: {lowerFirst(group.defaultAction ? describeAction(group.defaultAction, nameOf) : modeLabels[group.mode].title)}.</p>
				</>
			)}
		</section>
	);
}

type Option = { id: string; label: string; disabled?: boolean };

type ChoiceProps = {
	label: string;
	value: string;
	onChange: (next: string) => void;
	options: Option[];
};

function Choice({ label, value, onChange, options }: ChoiceProps) {
	return (
		<Select fullWidth variant='secondary' value={value} onChange={(key) => onChange(String(key ?? ""))}>
			<Label>{label}</Label>
			<Select.Trigger>
				<Select.Value />
				<Select.Indicator />
			</Select.Trigger>
			<Select.Popover>
				<ListBox>
					{options.map((option) => (
						<ListBox.Item key={option.id} id={option.id} textValue={option.label} isDisabled={option.disabled}>
							{option.label}
							<ListBox.ItemIndicator />
						</ListBox.Item>
					))}
				</ListBox>
			</Select.Popover>
		</Select>
	);
}

const sourceOptions: Option[] = [
	{ id: "header", label: "A header of the request" },
	{ id: "route", label: "The route that received it" },
	{ id: "body", label: "A field in the JSON body" },
];

const operatorOptions: Option[] = [
	{ id: "equals", label: "is" },
	{ id: "not_equals", label: "is not" },
	{ id: "contains", label: "contains" },
	{ id: "exists", label: "is present" },
];

function ConditionFields({ condition, onChange }: { condition: RoutingCondition; onChange: (next: RoutingCondition) => void }) {
	const source = condition.source;
	const operators = source === "route" ? operatorOptions.filter((option) => option.id !== "exists") : operatorOptions;

	return (
		<div className='grid gap-3 sm:grid-cols-2'>
			<Choice
				label='When'
				value={source}
				options={sourceOptions}
				onChange={(next) => {
					const nextSource = next as RoutingCondition["source"];
					onChange({
						source: nextSource,
						...(nextSource === "route" ? {} : { field: "" }),
						operator: nextSource === "route" && condition.operator === "exists" ? "equals" : condition.operator,
						value: condition.value ?? "",
					});
				}}
			/>
			{source !== "route" && (
				<TextField isRequired value={condition.field ?? ""} onChange={(field) => onChange({ ...condition, field })} maxLength={200}>
					<Label>{source === "header" ? "Header name" : "Field path"}</Label>
					<Input variant='secondary' placeholder={source === "header" ? "x-preview" : "pull_request.number"} />
					<FieldError />
				</TextField>
			)}
			<Choice label='Condition' value={condition.operator} options={operators} onChange={(operator) => onChange({ ...condition, operator: operator as RoutingCondition["operator"] })} />
			{condition.operator !== "exists" && (
				<TextField isRequired value={condition.value ?? ""} onChange={(value) => onChange({ ...condition, value })} maxLength={1000}>
					<Label>Value</Label>
					<Input variant='secondary' />
					<FieldError />
				</TextField>
			)}
		</div>
	);
}

function actionOptions(group: Group, withGroupSetting: boolean): Option[] {
	return [...(withGroupSetting ? [{ id: "group", label: "Use the group setting" }] : []), { id: "first_healthy", label: "Send to the first healthy target" }, { id: "target", label: "Send to one specific target" }, { id: "all", label: "Send to every target" }, { id: "random_healthy", label: "Send to one healthy target at random" }, { id: "primary_copy", label: "Send to a main target and copy to others", disabled: group.targets.length < 2 }];
}

type ActionFieldsProps = {
	group: Group;
	action: RoutingAction | null;
	onChange: (next: RoutingAction | null) => void;
	withGroupSetting?: boolean;
	label: string;
};

function ActionFields({ group, action, onChange, withGroupSetting = false, label }: ActionFieldsProps) {
	const targets = group.targets.map((target) => ({ id: target.id, label: target.name + (target.kind === "runner" ? " (Runner)" : "") }));
	const first = group.targets[0]?.id ?? "";

	function change(type: string) {
		if (type === "group") onChange(null);
		else if (type === "first_healthy" || type === "all" || type === "random_healthy") onChange({ type });
		else if (type === "target") onChange({ type, target: first });
		else onChange({ type: "primary_copy", primary: first, copies: group.targets[1] ? [group.targets[1].id] : [] });
	}

	return (
		<div className='flex flex-col gap-3'>
			<Choice label={label} value={action?.type ?? "group"} options={actionOptions(group, withGroupSetting)} onChange={change} />
			{action?.type === "first_healthy" && (
				<Choice
					label='Try first'
					value={action.preferKind ?? "position"}
					options={[
						{ id: "position", label: "By priority only" },
						{ id: "runner", label: "Runner targets, when connected" },
						{ id: "http", label: "Targets with a web address" },
					]}
					onChange={(next) => onChange({ type: "first_healthy", ...(next === "position" ? {} : { preferKind: next as "runner" | "http" }) })}
				/>
			)}
			{action?.type === "target" && <Choice label='Target' value={action.target} options={targets} onChange={(target) => onChange({ type: "target", target })} />}
			{action?.type === "primary_copy" && (
				<>
					<Choice label='Main target' value={action.primary} options={targets} onChange={(primary) => onChange({ type: "primary_copy", primary, copies: action.copies.filter((id) => id !== primary) })} />
					<CheckboxGroup variant='secondary' value={action.copies} onChange={(copies) => onChange({ type: "primary_copy", primary: action.primary, copies: copies.slice(0, 5) })}>
						<Label>Also send a copy to</Label>
						{targets
							.filter((target) => target.id !== action.primary)
							.map((target) => (
								<Checkbox key={target.id} value={target.id}>
									<Checkbox.Control>
										<Checkbox.Indicator />
									</Checkbox.Control>
									<Checkbox.Content>
										<Label>{target.label}</Label>
									</Checkbox.Content>
								</Checkbox>
							))}
						<Description>The main target decides whether the event counts as delivered. A copy never changes that, even when it fails.</Description>
					</CheckboxGroup>
				</>
			)}
		</div>
	);
}

type DraftRule = RoutingRule & { key: string };

function RoutingDialog({ group, onClose, onSaved }: { group: Group; onClose: () => void; onSaved: () => void }) {
	const draft = (rule: RoutingRule): DraftRule => ({ ...rule, key: crypto.randomUUID() });

	const [rules, setRules] = useState<DraftRule[]>(() => group.routingRules.map(draft));
	const [fallback, setFallback] = useState<RoutingAction | null>(group.defaultAction);
	const [busy, setBusy] = useState(false);

	const limit = 20;

	function update(index: number, next: Partial<RoutingRule>) {
		setRules((current) => current.map((rule, position) => (position === index ? { ...rule, ...next } : rule)));
	}

	function move(index: number, by: number) {
		setRules((current) => {
			const next = [...current];
			const [moved] = next.splice(index, 1);
			next.splice(index + by, 0, moved);

			return next;
		});
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setBusy(true);
		try {
			const routingRules = rules.map(({ name, when, then }) => ({
				...(name?.trim() ? { name: name.trim() } : {}),
				when: {
					source: when.source,
					...(when.source === "route" ? {} : { field: when.field }),
					operator: when.operator,
					...(when.operator === "exists" ? {} : { value: when.value }),
				},
				then,
			}));
			await api("/target-groups/" + group.id, { method: "PATCH", json: { routingRules, defaultAction: fallback } });
			onSaved();
		} catch (cause) {
			toast.danger("The routing rules could not be saved", { description: failureMessage(cause, "Try again."), timeout: 8000 });
		} finally {
			setBusy(false);
		}
	}

	return (
		<FormModal title={"Routing for " + group.name} onClose={onClose} busy={busy} wide>
			<Modal.Body>
				<Form id='routing-form' onSubmit={submit} className='flex flex-col gap-4'>
					<p className='text-muted text-sm'>Rules are checked from the top. The first rule that matches decides where the event goes. The choice is made when the event arrives and is kept when you replay it.</p>
					{rules.length === 0 && <p className='text-sm'>No rules yet. Every event follows the setting below.</p>}
					<ol className='flex flex-col gap-4'>
						{rules.map((rule, index) => (
							<li key={rule.key}>
								<fieldset className='border-separator flex flex-col gap-3 rounded-xl border p-3'>
									<legend className='px-1 text-sm font-medium'>Rule {index + 1}</legend>
									<TextField value={rule.name ?? ""} onChange={(name) => update(index, { name })} maxLength={100}>
										<Label>Name (optional)</Label>
										<Input variant='secondary' placeholder='Preview 42' />
									</TextField>
									<ConditionFields condition={rule.when} onChange={(when) => update(index, { when })} />
									<ActionFields group={group} label='Then' action={rule.then} onChange={(then) => update(index, { then: then ?? { type: "first_healthy" } })} />
									<div className='flex justify-end gap-2'>
										<Button isIconOnly size='sm' variant='ghost' aria-label={"Move rule " + (index + 1) + " up"} isDisabled={index === 0} onPress={() => move(index, -1)}>
											<IconArrowUp size={18} aria-hidden='true' />
										</Button>
										<Button isIconOnly size='sm' variant='ghost' aria-label={"Move rule " + (index + 1) + " down"} isDisabled={index === rules.length - 1} onPress={() => move(index, 1)}>
											<IconArrowDown size={18} aria-hidden='true' />
										</Button>
										<Button isIconOnly size='sm' variant='danger-soft' aria-label={"Delete rule " + (index + 1)} onPress={() => setRules((current) => current.filter((_, position) => position !== index))}>
											<IconTrash size={18} aria-hidden='true' />
										</Button>
									</div>
								</fieldset>
							</li>
						))}
					</ol>
					<div>
						<Button
							variant='secondary'
							isDisabled={rules.length >= limit}
							onPress={() =>
								setRules((current) => [
									...current,
									draft({
										when: {
											source: "header",
											field: "",
											operator: "equals",
											value: "",
										},
										then: { type: "first_healthy" },
									}),
								])
							}
						>
							<IconPlus size={18} aria-hidden='true' />
							Add rule
						</Button>
						{rules.length >= limit && <p className='text-muted mt-1 text-sm'>A group can have up to {limit} rules.</p>}
					</div>
					<fieldset className='border-separator flex flex-col gap-3 rounded-xl border p-3'>
						<legend className='px-1 text-sm font-medium'>When no rule matches</legend>
						<ActionFields group={group} label='Then' action={fallback} onChange={setFallback} withGroupSetting />
					</fieldset>
				</Form>
			</Modal.Body>
			<DialogFooter form='routing-form' busy={busy} submitLabel='Save routing' onCancel={onClose} />
		</FormModal>
	);
}
