"use client";

import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { Button, Checkbox, Form, Label, Modal, TextField } from "@heroui/react";
import { IconAlertTriangle, IconEye, IconEyeOff } from "@tabler/icons-react";
import { DialogFooter } from "@components/ui/dialog-form";
import { OptionCards } from "@components/ui/option-cards";
import { ErrorState, ListSkeleton } from "@components/ui/page-state";
import { PlainInput, PlainTextArea } from "@components/ui/plain-input";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { pluralize } from "@lib/format";

/** A route that reads some version of the secret, as `GET /secrets/{id}/routes` reports it. */
type SecretRoute = {
	endpoint_id: string;
	endpoint_name: string;
	project_id: string;
	project_name: string;
	version: number;
	current: boolean;
	draft: boolean;
	can_switch: boolean;
};

type RouteResult = { endpoint_id: string; status: "switched" | "draft" | "unchanged" | "failed"; message?: string };

type Stored = { id: string; version: number };

export type RotatedSecret = {
	id: string;
	name: string;
	/** The newest stored version, which a rotation replaces and a switch moves routes to. */
	version: number;
	note?: string | null;
};

type RotateSecretDialogProps = {
	secret: RotatedSecret;
	/** Only move routes to the newest version, without storing another value. */
	switchOnly?: boolean;
	/** The route this dialog was opened on; it is listed first. */
	currentEndpointId?: string;
	onClose: () => void;
	/** Something changed on the server, also when the dialog stays open for the routes that failed. */
	onChanged: () => Promise<void> | void;
};

const overlapOptions = [
	{ id: "86400", title: "24 hours", description: "Time to switch the provider" },
	{ id: "3600", title: "1 hour", description: "You switch it right away" },
	{ id: "0", title: "Not at all", description: "The old value leaked" },
];

/**
 * Stores a new value and moves the chosen routes to it at once. What each route runs stays the same apart from the
 * secret, so unpublished edits don't go live with it.
 */
export function RotateSecretDialog({ secret, switchOnly = false, currentEndpointId, onClose, onChanged }: RotateSecretDialogProps) {
	const [value, setValue] = useState("");
	const [showValue, setShowValue] = useState(false);
	const [valueError, setValueError] = useState("");
	const [note, setNote] = useState(secret.note ?? "");
	const [routes, setRoutes] = useState<SecretRoute[] | null>(null);
	const [hidden, setHidden] = useState(0);
	const [loadError, setLoadError] = useState("");
	const [excluded, setExcluded] = useState<string[]>([]);
	const [overlap, setOverlap] = useState("86400");
	const [busy, setBusy] = useState(false);
	const [outcome, setOutcome] = useState<{ stored: Stored; failed: RouteResult[]; done: number } | null>(null);

	const fetchRoutes = useCallback(async () => {
		const found = await api<{ routes: SecretRoute[]; hidden: number }>(`/secrets/${secret.id}/routes`);

		return {
			hidden: found.hidden,
			routes: found.routes.filter((route) => !switchOnly || route.version < secret.version).sort((left, right) => Number(right.endpoint_id === currentEndpointId) - Number(left.endpoint_id === currentEndpointId)),
		};
	}, [secret.id, secret.version, switchOnly, currentEndpointId]);

	const received = useCallback((found: { routes: SecretRoute[]; hidden: number }) => {
		setRoutes(found.routes);
		setHidden(found.hidden);
		setLoadError("");
	}, []);

	const failedToLoad = useCallback((cause: unknown) => setLoadError(cause instanceof Error ? cause.message : "Try again in a moment."), []);

	useEffect(() => {
		let active = true;

		fetchRoutes().then(
			(found) => {
				if (active) received(found);
			},
			(cause) => {
				if (active) failedToLoad(cause);
			},
		);

		return () => {
			active = false;
		};
	}, [fetchRoutes, received, failedToLoad]);

	const nextVersion = outcome?.stored.version ?? (switchOnly ? secret.version : secret.version + 1);
	const chosen = (routes ?? []).filter((route) => route.can_switch && !excluded.includes(route.endpoint_id));
	const goesLive = chosen.some((route) => route.current);

	const nameOf = (id: string) => routes?.find((route) => route.endpoint_id === id)?.endpoint_name ?? "Route";

	function close() {
		if (!busy) onClose();
	}

	/** Closes when every chosen route moved; otherwise keeps the failed ones on screen to try again. */
	async function finish(stored: Stored, results: RouteResult[], before: number) {
		const failed = results.filter((result) => result.status === "failed");
		const switched = results.filter((result) => result.status === "switched").length;
		const drafts = results.filter((result) => result.status === "draft").length;
		if (failed.length) {
			setOutcome({ stored, failed, done: before + switched + drafts });
			await onChanged();

			return;
		}

		const total = before + switched;
		const left = (routes ?? []).length - before - results.length;
		notify.done(total ? `${secret.name} v${stored.version} is live` : `${secret.name} v${stored.version} created`, {
			description: [total ? `On ${pluralize(total, "route")}.` : "", total && overlap !== "0" ? `The old value is still accepted for ${overlap === "3600" ? "1 hour" : "24 hours"}.` : "", drafts ? `${pluralize(drafts, "draft")} updated; live after you publish.` : "", left > 0 ? `${pluralize(left, "route")} stayed on the old version.` : ""].filter(Boolean).join(" ") || undefined,
		});
		onClose();
		await onChanged();
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy || !routes) return;
		if (!switchOnly && !value) {
			setValueError("Enter the new value.");

			return;
		}

		setBusy(true);
		const target = { endpointIds: chosen.map((route) => route.endpoint_id), overlapSeconds: Number(overlap) };
		try {
			const result = switchOnly
				? { secret, ...(await api<{ routes: RouteResult[] }>(`/secrets/${secret.id}/switch`, { method: "POST", json: target })) }
				: await api<{ secret: Stored; routes: RouteResult[] }>(`/secrets/${secret.id}/rotate`, {
						method: "POST",
						json: {
							...target,
							value,
							note: note.trim() || undefined,
							expectedVersion: secret.version,
						},
					});
			setValue("");
			setShowValue(false);
			await finish(result.secret, result.routes, 0);
		} catch (cause) {
			notify.failed(switchOnly ? "Couldn't switch the routes" : `Couldn't rotate ${secret.name}`, { description: cause instanceof Error ? cause.message : undefined });
			// Someone else may have rotated it; the list then shows their version.
			await onChanged();
		} finally {
			setBusy(false);
		}
	}

	async function retry() {
		if (!outcome) return;
		setBusy(true);
		try {
			const result = await api<{ routes: RouteResult[] }>(`/secrets/${outcome.stored.id}/switch`, { method: "POST", json: { endpointIds: outcome.failed.map((route) => route.endpoint_id), overlapSeconds: Number(overlap) } });
			await finish(outcome.stored, result.routes, outcome.done);
		} catch (cause) {
			notify.failed("Couldn't switch the routes", { description: cause instanceof Error ? cause.message : undefined });
		} finally {
			setBusy(false);
		}
	}

	const routeList = loadError ? (
		<ErrorState
			title="Couldn't load the routes that use it"
			description={loadError}
			onRetry={() => {
				setLoadError("");
				fetchRoutes().then(received, failedToLoad);
			}}
		/>
	) : !routes ? (
		<ListSkeleton label='Loading routes…' rows={2} />
	) : routes.length === 0 ? (
		<p className='text-muted text-sm'>{hidden ? "" : "No route uses this secret yet."}</p>
	) : (
		<fieldset className='flex min-w-0 flex-col gap-2'>
			<legend className='mb-1 text-sm font-medium'>Switch these routes to v{nextVersion} now</legend>
			<ul aria-label='Routes that use this secret' className='border-border divide-separator max-h-56 min-w-0 divide-y overflow-y-auto rounded-2xl border'>
				{routes.map((route) => (
					<li key={route.endpoint_id} className='min-w-0 px-3 py-2'>
						<Checkbox variant='secondary' isSelected={route.can_switch && !excluded.includes(route.endpoint_id)} isDisabled={busy || !route.can_switch} onChange={(selected) => setExcluded((previous) => (selected ? previous.filter((id) => id !== route.endpoint_id) : [...previous, route.endpoint_id]))} className='flex min-w-0 items-start'>
							<Checkbox.Content className='min-w-0 items-start'>
								<Checkbox.Control className='mt-0.5 shrink-0'>
									<Checkbox.Indicator />
								</Checkbox.Control>
								<span className='flex min-w-0 flex-col'>
									<span className='text-sm font-medium break-words'>{route.endpoint_name}</span>
									<span className='text-muted text-xs break-words'>
										{route.project_name} · {route.current ? `runs v${route.version}` : `only its draft uses v${route.version}`}
										{!route.can_switch && `. You can't ${route.current ? "publish" : "edit"} this route, so it stays on v${route.version}.`}
									</span>
								</span>
							</Checkbox.Content>
						</Checkbox>
					</li>
				))}
			</ul>
			<p className='text-muted text-xs'>Live right away, without publishing. Unpublished script changes stay in the draft.</p>
		</fieldset>
	);

	return (
		<Modal isOpen onOpenChange={(open) => !open && close()}>
			<Modal.Backdrop isKeyboardDismissDisabled={busy}>
				<Modal.Container placement='auto' size='md'>
					<Modal.Dialog className='max-h-[calc(100dvh-2rem)] overflow-y-auto'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading className='break-words'>{switchOnly ? `Switch routes to ${secret.name} v${secret.version}` : `Rotate ${secret.name}`}</Modal.Heading>
						</Modal.Header>
						{outcome ? (
							<>
								<Modal.Body className='flex flex-col gap-3'>
									<p role='alert' className='text-sm'>
										{secret.name} v{outcome.stored.version} is stored{outcome.done ? ` and ${pluralize(outcome.done, "route")} switched to it` : ""}. {pluralize(outcome.failed.length, "route")} stayed on the old version:
									</p>
									<ul aria-label='Routes that did not switch' className='flex min-w-0 flex-col gap-2'>
										{outcome.failed.map((route) => (
											<li key={route.endpoint_id} className='flex min-w-0 items-start gap-2 text-sm'>
												<IconAlertTriangle size={18} aria-hidden='true' className='text-warning mt-0.5 shrink-0' />
												<span className='flex min-w-0 flex-col'>
													<span className='font-medium break-words'>{nameOf(route.endpoint_id)}</span>
													<span className='text-muted text-xs break-words'>{route.message}</span>
												</span>
											</li>
										))}
									</ul>
								</Modal.Body>
								<DialogFooter submitLabel='Try again' cancelLabel='Close' busy={busy} onSubmit={() => void retry()} onCancel={close} />
							</>
						) : (
							<Form onSubmit={submit} autoComplete='off' validationBehavior='aria'>
								<Modal.Body className='flex flex-col gap-4'>
									{!switchOnly && (
										<>
											<TextField value={value} onChange={(next) => (setValue(next), setValueError(""))} isDisabled={busy} isInvalid={Boolean(valueError)}>
												<span className='flex items-center justify-between gap-2'>
													<Label>New value</Label>
													<Button size='sm' variant='ghost' aria-label={showValue ? "Hide value" : "Show value"} onPress={() => setShowValue((shown) => !shown)}>
														{showValue ? <IconEyeOff size={16} aria-hidden='true' /> : <IconEye size={16} aria-hidden='true' />}
														{showValue ? "Hide" : "Show"}
													</Button>
												</span>
												<PlainTextArea autoFocus mono rows={3} autoComplete='off' style={showValue ? undefined : ({ WebkitTextSecurity: "disc" } as CSSProperties)} />
												<p className={valueError ? "text-danger min-h-4 text-xs" : "text-muted min-h-4 text-xs"}>{valueError || `Stored as v${nextVersion}. You can't see it again after saving.`}</p>
											</TextField>
											<TextField value={note} onChange={setNote} isDisabled={busy} maxLength={200}>
												<Label>Note (optional)</Label>
												<PlainInput placeholder='Stripe dashboard, live mode' />
											</TextField>
										</>
									)}
									{routeList}
									{hidden > 0 && (
										<p className='text-muted text-xs'>
											{pluralize(hidden, "route")} you can&apos;t see {hidden === 1 ? "uses" : "use"} this secret too and {hidden === 1 ? "stays on its" : "stay on their"} version.
										</p>
									)}
									{goesLive && (
										<div className='flex flex-col gap-2'>
											<OptionCards label='Keep accepting the old value' columns={3} options={overlapOptions} value={overlap} onChange={setOverlap} />
											<p className='text-muted text-xs'>{overlap === "0" ? "Requests signed with the old value are rejected as soon as the route switches." : "Until then, requests signed with the old or the new value are accepted. You can end this early."}</p>
										</div>
									)}
								</Modal.Body>
								<DialogFooter submit submitLabel={chosen.length ? (switchOnly ? `Switch ${pluralize(chosen.length, "route")}` : `Rotate and switch ${pluralize(chosen.length, "route")}`) : switchOnly ? "Switch routes" : "Create new version"} busy={busy} isDisabled={!routes || (switchOnly && !chosen.length)} onCancel={close} />
							</Form>
						)}
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
