"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { Button, Checkbox, CheckboxGroup, Description, Disclosure, FieldError, Form, Label, ListBox, Modal, Select, TextField } from "@heroui/react";
import { PlainInput, PlainTextArea } from "@components/ui/plain-input";
import { IconArrowDown, IconArrowUp, IconCode, IconPlugConnected, IconPlus, IconWorld, IconX } from "@tabler/icons-react";
import { DialogFooter } from "@components/ui/dialog-form";
import { OptionCards } from "@components/ui/option-cards";
import { isTestReceiverUrl, nameForUrl, TestReceiverOffer, testReceiverHint } from "@components/test-receiver";
import { DurationField, durationError } from "@components/duration-field";
import { GiveUpField, isHttpUrl, StrategyCards } from "./new-destination";
import { strategyLabels, type Destination, type Strategy, type Target } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { durationUnits, formatDuration } from "@lib/duration";
import { notify } from "@lib/feedback";
import { parseHeaderLines } from "@lib/header-lines";
import Link from "next/link";
import { describeAction, describeCondition, lowerFirst, type RoutingAction, type RoutingCondition, type RoutingRule } from "@lib/routing";
import { craneDisplayName, type CraneCredential } from "@lib/crane";
import { pluralize } from "@lib/format";
import { resolveStatus } from "@lib/status";

export function failureMessage(cause: unknown, fallback: string) {
	return cause instanceof Error ? cause.message : fallback;
}

/**
 * Gives the targets positions 1…n in the given order. Only targets whose position changes are saved, so the
 * next event follows the new order.
 */
export async function applyOrder(ordered: Target[]) {
	await Promise.all(ordered.map((target, index) => (target.position === index + 1 ? null : api("/targets/" + target.id, { method: "PATCH", json: { position: index + 1 } }))));
}

type FormModalProps = {
	title: string;
	subtitle?: ReactNode;
	onClose: () => void;
	busy: boolean;
	wide?: boolean;
	children: ReactNode;
};

export function FormModal({ title, subtitle, onClose, busy, wide, children }: FormModalProps) {
	return (
		<Modal
			isOpen
			onOpenChange={(next) => {
				if (!next && !busy) onClose();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size='lg'>
					<Modal.Dialog aria-label={title} className={"max-h-[calc(100dvh-2rem)] w-full overflow-y-auto " + (wide ? "max-w-3xl" : "max-w-lg")}>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>{title}</Modal.Heading>
							{subtitle && <p className='text-muted truncate text-sm'>{subtitle}</p>}
						</Modal.Header>
						{children}
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

// Destination (target group) create and edit

type DestinationDialogProps = {
	projectId: string;
	destination?: Destination;
	onClose: () => void;
	onSaved: (saved: Destination) => void;
};

export function DestinationDialog({ projectId, destination, onClose, onSaved }: DestinationDialogProps) {
	const [name, setName] = useState(destination?.name ?? "");
	const [strategy, setStrategy] = useState<Strategy>(destination?.mode ?? "single");
	const [maxWait, setMaxWait] = useState(destination?.maxWaitSeconds ?? 86400);
	const [nameError, setNameError] = useState("");
	const [submitted, setSubmitted] = useState(false);
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setSubmitted(true);

		if (!name.trim()) {
			setNameError("Enter a name.");

			return;
		}

		if (durationError(maxWait, 60, 2592000)) return;

		setBusy(true);
		try {
			const json = { name: name.trim(), mode: strategy, maxWaitSeconds: maxWait };
			const saved = destination ? await api<Destination>("/target-groups/" + destination.id, { method: "PATCH", json }) : await api<Destination>("/projects/" + projectId + "/target-groups", { method: "POST", json });
			onSaved(saved);
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "name_conflict") setNameError("A destination with this name already exists.");
			else notify.failed("Couldn't save the destination", { description: failureMessage(cause, "Try again.") });
		} finally {
			setBusy(false);
		}
	}

	return (
		<FormModal title={destination ? "Edit destination" : "New destination"} onClose={onClose} busy={busy}>
			<Modal.Body>
				<Form id='destination-form' autoComplete='off' validationBehavior='aria' onSubmit={submit} className='flex flex-col gap-4'>
					<TextField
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
						<PlainInput variant='secondary' placeholder='Production app' />
						<FieldError>{nameError}</FieldError>
					</TextField>
					<StrategyCards value={strategy} onChange={setStrategy} />
					<GiveUpField value={maxWait} onChange={setMaxWait} showError={submitted} />
				</Form>
			</Modal.Body>
			<DialogFooter form='destination-form' busy={busy} submitLabel={destination ? "Save destination" : "Create destination"} onCancel={onClose} />
		</FormModal>
	);
}

// Target create and edit

type TargetDialogProps = {
	projectId: string;
	destination: Destination;
	target?: Target;
	/** The kind for a new target, such as the one chosen on the project overview. The kind cards stay hidden then. */
	initialKind?: Target["kind"];
	/** The kind picked at first when the kind cards show, such as the kind of the destination's last target. */
	defaultKind?: Target["kind"];
	/** The project's Cranes, so a new Crane target can join a running one instead of getting its own token. */
	cranes?: CraneCredential[];
	onClose: () => void;
	/** `crane` is set when a new Crane target was connected; it has a token only for a new Crane. */
	onSaved: (saved: Target, crane?: CraneConnected) => void;
};

/** Priority choices as ranks: "1 · first", "3 · after Preview PR 615". */
function priorityOptions(others: Target[]) {
	return Array.from({ length: others.length + 1 }, (_, index) => ({
		id: String(index + 1),
		label: index === 0 ? "1 · first" : `${index + 1} · after ${others[index - 1]!.name}`,
	}));
}

/** The kinds a target can have, each with its outcome in one line. A new kind adds an entry here and its fields below. */
export const targetKindOptions = [
	{
		id: "http",
		title: "HTTP endpoint",
		description: "A public URL that receives POST requests",
		icon: <IconWorld />,
	},
	{
		id: "crane",
		title: "Crane",
		description: "An app on your machine or private network, through a Crane",
		icon: <IconPlugConnected />,
	},
];

export const targetKindNames: Record<Target["kind"], string> = { http: "HTTP endpoint", crane: "Crane" };

type Authentication = "keep" | "none" | "bearer" | "custom";

type HealthMode = "delivery" | "custom";

export function TargetDialog({ projectId, destination, target, initialKind, defaultKind, cranes = [], onClose, onSaved }: TargetDialogProps) {
	const others = destination.targets.filter((item) => item.id !== target?.id);
	const currentRank = target ? destination.targets.findIndex((item) => item.id === target.id) + 1 : others.length + 1;

	const [kind, setKind] = useState<Target["kind"]>(target?.kind ?? initialKind ?? defaultKind ?? "http");
	const [name, setName] = useState(target?.name ?? "");
	const [rank, setRank] = useState(currentRank);
	const [deliveryUrl, setDeliveryUrl] = useState(target?.deliveryUrl ?? "");
	const [healthMode, setHealthMode] = useState<HealthMode>(target?.healthUrl && target.healthUrl !== target.deliveryUrl ? "custom" : "delivery");
	const [healthUrl, setHealthUrl] = useState(target?.healthUrl && target.healthUrl !== target.deliveryUrl ? target.healthUrl : "");
	const [authentication, setAuthentication] = useState<Authentication>(target?.hasDeliveryHeaders ? "keep" : "none");
	const [bearer, setBearer] = useState("");
	const [customHeaders, setCustomHeaders] = useState("");
	const [alsoForChecks, setAlsoForChecks] = useState(target ? target.hasHealthHeaders : true);
	const [checkEvery, setCheckEvery] = useState(target?.healthIntervalSeconds ?? 15);
	const [healthTimeout, setHealthTimeout] = useState((target?.healthTimeoutMs ?? 5000) / 1000);
	const [deliveryTimeout, setDeliveryTimeout] = useState((target?.deliveryTimeoutMs ?? 15000) / 1000);
	const [errors, setErrors] = useState<{
		name?: string;
		deliveryUrl?: string;
		healthUrl?: string;
		bearer?: string;
		headers?: string;
	}>({});
	const [craneId, setCraneId] = useState(() => defaultCrane(cranes));
	const [craneName, setCraneName] = useState("My laptop");
	const [craneNameError, setCraneNameError] = useState("");
	const [submitted, setSubmitted] = useState(false);
	const [busy, setBusy] = useState(false);

	const http = kind === "http";
	// A Crane target names its local URL. Only an older target saved without one may stay without it.
	const localUrlRequired = !target || Boolean(target.deliveryUrl);
	const joinsCrane = !target && !http && craneId !== "new";

	/** The headers sent with each event, or undefined to keep what is saved. */
	function headersToSend(): Record<string, string> | undefined {
		if (authentication === "keep") return undefined;
		if (authentication === "none") return {};
		if (authentication === "bearer") return { Authorization: "Bearer " + bearer.trim() };

		return parseHeaderLines(customHeaders).headers;
	}

	function changeHttpUrl(next: string) {
		setDeliveryUrl(next);
		if (!target) setName(nameForUrl(name, next));
		setErrors((current) => ({ ...current, deliveryUrl: undefined }));
	}

	function validate() {
		const next: typeof errors = {};
		if (!name.trim()) next.name = "Enter a name.";
		if (!http && (deliveryUrl || localUrlRequired) && !isHttpUrl(deliveryUrl)) next.deliveryUrl = deliveryUrl ? "Enter a URL that starts with http:// or https://." : "Enter the local URL of your app.";
		const craneNameMissing = !target && !http && craneId === "new" && !craneName.trim();
		setCraneNameError(craneNameMissing ? "Enter a name." : "");

		if (http) {
			if (!isHttpUrl(deliveryUrl)) next.deliveryUrl = "Enter a URL that starts with http:// or https://.";
			if (healthMode === "custom" && !isHttpUrl(healthUrl)) next.healthUrl = "Enter a URL that starts with http:// or https://.";
			if (authentication === "bearer" && !bearer.trim()) next.bearer = "Enter the token your app expects.";
			if (authentication === "custom") {
				const parsed = parseHeaderLines(customHeaders);
				if (parsed.error) next.headers = parsed.error;
				else if (!Object.keys(parsed.headers).length) next.headers = "Enter at least one header, like Authorization: Bearer abc.";
			}
		}

		setErrors(next);
		const durations = http ? [durationError(checkEvery, 2, 3600), durationError(healthTimeout, 1, 30), durationError(deliveryTimeout, 1, 60)] : [];

		return Object.keys(next).length === 0 && !craneNameMissing && durations.every((error) => !error);
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setSubmitted(true);
		if (!validate()) return;

		setBusy(true);
		try {
			const common = { name: name.trim(), enabled: target?.enabled ?? true };
			let json: Record<string, unknown> = common;
			if (!http && (deliveryUrl || target?.deliveryUrl)) json = { ...common, deliveryUrl: deliveryUrl || null };
			if (http) {
				const headers = headersToSend();
				json = {
					...common,
					deliveryUrl,
					healthUrl: healthMode === "custom" ? healthUrl : deliveryUrl,
					healthIntervalSeconds: checkEvery,
					healthTimeoutMs: Math.round(healthTimeout * 1000),
					deliveryTimeoutMs: Math.round(deliveryTimeout * 1000),
					...(headers ? { deliveryHeaders: headers, healthHeaders: alsoForChecks ? headers : {} } : target && target.hasHealthHeaders !== alsoForChecks && !alsoForChecks ? { healthHeaders: {} } : {}),
				};
			}

			const saved = target ? await api<Target>("/targets/" + target.id, { method: "PATCH", json }) : await api<Target>("/target-groups/" + destination.id + "/targets", { method: "POST", json: { kind, ...json, position: Math.max(0, ...destination.targets.map((item) => item.position)) + 1 } });

			if (rank !== currentRank || !target) {
				const ordered = [...others];
				ordered.splice(rank - 1, 0, saved);
				await applyOrder(ordered);
			}

			let crane: CraneConnected | undefined;
			if (!target && kind === "crane") {
				try {
					crane = await connectTarget(projectId, saved, craneId, craneName);
				} catch (cause) {
					// The target is saved; its row offers Connect to try again.
					notify.failed("Couldn't connect " + saved.name + " to a Crane", { description: craneFailure(cause) });
				}
			}

			onSaved(saved, crane);
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "name_conflict") setErrors({ name: "A target with this name already exists in this destination." });
			else if (cause instanceof ApiFailure && cause.code === "crane_url_required") setErrors({ deliveryUrl: "This target shares its Crane with other targets, so it needs a local URL." });
			else if (cause instanceof ApiFailure && cause.code === "invalid_target" && cause.message.endsWith("not allowed")) setErrors({ deliveryUrl: "This address isn't allowed on this instance." });
			else notify.failed("Couldn't save the target", { description: failureMessage(cause, "Try again.") });
		} finally {
			setBusy(false);
		}
	}

	const authOptions: Option[] = [...(target?.hasDeliveryHeaders ? [{ id: "keep", label: "Keep the saved headers" }] : []), { id: "none", label: "None" }, { id: "bearer", label: "Bearer token" }, { id: "custom", label: "Custom headers" }];

	return (
		<FormModal title={target ? "Edit target" : "Add target"} subtitle={target ? `${targetKindNames[target.kind]} in ${destination.name}` : "To " + destination.name} onClose={onClose} busy={busy}>
			<Modal.Body>
				<Form id='target-form' autoComplete='off' validationBehavior='aria' onSubmit={submit} className='flex flex-col gap-4'>
					{!target && !initialKind && <OptionCards label='Kind' value={kind} onChange={(next) => setKind(next as Target["kind"])} options={targetKindOptions} />}
					<TextField
						autoFocus
						value={name}
						isInvalid={Boolean(errors.name)}
						onChange={(next) => {
							setName(next);
							setErrors((current) => ({ ...current, name: undefined }));
						}}
						maxLength={100}
					>
						<Label>Name</Label>
						<PlainInput variant='secondary' placeholder={http ? "Staging" : "Stripe handler"} />
						<FieldError>{errors.name}</FieldError>
					</TextField>
					{!http && (
						<TextField
							value={deliveryUrl}
							isInvalid={Boolean(errors.deliveryUrl)}
							onChange={(next) => {
								setDeliveryUrl(next.trim());
								setErrors((current) => ({ ...current, deliveryUrl: undefined }));
							}}
							maxLength={2048}
						>
							<Label>{localUrlRequired ? "Local URL" : "Local URL (optional)"}</Label>
							<PlainInput variant='secondary' mono inputMode='url' placeholder='http://localhost:3000/webhooks' />
							{errors.deliveryUrl ? <FieldError>{errors.deliveryUrl}</FieldError> : <Description>The address of your app, as the machine the Crane runs on sees it.</Description>}
						</TextField>
					)}
					{!http && !target && (
						<CraneChoice
							cranes={cranes}
							value={craneId}
							onChange={setCraneId}
							name={craneName}
							onNameChange={(next) => {
								setCraneName(next);
								setCraneNameError("");
							}}
							nameError={craneNameError}
						/>
					)}
					{http && (
						<>
							<TextField value={deliveryUrl} isInvalid={Boolean(errors.deliveryUrl)} onChange={changeHttpUrl}>
								<Label>Delivery URL</Label>
								<PlainInput mono variant='secondary' inputMode='url' placeholder='https://your-app.example/webhooks' />
								{errors.deliveryUrl ? <FieldError>{errors.deliveryUrl}</FieldError> : <Description>{isTestReceiverUrl(deliveryUrl) ? testReceiverHint : "Events are sent here as POST requests, with the sender's original headers."}</Description>}
							</TextField>
							{!target && <TestReceiverOffer onUse={changeHttpUrl} />}
							<Choice
								label='Authentication'
								value={authentication}
								options={authOptions}
								onChange={(next) => {
									setAuthentication(next as Authentication);
									setErrors((current) => ({ ...current, bearer: undefined, headers: undefined }));
								}}
							/>
							{authentication === "bearer" && (
								<TextField type='password' value={bearer} isInvalid={Boolean(errors.bearer)} onChange={setBearer}>
									<Label>Token</Label>
									<PlainInput mono variant='secondary' placeholder={target?.hasDeliveryHeaders ? "Replaces the saved headers" : "your-app-token"} />
									{errors.bearer ? <FieldError>{errors.bearer}</FieldError> : <Description>Sent as Authorization: Bearer with each event. It can&apos;t be shown again after saving.</Description>}
								</TextField>
							)}
							{authentication === "custom" && (
								<TextField value={customHeaders} onChange={setCustomHeaders} isInvalid={Boolean(errors.headers)}>
									<Label>Headers</Label>
									<PlainTextArea mono variant='secondary' rows={2} placeholder='X-Api-Key: your-key' />
									{errors.headers ? <FieldError>{errors.headers}</FieldError> : <Description>One per line, as Name: value. Saved values stay hidden.</Description>}
								</TextField>
							)}
							{(authentication === "bearer" || authentication === "custom") && (
								<Checkbox isSelected={alsoForChecks} onChange={setAlsoForChecks}>
									<Checkbox.Control>
										<Checkbox.Indicator />
									</Checkbox.Control>
									<Checkbox.Content>
										<Label>Also send with health checks</Label>
									</Checkbox.Content>
								</Checkbox>
							)}
						</>
					)}
					{others.length > 0 && (
						<Select fullWidth variant='secondary' value={String(rank)} onChange={(key) => setRank(Number(key))}>
							<Label>Priority</Label>
							<Select.Trigger>
								<Select.Value />
								<Select.Indicator />
							</Select.Trigger>
							<Select.Popover>
								<ListBox>
									{priorityOptions(others).map((option) => (
										<ListBox.Item key={option.id} id={option.id} textValue={option.label}>
											{option.label}
											<ListBox.ItemIndicator />
										</ListBox.Item>
									))}
								</ListBox>
							</Select.Popover>
						</Select>
					)}
					{http && (
						<Disclosure defaultExpanded={Boolean(errors.healthUrl) || healthMode === "custom"} className='border-border rounded-xl border px-3 py-2'>
							<Disclosure.Heading>
								<Disclosure.Trigger className='flex w-full items-center justify-between text-sm font-medium'>
									Health check and timeouts
									<Disclosure.Indicator />
								</Disclosure.Trigger>
							</Disclosure.Heading>
							<Disclosure.Content>
								<Disclosure.Body className='flex flex-col gap-4 pt-3 pb-1'>
									<Choice
										label='Health check'
										value={healthMode}
										options={[
											{ id: "delivery", label: "Check the delivery URL", description: "A GET that gets any answer below 500 keeps the target in rotation" },
											{ id: "custom", label: "Check a separate health URL", description: "A GET to it must answer 2xx" },
										]}
										onChange={(next) => setHealthMode(next as HealthMode)}
									/>
									{healthMode === "custom" && (
										<TextField
											value={healthUrl}
											isInvalid={Boolean(errors.healthUrl)}
											onChange={(next) => {
												setHealthUrl(next);
												setErrors((current) => ({ ...current, healthUrl: undefined }));
											}}
										>
											<Label>Health check URL</Label>
											<PlainInput mono variant='secondary' inputMode='url' placeholder='https://your-app.example/health' />
											{errors.healthUrl ? <FieldError>{errors.healthUrl}</FieldError> : <Description>Checked with a GET every {formatDuration(checkEvery)}. A 2xx keeps the target in rotation.</Description>}
										</TextField>
									)}
									<DurationField label='Check every' value={checkEvery} onChange={setCheckEvery} units={[durationUnits.seconds, durationUnits.minutes]} min={2} max={3600} showError={submitted} />
									<DurationField label='Wait for a check' value={healthTimeout} onChange={setHealthTimeout} units={[durationUnits.seconds]} min={1} max={30} showError={submitted} />
									<DurationField label='Wait for a delivery' value={deliveryTimeout} onChange={setDeliveryTimeout} units={[durationUnits.seconds]} min={1} max={60} showError={submitted} />
								</Disclosure.Body>
							</Disclosure.Content>
						</Disclosure>
					)}
				</Form>
			</Modal.Body>
			<DialogFooter form='target-form' busy={busy} submitLabel={target ? "Save target" : kind === "crane" && !joinsCrane ? "Add and get token" : "Add target"} onCancel={onClose} />
		</FormModal>
	);
}

// Crane connection

/** The Crane to use: the default is the project's connected Crane (or its first one), so a new target needs no new token. */
function defaultCrane(cranes: CraneCredential[]) {
	return (cranes.find((crane) => crane.state === "connected") ?? cranes[0])?.id ?? "new";
}

type CraneChoiceProps = {
	cranes: CraneCredential[];
	value: string;
	onChange: (next: string) => void;
	name: string;
	onNameChange: (next: string) => void;
	nameError?: string;
	isDisabled?: boolean;
};

/** What joining an existing Crane means right now: served at once while it is connected, otherwise once it connects. */
export function craneChoiceNote(state: CraneCredential["state"] | undefined) {
	if (state === "connected") return "Served by this Crane, which is connected. No new token.";
	if (state === "disconnected") return "Served by this Crane once it reconnects. No new token.";

	return "Served by this Crane once it connects. No new token.";
}

/** Pick one of the project's Cranes or start a new one. Only a new Crane gets a token. */
function CraneChoice({ cranes, value, onChange, name, onNameChange, nameError, isDisabled }: CraneChoiceProps) {
	return (
		<>
			{cranes.length > 0 && (
				<Select fullWidth variant='secondary' value={value} onChange={(key) => onChange(String(key ?? "new"))} isDisabled={isDisabled}>
					<Label>Crane</Label>
					<Select.Trigger>
						<Select.Value />
						<Select.Indicator />
					</Select.Trigger>
					<Select.Popover>
						<ListBox>
							{cranes.map((crane) => (
								<ListBox.Item key={crane.id} id={crane.id} textValue={craneDisplayName(crane)}>
									<span className='flex min-w-0 flex-col'>
										<span className='truncate'>{craneDisplayName(crane)}</span>
										<span className='text-muted truncate text-xs'>
											{resolveStatus("crane", crane.state).label} · serves {pluralize(crane.targets.length, "target")}
										</span>
									</span>
									<ListBox.ItemIndicator />
								</ListBox.Item>
							))}
							<ListBox.Item id='new' textValue='New Crane'>
								New Crane
								<ListBox.ItemIndicator />
							</ListBox.Item>
						</ListBox>
					</Select.Popover>
					<Description>{value === "new" ? "Gets its own token, for a Crane on another machine." : craneChoiceNote(cranes.find((crane) => crane.id === value)?.state)}</Description>
				</Select>
			)}
			{value === "new" && (
				<TextField value={name} isInvalid={Boolean(nameError)} onChange={onNameChange} maxLength={100} isDisabled={isDisabled}>
					<Label>Crane name</Label>
					<PlainInput variant='secondary' placeholder='My laptop' />
					{nameError ? <FieldError>{nameError}</FieldError> : <Description>Where the Crane runs. One Crane can deliver to several apps there.</Description>}
				</TextField>
			)}
		</>
	);
}

/** The outcome of connecting a target to a Crane: a new Crane comes with its token, an existing one without. */
export type CraneConnected = { credential: CraneCredential; token?: string };

/** Connect a saved Crane target to a Crane: add it to an existing one, or create a new Crane and its token. */
async function connectTarget(projectId: string, target: Target, craneId: string, craneName: string): Promise<CraneConnected> {
	if (craneId === "new") {
		const created = await api<CraneCredential & { token: string }>("/projects/" + projectId + "/crane-credentials", { method: "POST", json: { targetIds: [target.id], name: craneName.trim(), move: true } });

		return { credential: created, token: created.token };
	}

	return { credential: await api<CraneCredential>("/crane-credentials/" + craneId + "/targets", { method: "POST", json: { targetIds: [target.id], move: true } }) };
}

function craneFailure(cause: unknown) {
	if (cause instanceof ApiFailure && cause.code === "crane_url_required") return "This Crane serves several targets, so the target needs a local URL. Edit the target and add one.";

	return failureMessage(cause, "Try again.");
}

type CraneDialogProps = {
	projectId: string;
	target: Target;
	cranes: CraneCredential[];
	onClose: () => void;
	onConnected: (result: CraneConnected) => void;
};

/** Connect a Crane target that no Crane serves yet: add it to one of the project's Cranes, or start a new one. */
export function CraneDialog({ projectId, target, cranes, onClose, onConnected }: CraneDialogProps) {
	const [craneId, setCraneId] = useState(() => defaultCrane(cranes));
	const [craneName, setCraneName] = useState("My laptop");
	const [nameError, setNameError] = useState("");
	const [busy, setBusy] = useState(false);

	const chosen = cranes.find((crane) => crane.id === craneId);

	async function connect() {
		if (craneId === "new" && !craneName.trim()) {
			setNameError("Enter a name.");

			return;
		}

		setBusy(true);
		try {
			onConnected(await connectTarget(projectId, target, craneId, craneName));
		} catch (cause) {
			notify.failed("Couldn't connect " + target.name, { description: craneFailure(cause), retry: () => void connect() });
		} finally {
			setBusy(false);
		}
	}

	return (
		<FormModal title={"Connect " + target.name} subtitle={target.deliveryUrl ?? undefined} onClose={onClose} busy={busy}>
			<Modal.Body className='flex flex-col gap-4'>
				<CraneChoice
					cranes={cranes}
					value={craneId}
					onChange={setCraneId}
					name={craneName}
					onNameChange={(next) => {
						setCraneName(next);
						setNameError("");
					}}
					nameError={nameError}
					isDisabled={busy}
				/>
			</Modal.Body>
			<DialogFooter submitLabel={chosen ? "Add to " + craneDisplayName(chosen) : "Create token"} onSubmit={() => void connect()} busy={busy} onCancel={onClose} />
		</FormModal>
	);
}

// Routing rules

function nameOfTarget(destination: Destination) {
	return (id: string) => destination.targets.find((target) => target.id === id)?.name ?? "a removed target";
}

type RoutingOverviewProps = {
	destination: Destination;
	canEdit: boolean;
	onEdit: (addRule: boolean) => void;
	/** Show only the rules that can match this route (its slug). */
	routeSlug?: string;
	/** Routes whose current scripts can pick the target themselves, which skips these rules. */
	scriptRoutes?: { name: string; href: string }[];
};

/** Whether a rule can match events of the route with this slug: every rule that doesn't test the route, and the route rules it passes. */
export function ruleCanMatchRoute(rule: RoutingRule, slug: string) {
	if (rule.when.source !== "route") return true;
	const value = rule.when.value ?? "";
	if (rule.when.operator === "equals") return slug === value;
	if (rule.when.operator === "not_equals") return slug !== value;
	if (rule.when.operator === "contains") return slug.includes(value);

	return true;
}

/** The card footer: one line while there are no rules, the rules in plain language once there are. */
export function RoutingOverview({ destination, canEdit, onEdit, routeSlug, scriptRoutes = [] }: RoutingOverviewProps) {
	const nameOf = nameOfTarget(destination);
	const rules = routeSlug === undefined ? destination.routingRules : destination.routingRules.filter((rule) => ruleCanMatchRoute(rule, routeSlug));
	const empty = rules.length === 0 && !destination.defaultAction;
	const editable = canEdit && destination.targets.length > 0;
	const hidden = destination.routingRules.length - rules.length;

	return (
		<section aria-label={"Routing rules for " + destination.name} className='flex min-w-0 flex-col gap-2'>
			<div className='flex min-w-0 flex-wrap items-center justify-between gap-2'>
				<p className='min-w-0 text-sm'>
					<span className='font-medium'>Routing rules</span>
					{empty && (
						<span className='text-muted'>
							{" "}
							· None. Every event follows the {destination.mode === "single" ? "failover order" : "strategy"}
							{routeSlug === undefined ? " above" : ""}.
						</span>
					)}
				</p>
				{editable && (
					<Button size='sm' variant='secondary' onPress={() => onEdit(destination.routingRules.length === 0 && !destination.defaultAction)}>
						{empty && <IconPlus size={16} aria-hidden='true' />}
						{empty ? "Add rule" : "Edit rules"}
					</Button>
				)}
			</div>
			{!empty && (
				<>
					<ol className='flex list-decimal flex-col gap-1 pl-5 text-sm'>
						{rules.map((rule, index) => (
							<li key={index} className='wrap-anywhere'>
								{rule.name && <span className='font-medium'>{rule.name}: </span>}
								If {lowerFirst(describeCondition(rule.when))}, {lowerFirst(describeAction(rule.then, nameOf))}.
							</li>
						))}
					</ol>
					<p className='text-sm'>Otherwise: {lowerFirst(destination.defaultAction ? describeAction(destination.defaultAction, nameOf) : strategyLabels[destination.mode].sentence)}.</p>
				</>
			)}
			{hidden > 0 && <p className='text-muted text-xs'>{hidden === 1 ? "1 rule applies only to other routes." : `${hidden} rules apply only to other routes.`}</p>}
			{scriptRoutes.length > 0 && (
				<p className='text-warning flex min-w-0 items-start gap-1.5 text-xs'>
					<IconCode size={14} aria-hidden='true' className='mt-0.5 shrink-0' />
					<span className='min-w-0'>
						{scriptRoutes.map((route, index) => (
							<span key={route.href}>
								{index > 0 && ", "}
								<Link href={route.href} className='underline underline-offset-2'>
									{route.name}
								</Link>
							</span>
						))}
						{scriptRoutes.length === 1 ? "'s script" : "' scripts"} can pick the target and skip these rules.
					</span>
				</p>
			)}
		</section>
	);
}

type Option = {
	id: string;
	label: string;
	description?: string;
	disabled?: boolean;
};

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
							{option.description ? (
								<span className='flex min-w-0 flex-col'>
									<span>{option.label}</span>
									<span className='text-muted text-xs'>{option.description}</span>
								</span>
							) : (
								option.label
							)}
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

type RouteChoice = { id: string; name: string; slug: string };

const otherRoute = "__other__";

function ConditionFields({ condition, onChange, routes = [] }: { condition: RoutingCondition; onChange: (next: RoutingCondition) => void; routes?: RouteChoice[] }) {
	const source = condition.source;
	// Routes are picked from the list by URL name; a typed URL name stays possible for a route that doesn't exist yet.
	const listed = routes.some((route) => route.slug === condition.value);

	const [typing, setTyping] = useState(() => Boolean(condition.value) && !listed);

	const pickRoute = source === "route" && routes.length > 0 && condition.operator !== "exists";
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
				<TextField value={condition.field ?? ""} onChange={(field) => onChange({ ...condition, field })} maxLength={200}>
					<Label>{source === "header" ? "Header name" : "Field path"}</Label>
					<PlainInput variant='secondary' placeholder={source === "header" ? "x-preview" : "pull_request.number"} />
				</TextField>
			)}
			<Choice label='Condition' value={condition.operator} options={operators} onChange={(operator) => onChange({ ...condition, operator: operator as RoutingCondition["operator"] })} />
			{pickRoute && (
				<Choice
					label='Route'
					value={typing || (!listed && condition.value) ? otherRoute : (condition.value ?? "")}
					options={[...routes.map((route) => ({ id: route.slug, label: `${route.name} (${route.slug})` })), { id: otherRoute, label: "Another URL name…" }]}
					onChange={(value) => {
						setTyping(value === otherRoute);
						onChange({ ...condition, value: value === otherRoute ? "" : value });
					}}
				/>
			)}
			{condition.operator !== "exists" && (!pickRoute || typing) && (
				<TextField value={condition.value ?? ""} onChange={(value) => onChange({ ...condition, value })} maxLength={1000}>
					<Label>{source === "route" ? "URL name" : "Value"}</Label>
					<PlainInput variant='secondary' mono={source === "route"} placeholder={source === "route" ? "orders-webhook" : undefined} />
				</TextField>
			)}
		</div>
	);
}

/** Each action with its outcome in one line. In a Failover destination "first healthy target" is what the strategy does already, and says so. */
function actionOptions(destination: Destination, withStrategy: boolean): Option[] {
	const failover = destination.mode === "single";

	return [
		...(withStrategy ? [{ id: "group", label: "Follow the strategy (" + strategyLabels[destination.mode].chip + ")", description: strategyLabels[destination.mode].sentence }] : []),
		{ id: "first_healthy", label: "Send to the first healthy target" + (withStrategy && failover ? " (same as the strategy)" : ""), description: "The next target takes over when one fails; can try Crane targets first" },
		{ id: "target", label: "Send to one specific target", description: "The event waits for that target; no other takes over" },
		{ id: "all", label: "Send to every target", description: "Each target gets a copy, retried on its own" },
		{ id: "random_healthy", label: "Send to one healthy target at random", description: "Spreads events across the healthy targets" },
		{
			id: "primary_copy",
			label: "Send to a main target and copy to others",
			description: destination.targets.length < 2 ? "Needs at least two targets" : "Only the main target decides whether the event is delivered",
			disabled: destination.targets.length < 2,
		},
	];
}

type ActionFieldsProps = {
	destination: Destination;
	action: RoutingAction | null;
	onChange: (next: RoutingAction | null) => void;
	withStrategy?: boolean;
	label: string;
};

function ActionFields({ destination, action, onChange, withStrategy = false, label }: ActionFieldsProps) {
	const targets = destination.targets.map((target) => ({ id: target.id, label: target.name + (target.kind === "crane" ? " (Crane)" : "") }));
	const first = destination.targets[0]?.id ?? "";

	function change(type: string) {
		if (type === "group") onChange(null);
		else if (type === "first_healthy" || type === "all" || type === "random_healthy") onChange({ type });
		else if (type === "target") onChange({ type, target: first });
		else onChange({ type: "primary_copy", primary: first, copies: destination.targets[1] ? [destination.targets[1].id] : [] });
	}

	return (
		<div className='flex flex-col gap-3'>
			<Choice label={label} value={action?.type ?? "group"} options={actionOptions(destination, withStrategy)} onChange={change} />
			{action?.type === "first_healthy" && (
				<Choice
					label='Try first'
					value={action.preferKind ?? "position"}
					options={[
						{ id: "position", label: "By priority only" },
						{ id: "crane", label: "Crane targets, when connected" },
						{ id: "http", label: "HTTP targets" },
					]}
					onChange={(next) => onChange({ type: "first_healthy", ...(next === "position" ? {} : { preferKind: next as "crane" | "http" }) })}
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

const emptyRule: RoutingRule = {
	when: {
		source: "header",
		field: "",
		operator: "equals",
		value: "",
	},
	then: { type: "first_healthy" },
};

type RoutingDialogProps = {
	destination: Destination;
	/** Routes that deliver to this destination, offered when a rule matches on the route. */
	routes?: RouteChoice[];
	/** Open with a new, empty rule at the end. */
	addRule?: boolean;
	onClose: () => void;
	onSaved: () => void;
};

export function RoutingDialog({ destination, routes = [], addRule = false, onClose, onSaved }: RoutingDialogProps) {
	const draft = (rule: RoutingRule): DraftRule => ({ ...rule, key: crypto.randomUUID() });

	const [rules, setRules] = useState<DraftRule[]>(() => [...destination.routingRules, ...(addRule ? [emptyRule] : [])].map(draft));
	const [fallback, setFallback] = useState<RoutingAction | null>(destination.defaultAction);
	const [busy, setBusy] = useState(false);

	const limit = 20;

	function update(index: number, next: Partial<RoutingRule>) {
		setRules((current) => current.map((rule, position) => (position === index ? { ...rule, ...next } : rule)));
	}

	function move(index: number, by: number) {
		setRules((current) => {
			const next = [...current];
			const [moved] = next.splice(index, 1);
			next.splice(index + by, 0, moved!);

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
			await api("/target-groups/" + destination.id, { method: "PATCH", json: { routingRules, defaultAction: fallback } });
			onSaved();
		} catch (cause) {
			notify.failed("Couldn't save the routing rules", { description: failureMessage(cause, "Try again.") });
		} finally {
			setBusy(false);
		}
	}

	return (
		<FormModal title={"Routing for " + destination.name} onClose={onClose} busy={busy} wide>
			<Modal.Body>
				<Form id='routing-form' autoComplete='off' validationBehavior='aria' onSubmit={submit} className='flex flex-col gap-4'>
					{rules.length === 0 && <p className='text-muted text-sm'>No rules yet. Every event follows the setting below.</p>}
					<ol className='flex flex-col gap-4'>
						{rules.map((rule, index) => (
							<li key={rule.key}>
								<fieldset className='border-separator flex min-w-0 flex-col gap-3 rounded-xl border p-3'>
									<legend className='px-1 text-sm font-medium'>Rule {index + 1}</legend>
									<TextField value={rule.name ?? ""} onChange={(name) => update(index, { name })} maxLength={100}>
										<Label>Name (optional)</Label>
										<PlainInput variant='secondary' placeholder='Preview 42' />
									</TextField>
									<ConditionFields condition={rule.when} routes={routes} onChange={(when) => update(index, { when })} />
									<ActionFields destination={destination} label='Then' action={rule.then} onChange={(then) => update(index, { then: then ?? { type: "first_healthy" } })} />
									<div className='flex justify-end gap-1'>
										<Button isIconOnly size='sm' variant='ghost' aria-label={"Move rule " + (index + 1) + " up"} isDisabled={index === 0} onPress={() => move(index, -1)}>
											<IconArrowUp size={18} aria-hidden='true' />
										</Button>
										<Button isIconOnly size='sm' variant='ghost' aria-label={"Move rule " + (index + 1) + " down"} isDisabled={index === rules.length - 1} onPress={() => move(index, 1)}>
											<IconArrowDown size={18} aria-hidden='true' />
										</Button>
										<Button size='sm' variant='ghost' aria-label={"Remove rule " + (index + 1)} onPress={() => setRules((current) => current.filter((_, position) => position !== index))}>
											<IconX size={16} aria-hidden='true' />
											Remove
										</Button>
									</div>
								</fieldset>
							</li>
						))}
					</ol>
					<div>
						<Button variant='secondary' isDisabled={rules.length >= limit} onPress={() => setRules((current) => [...current, draft(emptyRule)])}>
							<IconPlus size={18} aria-hidden='true' />
							Add rule
						</Button>
						{rules.length >= limit && <p className='text-muted mt-1 text-sm'>A destination can have up to {limit} rules.</p>}
					</div>
					<fieldset className='border-separator flex min-w-0 flex-col gap-3 rounded-xl border p-3'>
						<legend className='px-1 text-sm font-medium'>When no rule matches</legend>
						<ActionFields destination={destination} label='Then' action={fallback} onChange={setFallback} withStrategy />
					</fieldset>
				</Form>
			</Modal.Body>
			<DialogFooter form='routing-form' busy={busy} submitLabel='Save routing' onCancel={onClose} />
		</FormModal>
	);
}
