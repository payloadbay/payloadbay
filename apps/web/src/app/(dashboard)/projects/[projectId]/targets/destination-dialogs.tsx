"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Alert, Button, Checkbox, CheckboxGroup, Description, Disclosure, FieldError, Form, Input, Label, ListBox, Modal, Select, Spinner, TextArea, TextField } from "@heroui/react";
import { IconArrowDown, IconArrowUp, IconCircleCheck, IconPlugConnected, IconPlus, IconWorld, IconX } from "@tabler/icons-react";
import { DialogFooter } from "@components/ui/dialog-form";
import { OptionCards } from "@components/ui/option-cards";
import { SecretRevealDialog } from "@components/ui/secret-reveal-dialog";
import { StatusChip } from "@components/ui/status-chip";
import { CodeBlock } from "@components/ui/content";
import { DurationField, durationError } from "@components/duration-field";
import { strategyLabels, type Destination, type Strategy, type Target } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { durationUnits, formatDuration } from "@lib/duration";
import { notify } from "@lib/feedback";
import { parseHeaderLines } from "@lib/header-lines";
import { describeAction, describeCondition, lowerFirst, type RoutingAction, type RoutingCondition, type RoutingRule } from "@lib/routing";

export const runnerGuideUrl = "https://github.com/payloadbay/payloadbay/blob/master/docs/runner/forwarding-target.md";

const runnerKeyPattern = /^[a-z0-9_-]{1,64}$/;

export function failureMessage(cause: unknown, fallback: string) {
	return cause instanceof Error ? cause.message : fallback;
}

function isHttpUrl(value: string) {
	try {
		const parsed = new URL(value);

		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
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
				<Modal.Container placement='auto' size={wide ? "cover" : "lg"}>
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
				<Form id='destination-form' validationBehavior='aria' onSubmit={submit} className='flex flex-col gap-4'>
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
						<Input variant='secondary' placeholder='Production app' />
						<FieldError>{nameError}</FieldError>
					</TextField>
					<OptionCards
						label='Strategy'
						value={strategy}
						onChange={(next) => setStrategy(next as Strategy)}
						options={(Object.keys(strategyLabels) as Strategy[]).map((key) => ({
							id: key,
							title: strategyLabels[key].title,
							description: strategyLabels[key].description,
						}))}
					/>
					<DurationField label='Wait limit' value={maxWait} onChange={setMaxWait} units={[durationUnits.minutes, durationUnits.hours, durationUnits.days]} min={60} max={2592000} showError={submitted} description='How long an event waits for a healthy target before it fails.' />
				</Form>
			</Modal.Body>
			<DialogFooter form='destination-form' busy={busy} submitLabel={destination ? "Save destination" : "Create destination"} onCancel={onClose} />
		</FormModal>
	);
}

// Target create and edit

type TargetDialogProps = {
	destination: Destination;
	target?: Target;
	/** The kind to start with for a new target, such as the one chosen on the project overview. */
	initialKind?: Target["kind"];
	onClose: () => void;
	onSaved: (saved: Target, token?: string) => void;
};

/** Priority choices as ranks: "1 · first", "3 · after Preview PR 615". */
function priorityOptions(others: Target[]) {
	return Array.from({ length: others.length + 1 }, (_, index) => ({
		id: String(index + 1),
		label: index === 0 ? "1 · first" : `${index + 1} · after ${others[index - 1]!.name}`,
	}));
}

export function TargetDialog({ destination, target, initialKind, onClose, onSaved }: TargetDialogProps) {
	const others = destination.targets.filter((item) => item.id !== target?.id);
	const currentRank = target ? destination.targets.findIndex((item) => item.id === target.id) + 1 : others.length + 1;

	const [kind, setKind] = useState<"http" | "runner">(target?.kind ?? initialKind ?? "http");
	const [name, setName] = useState(target?.name ?? "");
	const [rank, setRank] = useState(currentRank);
	const [deliveryUrl, setDeliveryUrl] = useState(target?.deliveryUrl ?? "");
	const [healthUrl, setHealthUrl] = useState(target?.healthUrl && target.healthUrl !== target.deliveryUrl ? target.healthUrl : "");
	const [deliveryHeaders, setDeliveryHeaders] = useState("");
	const [healthHeaders, setHealthHeaders] = useState("");
	const [clearDeliveryHeaders, setClearDeliveryHeaders] = useState(false);
	const [clearHealthHeaders, setClearHealthHeaders] = useState(false);
	const [checkEvery, setCheckEvery] = useState(target?.healthIntervalSeconds ?? 15);
	const [healthTimeout, setHealthTimeout] = useState((target?.healthTimeoutMs ?? 5000) / 1000);
	const [deliveryTimeout, setDeliveryTimeout] = useState((target?.deliveryTimeoutMs ?? 15000) / 1000);
	const [runnerKey, setRunnerKey] = useState(target?.runner?.key ?? "");
	const [errors, setErrors] = useState<{
		name?: string;
		runnerKey?: string;
		deliveryUrl?: string;
		healthUrl?: string;
		deliveryHeaders?: string;
		healthHeaders?: string;
	}>({});
	const [submitted, setSubmitted] = useState(false);
	const [busy, setBusy] = useState(false);

	const http = kind === "http";

	function validate() {
		const next: typeof errors = {};
		if (!name.trim()) next.name = "Enter a name.";
		if (!http && runnerKey && !runnerKeyPattern.test(runnerKey)) next.runnerKey = "Use up to 64 lowercase letters, digits, - or _.";

		if (http) {
			if (!isHttpUrl(deliveryUrl)) next.deliveryUrl = "Enter a URL that starts with http:// or https://.";
			if (healthUrl && !isHttpUrl(healthUrl)) next.healthUrl = "Enter a URL that starts with http:// or https://.";
			const delivery = parseHeaderLines(deliveryHeaders).error;
			const health = parseHeaderLines(healthHeaders).error;
			if (delivery) next.deliveryHeaders = delivery;
			if (health) next.healthHeaders = health;
		}

		setErrors(next);
		const durations = http ? [durationError(checkEvery, 2, 3600), durationError(healthTimeout, 1, 30), durationError(deliveryTimeout, 1, 60)] : [];

		return Object.keys(next).length === 0 && durations.every((error) => !error);
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setSubmitted(true);
		if (!validate()) return;

		setBusy(true);
		try {
			const common = { name: name.trim(), enabled: target?.enabled ?? true };
			let json: Record<string, unknown> = common;
			if (!http && (runnerKey || target?.runner?.key)) json = { ...common, runnerKey: runnerKey || null };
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

			const saved = target ? await api<Target>("/targets/" + target.id, { method: "PATCH", json }) : await api<Target>("/target-groups/" + destination.id + "/targets", { method: "POST", json: { kind, ...json, position: Math.max(0, ...destination.targets.map((item) => item.position)) + 1 } });

			if (rank !== currentRank || !target) {
				const ordered = [...others];
				ordered.splice(rank - 1, 0, saved);
				await applyOrder(ordered);
			}

			let token: string | undefined;
			if (!target && kind === "runner") {
				try {
					token = (await api<{ token: string }>("/targets/" + saved.id + "/runner", { method: "POST" })).token;
				} catch {
					// The connection steps open without a token and offer to create one.
				}
			}

			onSaved(saved, token);
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "name_conflict") setErrors({ name: "A target with this name already exists in this destination." });
			else if (cause instanceof ApiFailure && cause.code === "runner_key_conflict") setErrors({ runnerKey: "Another Runner target in this project uses this key." });
			else if (cause instanceof ApiFailure && cause.code === "runner_key_required") setErrors({ runnerKey: "This target shares its Runner with other targets, so it needs a key." });
			else notify.failed("Couldn't save the target", { description: failureMessage(cause, "Try again.") });
		} finally {
			setBusy(false);
		}
	}

	return (
		<FormModal title={target ? "Edit target" : "Add target"} subtitle={"To " + destination.name} onClose={onClose} busy={busy}>
			<Modal.Body>
				<Form id='target-form' validationBehavior='aria' onSubmit={submit} className='flex flex-col gap-4'>
					{!target && (
						<OptionCards
							label='Kind'
							value={kind}
							onChange={(next) => setKind(next as "http" | "runner")}
							options={[
								{
									id: "http",
									title: "HTTP endpoint",
									description: "Payload Bay sends events to a URL it can reach.",
									icon: <IconWorld />,
								},
								{
									id: "runner",
									title: "Runner",
									description: "A CLI on your machine pulls events and passes them to localhost.",
									icon: <IconPlugConnected />,
								},
							]}
						/>
					)}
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
						<Input variant='secondary' placeholder={http ? "Staging" : "Office laptop"} />
						<FieldError>{errors.name}</FieldError>
					</TextField>
					{!http && (
						<TextField
							value={runnerKey}
							isInvalid={Boolean(errors.runnerKey)}
							onChange={(next) => {
								setRunnerKey(next.trim().toLowerCase());
								setErrors((current) => ({ ...current, runnerKey: undefined }));
							}}
							maxLength={64}
						>
							<Label>Runner key (optional)</Label>
							<Input variant='secondary' placeholder='stripe' />
							{errors.runnerKey ? <FieldError>{errors.runnerKey}</FieldError> : <Description>Lets one Runner serve several targets, each to its own local route.</Description>}
						</TextField>
					)}
					{http && (
						<>
							<TextField
								value={deliveryUrl}
								isInvalid={Boolean(errors.deliveryUrl)}
								onChange={(next) => {
									setDeliveryUrl(next);
									setErrors((current) => ({ ...current, deliveryUrl: undefined }));
								}}
							>
								<Label>Delivery URL</Label>
								<Input variant='secondary' inputMode='url' placeholder='https://your-app.example/webhooks' />
								{errors.deliveryUrl ? <FieldError>{errors.deliveryUrl}</FieldError> : <Description>Events are sent here as POST requests.</Description>}
							</TextField>
							<TextField
								value={healthUrl}
								isInvalid={Boolean(errors.healthUrl)}
								onChange={(next) => {
									setHealthUrl(next);
									setErrors((current) => ({ ...current, healthUrl: undefined }));
								}}
							>
								<Label>Health check URL</Label>
								<Input variant='secondary' inputMode='url' placeholder='Same as the delivery URL' />
								{errors.healthUrl ? <FieldError>{errors.healthUrl}</FieldError> : <Description>Checked every {formatDuration(checkEvery)}. A 2xx keeps the target in rotation.</Description>}
							</TextField>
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
						<Disclosure defaultExpanded={Boolean(target?.hasDeliveryHeaders || target?.hasHealthHeaders || errors.deliveryHeaders || errors.healthHeaders)} className='border-border rounded-xl border px-3 py-2'>
							<Disclosure.Heading>
								<Disclosure.Trigger className='flex w-full items-center justify-between text-sm font-medium'>
									Headers and timeouts
									<Disclosure.Indicator />
								</Disclosure.Trigger>
							</Disclosure.Heading>
							<Disclosure.Content>
								<Disclosure.Body className='flex flex-col gap-4 pt-3 pb-1'>
									<HeaderField label='Headers sent with events' saved={Boolean(target?.hasDeliveryHeaders)} value={deliveryHeaders} error={errors.deliveryHeaders} onChange={setDeliveryHeaders} clear={clearDeliveryHeaders} onClear={setClearDeliveryHeaders} />
									<HeaderField label='Headers sent with checks' saved={Boolean(target?.hasHealthHeaders)} value={healthHeaders} error={errors.healthHeaders} onChange={setHealthHeaders} clear={clearHealthHeaders} onClear={setClearHealthHeaders} />
									<DurationField label='Check every' value={checkEvery} onChange={setCheckEvery} units={[durationUnits.seconds, durationUnits.minutes]} min={2} max={3600} showError={submitted} />
									<DurationField label='Wait for a check' value={healthTimeout} onChange={setHealthTimeout} units={[durationUnits.seconds]} min={1} max={30} showError={submitted} />
									<DurationField label='Wait for a delivery' value={deliveryTimeout} onChange={setDeliveryTimeout} units={[durationUnits.seconds]} min={1} max={60} showError={submitted} />
								</Disclosure.Body>
							</Disclosure.Content>
						</Disclosure>
					)}
				</Form>
			</Modal.Body>
			<DialogFooter form='target-form' busy={busy} submitLabel={target ? "Save target" : kind === "runner" ? "Add and get token" : "Add target"} onCancel={onClose} />
		</FormModal>
	);
}

/** Write-only headers: saved values are never shown, a new entry replaces them. */
type HeaderFieldProps = {
	label: string;
	saved: boolean;
	value: string;
	error?: string;
	onChange: (next: string) => void;
	clear: boolean;
	onClear: (next: boolean) => void;
};

function HeaderField({ label, saved, value, error, onChange, clear, onClear }: HeaderFieldProps) {
	return (
		<div className='flex flex-col gap-2'>
			<TextField value={value} onChange={onChange} isInvalid={Boolean(error)}>
				<Label>{label} (optional)</Label>
				<TextArea variant='secondary' rows={2} placeholder={saved ? "Saved. Type new headers to replace them." : "Authorization: Bearer your-key"} autoComplete='off' spellCheck={false} className='font-mono' />
				{error ? <FieldError>{error}</FieldError> : <Description>One per line, as Name: value. Saved values stay hidden.</Description>}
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

// Runner connection

/** The start commands from the Runner guide, with this installation's address filled in. */
/** Start commands. With keys, one Runner serves each key from its own local route. */
function RunnerCommands({ token, keys = [] }: { token?: string; keys?: string[] }) {
	const [origin, setOrigin] = useState("https://payloadbay.example");

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect -- the address is only known in the browser
		setOrigin(window.location.origin);
	}, []);

	const routes = keys.length ? ["export PAYLOADBAY_RUNNER_BASE_URL=http://localhost:3000", ...keys.map((key) => `export PAYLOADBAY_RUNNER_TARGET_${key.toUpperCase()}=/webhooks/${key}`)] : ["export PAYLOADBAY_RUNNER_TARGET=http://localhost:3000/webhooks"];
	const code = ["# point it at your local app", "export PAYLOADBAY_URL=" + origin, ...routes, "export PAYLOADBAY_RUNNER_TOKEN=" + (token ? "<token above>" : "<your Runner token>"), "node src/cli.mjs"].join("\n");

	return (
		<div className='flex min-w-0 flex-col gap-2'>
			<p className='text-sm font-medium'>Start the Runner</p>
			<CodeBlock code={code} language='shellscript' />
			<a className='text-accent w-fit text-sm underline' href={runnerGuideUrl} target='_blank' rel='noreferrer'>
				Runner setup guide
			</a>
		</div>
	);
}

/** Polls the destination until the Runner target connects, then reports it once. */
function RunnerWaiting({ target }: { target: Target }) {
	const [connected, setConnected] = useState(target.runner?.state === "connected");

	useEffect(() => {
		if (connected) return;

		let active = true;
		const timer = window.setInterval(async () => {
			try {
				const destination = await api<Destination>("/target-groups/" + target.groupId);
				const current = destination.targets.find((item) => item.id === target.id);
				if (active && current?.runner?.state === "connected") {
					setConnected(true);
					notify.done("Runner connected", { description: `${target.name} is healthy.` });
				}
			} catch {
				// Keep waiting; the next poll tries again.
			}
		}, 3000);

		return () => {
			active = false;
			window.clearInterval(timer);
		};
	}, [connected, target.groupId, target.id, target.name]);

	return (
		<Alert status={connected ? "success" : "accent"} role='status'>
			<Alert.Indicator>{connected ? <IconCircleCheck size={18} aria-hidden='true' /> : <Spinner size='sm' color='current' />}</Alert.Indicator>
			<Alert.Content>
				<Alert.Description>{connected ? "Runner connected." : "Waiting for the Runner to connect…"}</Alert.Description>
			</Alert.Content>
		</Alert>
	);
}

type RunnerTokenDialogProps = {
	target: Target;
	token: string;
	onClose: () => void;
};

/** A new Runner token, shown once, with the start commands and a live wait for the first connection. */
export function RunnerTokenDialog({ target, token, onClose }: RunnerTokenDialogProps) {
	return (
		<SecretRevealDialog isOpen title={`Connect ${target.name}`} label='Runner token' secret={token} onClose={onClose}>
			<RunnerCommands token={token} keys={target.runner?.key ? [target.runner.key] : []} />
			<RunnerWaiting target={target} />
		</SecretRevealDialog>
	);
}

type RunnerDialogProps = {
	target: Target;
	/** Other targets served by the same Runner token. */
	sharedWith?: Target[];
	onClose: () => void;
	onToken: (token: string) => void;
	onRevoke: () => void;
};

/** Connection steps for an existing Runner target: its state, the commands and a new token. */
export function RunnerDialog({ target, sharedWith = [], onClose, onToken, onRevoke }: RunnerDialogProps) {
	const [busy, setBusy] = useState(false);

	const hasCredential = Boolean(target.runner?.hasCredential);

	async function generate() {
		setBusy(true);
		try {
			onToken((await api<{ token: string }>("/targets/" + target.id + "/runner", { method: "POST" })).token);
		} catch (cause) {
			notify.failed("Couldn't create the token", { description: failureMessage(cause, "Try again."), retry: () => void generate() });
		} finally {
			setBusy(false);
		}
	}

	return (
		<FormModal title={"Runner for " + target.name} onClose={onClose} busy={busy}>
			<Modal.Body className='flex flex-col gap-4'>
				<div className='flex flex-wrap items-center gap-2 text-sm'>
					<span className='text-muted'>Status</span>
					{hasCredential ? <StatusChip domain='runner' status={target.runner?.state} dot /> : <span>No token yet</span>}
				</div>
				{target.runner?.key && (
					<div className='flex flex-wrap items-center gap-2 text-sm'>
						<span className='text-muted'>Runner key</span>
						<code>{target.runner.key}</code>
					</div>
				)}
				<p className='text-muted text-sm'>{sharedWith.length ? `This target shares its Runner with ${sharedWith.map((item) => item.name).join(", ")}. A new token here gives it a Runner of its own; the others keep theirs.` : hasCredential ? "A new token disconnects the Runner that uses the current one." : "Create a token to connect a Runner to this target."}</p>
				<RunnerCommands keys={sharedWith.length && target.runner?.key ? [target.runner.key, ...sharedWith.flatMap((item) => (item.runner?.key ? [item.runner.key] : []))] : []} />
				{hasCredential && (
					<div>
						<Button variant='danger-soft' size='sm' onPress={onRevoke}>
							{sharedWith.length ? "Disconnect this target" : "Revoke token"}
						</Button>
					</div>
				)}
			</Modal.Body>
			<DialogFooter submitLabel={hasCredential ? "Create new token" : "Create token"} onSubmit={() => void generate()} busy={busy} onCancel={onClose} cancelLabel='Close' />
		</FormModal>
	);
}

// One Runner for several targets

type RunnerCredential = { id: string; createdAt: string; targets: { id: string; name: string; runnerKey: string | null }[] };

type SharedRunnerDialogProps = {
	projectId: string;
	/** Every Runner target of the project. */
	targets: Target[];
	onClose: () => void;
	onChanged: () => void;
};

/**
 * Tokens that serve several Runner targets from one Runner: create one, add or remove targets without a new token,
 * or revoke it. Each target needs a Runner key so the Runner can route its events locally.
 */
export function SharedRunnerDialog({ projectId, targets, onClose, onChanged }: SharedRunnerDialogProps) {
	const [credentials, setCredentials] = useState<RunnerCredential[] | null>(null);
	const [chosen, setChosen] = useState<string[]>([]);
	const [adding, setAdding] = useState<{ credentialId: string; ids: string[] } | null>(null);
	const [revoking, setRevoking] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [created, setCreated] = useState<{ token: string; keys: string[] } | null>(null);

	const bound = new Set((credentials ?? []).flatMap((credential) => credential.targets.map((target) => target.id)));
	const free = targets.filter((target) => !bound.has(target.id));

	async function reload() {
		try {
			setCredentials((await api<{ credentials: RunnerCredential[] }>("/projects/" + projectId + "/runner-credentials")).credentials);
		} catch (cause) {
			notify.failed("Couldn't load Runner tokens", { description: failureMessage(cause, "Try again.") });
		}
	}

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect -- loads once when the dialog opens
		void reload();
		// eslint-disable-next-line react-hooks/exhaustive-deps -- reload only depends on the project
	}, [projectId]);

	async function run(action: () => Promise<unknown>, failure: string) {
		setBusy(true);
		try {
			await action();
			await reload();
			onChanged();
		} catch (cause) {
			notify.failed(failure, { description: failureMessage(cause, "Try again.") });
		} finally {
			setBusy(false);
		}
	}

	async function create() {
		const keys = targets.filter((target) => chosen.includes(target.id)).flatMap((target) => (target.runner?.key ? [target.runner.key] : []));
		await run(async () => {
			const result = await api<{ token: string }>("/projects/" + projectId + "/runner-credentials", { method: "POST", json: { targetIds: chosen } });
			setChosen([]);
			setCreated({ token: result.token, keys });
		}, "Couldn't create the token");
	}

	if (created)
		return (
			<SecretRevealDialog
				isOpen
				title='Connect your Runner'
				label='Runner token'
				secret={created.token}
				onClose={() => {
					setCreated(null);
					onClose();
				}}
			>
				<RunnerCommands token={created.token} keys={created.keys} />
			</SecretRevealDialog>
		);

	const choices = (selected: string[], onChange: (ids: string[]) => void, label: string) => (
		<CheckboxGroup value={selected} onChange={onChange} isDisabled={busy}>
			<Label>{label}</Label>
			{free.map((target) => (
				<Checkbox key={target.id} value={target.id} isDisabled={!target.runner?.key}>
					<Checkbox.Control>
						<Checkbox.Indicator />
					</Checkbox.Control>
					<Checkbox.Content>
						<Label>{target.name}</Label>
						<Description>{target.runner?.key ? "Runner key " + target.runner.key : "Give this target a Runner key first."}</Description>
					</Checkbox.Content>
				</Checkbox>
			))}
		</CheckboxGroup>
	);

	return (
		<FormModal title='Share one Runner' subtitle='One Runner and one token for several targets' onClose={onClose} busy={busy}>
			<Modal.Body className='flex flex-col gap-5'>
				{credentials === null ? (
					<Spinner size='sm' aria-label='Loading Runner tokens' />
				) : (
					credentials.map((credential) => (
						<section key={credential.id} aria-label='Runner token' className='flex flex-col gap-2 rounded-xl border p-3'>
							<p className='text-sm font-medium'>Token created {new Date(credential.createdAt).toLocaleDateString()}</p>
							<ul className='flex flex-wrap gap-2'>
								{credential.targets.map((target) => (
									<li key={target.id} className='bg-surface-secondary flex items-center gap-1 rounded-lg px-2 py-1 text-sm'>
										{target.name}
										{target.runnerKey && <span className='text-muted'>· {target.runnerKey}</span>}
										{credential.targets.length > 1 && (
											<Button isIconOnly size='sm' variant='ghost' aria-label={"Remove " + target.name + " from this token"} isDisabled={busy} onPress={() => void run(() => api("/runner-credentials/" + credential.id + "/targets/" + target.id, { method: "DELETE" }), "Couldn't remove the target")}>
												<IconX size={14} aria-hidden='true' />
											</Button>
										)}
									</li>
								))}
							</ul>
							{adding?.credentialId === credential.id ? (
								<>
									{choices(adding.ids, (ids) => setAdding({ credentialId: credential.id, ids }), "Targets to add")}
									<div className='flex gap-2'>
										<Button
											size='sm'
											variant='primary'
											isDisabled={busy || adding.ids.length === 0}
											onPress={() =>
												void run(async () => {
													await api("/runner-credentials/" + credential.id + "/targets", { method: "POST", json: { targetIds: adding.ids } });
													setAdding(null);
												}, "Couldn't add the targets")
											}
										>
											Add to token
										</Button>
										<Button size='sm' variant='secondary' onPress={() => setAdding(null)}>
											Cancel
										</Button>
									</div>
								</>
							) : revoking === credential.id ? (
								<Alert status='danger'>
									<Alert.Indicator />
									<Alert.Content>
										<Alert.Title>Revoke this token?</Alert.Title>
										<Alert.Description>The Runner using it disconnects, and its targets stop receiving events until they get a new token.</Alert.Description>
										<div className='mt-2 flex gap-2'>
											<Button
												size='sm'
												variant='danger'
												isDisabled={busy}
												onPress={() =>
													void run(async () => {
														await api("/runner-credentials/" + credential.id, { method: "DELETE" });
														setRevoking(null);
													}, "Couldn't revoke the token")
												}
											>
												Revoke token
											</Button>
											<Button size='sm' variant='secondary' onPress={() => setRevoking(null)}>
												Keep it
											</Button>
										</div>
									</Alert.Content>
								</Alert>
							) : (
								<div className='flex flex-wrap gap-2'>
									<Button size='sm' variant='secondary' isDisabled={busy || free.length === 0} onPress={() => setAdding({ credentialId: credential.id, ids: [] })}>
										<IconPlus size={16} aria-hidden='true' />
										Add targets
									</Button>
									<Button size='sm' variant='danger-soft' isDisabled={busy} onPress={() => setRevoking(credential.id)}>
										Revoke token
									</Button>
								</div>
							)}
						</section>
					))
				)}
				{credentials !== null && (free.length ? choices(chosen, setChosen, "New token for") : <p className='text-muted text-sm'>Every Runner target already has a token. Remove a target from its token to share it here.</p>)}
			</Modal.Body>
			<DialogFooter submitLabel='Create token' onSubmit={() => void create()} busy={busy} isDisabled={chosen.length === 0} onCancel={onClose} cancelLabel='Close' />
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
};

/** The card footer: one line while there are no rules, the rules in plain language once there are. */
export function RoutingOverview({ destination, canEdit, onEdit }: RoutingOverviewProps) {
	const nameOf = nameOfTarget(destination);
	const empty = destination.routingRules.length === 0 && !destination.defaultAction;
	const editable = canEdit && destination.targets.length > 0;

	return (
		<section aria-label={"Routing rules for " + destination.name} className='flex min-w-0 flex-col gap-2'>
			<div className='flex min-w-0 flex-wrap items-center justify-between gap-2'>
				<p className='min-w-0 text-sm'>
					<span className='font-medium'>Routing rules</span>
					{empty && <span className='text-muted'> · None. Every event follows the {destination.mode === "single" ? "failover order" : "strategy"} above.</span>}
				</p>
				{editable && (
					<Button size='sm' variant='secondary' onPress={() => onEdit(empty)}>
						{empty && <IconPlus size={16} aria-hidden='true' />}
						{empty ? "Add rule" : "Edit rules"}
					</Button>
				)}
			</div>
			{!empty && (
				<>
					<ol className='flex list-decimal flex-col gap-1 pl-5 text-sm'>
						{destination.routingRules.map((rule, index) => (
							<li key={index} className='wrap-anywhere'>
								{rule.name && <span className='font-medium'>{rule.name}: </span>}
								If {lowerFirst(describeCondition(rule.when))}, {lowerFirst(describeAction(rule.then, nameOf))}.
							</li>
						))}
					</ol>
					<p className='text-sm'>Otherwise: {lowerFirst(destination.defaultAction ? describeAction(destination.defaultAction, nameOf) : strategyLabels[destination.mode].sentence)}.</p>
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
				<TextField value={condition.field ?? ""} onChange={(field) => onChange({ ...condition, field })} maxLength={200}>
					<Label>{source === "header" ? "Header name" : "Field path"}</Label>
					<Input variant='secondary' placeholder={source === "header" ? "x-preview" : "pull_request.number"} />
				</TextField>
			)}
			<Choice label='Condition' value={condition.operator} options={operators} onChange={(operator) => onChange({ ...condition, operator: operator as RoutingCondition["operator"] })} />
			{condition.operator !== "exists" && (
				<TextField value={condition.value ?? ""} onChange={(value) => onChange({ ...condition, value })} maxLength={1000}>
					<Label>Value</Label>
					<Input variant='secondary' />
				</TextField>
			)}
		</div>
	);
}

function actionOptions(destination: Destination, withStrategy: boolean): Option[] {
	return [...(withStrategy ? [{ id: "group", label: "Follow the strategy (" + strategyLabels[destination.mode].chip + ")" }] : []), { id: "first_healthy", label: "Send to the first healthy target" }, { id: "target", label: "Send to one specific target" }, { id: "all", label: "Send to every target" }, { id: "random_healthy", label: "Send to one healthy target at random" }, { id: "primary_copy", label: "Send to a main target and copy to others", disabled: destination.targets.length < 2 }];
}

type ActionFieldsProps = {
	destination: Destination;
	action: RoutingAction | null;
	onChange: (next: RoutingAction | null) => void;
	withStrategy?: boolean;
	label: string;
};

function ActionFields({ destination, action, onChange, withStrategy = false, label }: ActionFieldsProps) {
	const targets = destination.targets.map((target) => ({ id: target.id, label: target.name + (target.kind === "runner" ? " (Runner)" : "") }));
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
						{ id: "runner", label: "Runner targets, when connected" },
						{ id: "http", label: "HTTP targets" },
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
	/** Open with a new, empty rule at the end. */
	addRule?: boolean;
	onClose: () => void;
	onSaved: () => void;
};

export function RoutingDialog({ destination, addRule = false, onClose, onSaved }: RoutingDialogProps) {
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
		<FormModal title={"Routing for " + destination.name} subtitle='The first rule that matches decides where an event goes.' onClose={onClose} busy={busy} wide>
			<Modal.Body>
				<Form id='routing-form' validationBehavior='aria' onSubmit={submit} className='flex flex-col gap-4'>
					{rules.length === 0 && <p className='text-muted text-sm'>No rules yet. Every event follows the setting below.</p>}
					<ol className='flex flex-col gap-4'>
						{rules.map((rule, index) => (
							<li key={rule.key}>
								<fieldset className='border-separator flex min-w-0 flex-col gap-3 rounded-xl border p-3'>
									<legend className='px-1 text-sm font-medium'>Rule {index + 1}</legend>
									<TextField value={rule.name ?? ""} onChange={(name) => update(index, { name })} maxLength={100}>
										<Label>Name (optional)</Label>
										<Input variant='secondary' placeholder='Preview 42' />
									</TextField>
									<ConditionFields condition={rule.when} onChange={(when) => update(index, { when })} />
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
