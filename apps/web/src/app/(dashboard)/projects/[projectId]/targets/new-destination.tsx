"use client";

import { useState, type FormEvent } from "react";
import { Button, Description, Disclosure, FieldError, Form, Label, Modal, TextField } from "@heroui/react";
import { IconPlugConnected } from "@tabler/icons-react";
import { PlainInput } from "@components/ui/plain-input";
import { DialogFooter } from "@components/ui/dialog-form";
import { OptionCards } from "@components/ui/option-cards";
import { isTestReceiverUrl, nameForUrl, TestReceiverOffer, testReceiverHint, testReceiverName, testReceiverUrl } from "@components/test-receiver";
import { DurationField, durationError } from "@components/duration-field";
import { strategyLabels, type Destination, type Strategy } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { durationUnits } from "@lib/duration";
import { notify } from "@lib/feedback";

/** The default "give up after" of a new destination: one day. */
export const defaultMaxWaitSeconds = 86400;

export function isHttpUrl(value: string) {
	try {
		const parsed = new URL(value);

		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

/** A readable default name for an endpoint: its host, such as "api.example.com". */
export function hostName(value: string) {
	try {
		return new URL(value).host || "My app";
	} catch {
		return "My app";
	}
}

export type HttpEndpointDraft = { deliveryUrl: string; name: string };

export type HttpEndpointErrors = { deliveryUrl?: string; name?: string };

/** Checks the two fields; returns the errors to show, empty when the draft can be created. */
export function validateHttpEndpoint(draft: HttpEndpointDraft): HttpEndpointErrors {
	return isHttpUrl(draft.deliveryUrl.trim()) ? {} : { deliveryUrl: "Enter a URL that starts with http:// or https://." };
}

/** Turns a refusal from the API into field errors where it is about a field. */
export function httpEndpointFailure(cause: unknown): HttpEndpointErrors | null {
	if (!(cause instanceof ApiFailure)) return null;
	if (cause.code === "name_conflict") return { name: "A destination with this name already exists." };
	if (cause.code === "invalid_target") return { deliveryUrl: cause.message.endsWith("not allowed") ? "This address isn't allowed on this instance." : "Enter a URL that starts with http:// or https://." };

	return null;
}

/**
 * Creates a destination with its first HTTP target in one request: the user knows the URL of their app, the destination
 * and the target take its name. The server creates both or neither.
 */
export async function createHttpDestination(projectId: string, draft: HttpEndpointDraft, options: { mode?: Strategy; maxWaitSeconds?: number } = {}): Promise<Destination> {
	const deliveryUrl = draft.deliveryUrl.trim();
	const name = draft.name.trim() || hostName(deliveryUrl);
	const group = await api<Destination>("/projects/" + projectId + "/target-groups", {
		method: "POST",
		json: {
			name,
			mode: options.mode ?? "single",
			maxWaitSeconds: options.maxWaitSeconds ?? defaultMaxWaitSeconds,
			target: { kind: "http", name, deliveryUrl },
		},
	});

	return {
		...group,
		routingRules: group.routingRules ?? [],
		defaultAction: group.defaultAction ?? null,
		targets: group.targets ?? [],
	};
}

type HttpEndpointFieldsProps = {
	draft: HttpEndpointDraft;
	errors: HttpEndpointErrors;
	onChange: (next: HttpEndpointDraft) => void;
	autoFocus?: boolean;
};

/**
 * Delivery URL first (the one thing the user knows), then an optional name that defaults to the URL's host. Someone
 * without an app yet fills in the instance's test receiver instead.
 */
export function HttpEndpointFields({ draft, errors, onChange, autoFocus = false }: HttpEndpointFieldsProps) {
	const setUrl = (deliveryUrl: string) => onChange({ deliveryUrl, name: nameForUrl(draft.name, deliveryUrl) });

	return (
		<>
			<TextField autoFocus={autoFocus} value={draft.deliveryUrl} isInvalid={Boolean(errors.deliveryUrl)} onChange={setUrl} maxLength={2048}>
				<Label>Your app&apos;s webhook URL</Label>
				<PlainInput mono inputMode='url' placeholder='https://your-app.example/webhooks' />
				{errors.deliveryUrl ? <FieldError>{errors.deliveryUrl}</FieldError> : <Description>{isTestReceiverUrl(draft.deliveryUrl) ? testReceiverHint : "Payload Bay sends each event here as a POST request."}</Description>}
			</TextField>
			<TestReceiverOffer onUse={setUrl} />
			<TextField value={draft.name} isInvalid={Boolean(errors.name)} onChange={(name) => onChange({ ...draft, name })} maxLength={100}>
				<Label>Name (optional)</Label>
				<PlainInput placeholder={draft.deliveryUrl && isHttpUrl(draft.deliveryUrl.trim()) ? hostName(draft.deliveryUrl.trim()) : "My app"} />
				{errors.name ? <FieldError>{errors.name}</FieldError> : null}
			</TextField>
		</>
	);
}

type NewDestinationDialogProps = {
	projectId: string;
	onClose: () => void;
	onCreated: (destination: Destination) => void;
	/** Offers the Crane path for an app that isn't reachable from the internet. */
	onCrane?: () => void;
	/** Start with the instance's test receiver filled in. */
	testReceiver?: boolean;
};

/**
 * New destination in one dialog: the app's URL and an optional name create the destination and its first HTTP target.
 * Strategy and the retry window wait under "More options", because they only matter once there are several targets.
 */
export function NewDestinationDialog({ projectId, onClose, onCreated, onCrane, testReceiver = false }: NewDestinationDialogProps) {
	const [draft, setDraft] = useState<HttpEndpointDraft>(() => (testReceiver ? { deliveryUrl: testReceiverUrl(), name: testReceiverName } : { deliveryUrl: "", name: "" }));
	const [errors, setErrors] = useState<HttpEndpointErrors>({});
	const [strategy, setStrategy] = useState<Strategy>("single");
	const [maxWait, setMaxWait] = useState(defaultMaxWaitSeconds);
	const [submitted, setSubmitted] = useState(false);
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy) return;
		setSubmitted(true);

		const next = validateHttpEndpoint(draft);
		setErrors(next);
		if (Object.keys(next).length || durationError(maxWait, 60, 2592000)) return;

		setBusy(true);
		try {
			onCreated(await createHttpDestination(projectId, draft, { mode: strategy, maxWaitSeconds: maxWait }));
		} catch (cause) {
			const fields = httpEndpointFailure(cause);
			if (fields) setErrors(fields);
			else notify.failed("Couldn't create the destination", { description: cause instanceof Error ? cause.message : "Try again." });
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
					<Modal.Dialog aria-label='New destination' className='max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>New destination</Modal.Heading>
							<p className='text-muted text-sm'>Where your routes deliver events</p>
						</Modal.Header>
						<Modal.Body>
							<Form id='new-destination' autoComplete='off' validationBehavior='aria' onSubmit={submit} className='flex flex-col gap-4'>
								<HttpEndpointFields
									autoFocus
									draft={draft}
									errors={errors}
									onChange={(nextDraft) => {
										setDraft(nextDraft);
										setErrors({});
									}}
								/>
								<Disclosure className='border-border rounded-xl border px-3 py-2'>
									<Disclosure.Heading>
										<Disclosure.Trigger className='flex w-full items-center justify-between text-sm font-medium'>
											More options
											<Disclosure.Indicator />
										</Disclosure.Trigger>
									</Disclosure.Heading>
									<Disclosure.Content>
										<Disclosure.Body className='flex flex-col gap-4 pt-3 pb-1'>
											<StrategyCards value={strategy} onChange={setStrategy} />
											<GiveUpField value={maxWait} onChange={setMaxWait} showError={submitted} />
										</Disclosure.Body>
									</Disclosure.Content>
								</Disclosure>
								{onCrane && (
									<p className='text-muted flex flex-wrap items-center gap-x-1 text-sm'>
										App on your laptop or a private network?
										<Button size='sm' variant='ghost' className='px-1' onPress={onCrane}>
											<IconPlugConnected size={16} aria-hidden='true' />
											Connect a Crane
										</Button>
									</p>
								)}
							</Form>
						</Modal.Body>
						<DialogFooter form='new-destination' busy={busy} submitLabel='Create destination' onCancel={onClose} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

/** Failover or send to all, each with the outcome in one line. */
export function StrategyCards({ value, onChange }: { value: Strategy; onChange: (next: Strategy) => void }) {
	return (
		<OptionCards
			label='Strategy'
			value={value}
			onChange={(next) => onChange(next as Strategy)}
			options={(Object.keys(strategyLabels) as Strategy[]).map((key) => ({
				id: key,
				title: strategyLabels[key].title,
				description: strategyLabels[key].sentence,
			}))}
		/>
	);
}

/** How long a destination retries an event before it fails. */
export function GiveUpField({ value, onChange, showError }: { value: number; onChange: (next: number) => void; showError: boolean }) {
	return <DurationField label='Give up after' value={value} onChange={onChange} units={[durationUnits.minutes, durationUnits.hours, durationUnits.days]} min={60} max={2592000} showError={showError} description='Each target is retried with backoff (1 s up to 60 s) until this time has passed.' />;
}
