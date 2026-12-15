"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Checkbox, FieldError, Form, Label, ListBox, Modal, Select, TextField } from "@heroui/react";
import { IconPlus } from "@tabler/icons-react";
import { DurationField, durationError } from "@components/duration-field";
import { DialogFooter } from "@components/ui/dialog-form";
import { PlainInput } from "@components/ui/plain-input";
import type { Destination } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { cn } from "@lib/cn";
import { durationUnits, formatDuration } from "@lib/duration";
import { notify } from "@lib/feedback";
import { destinationSummary, TargetDots } from "@dashboard/projects/[projectId]/project-overview-parts";
import { createHttpDestination, httpEndpointFailure, HttpEndpointFields, validateHttpEndpoint, type HttpEndpointDraft, type HttpEndpointErrors } from "@dashboard/projects/[projectId]/targets/new-destination";
import type { Route } from "./route-types";

const maxTtl = 2592000;

const newDestinationKey = "__new__";

/** How the route's time to live reads in one line. */
export function ttlSummary(seconds: number | null | undefined) {
	return seconds ? "Events expire after " + formatDuration(seconds) : "Events never expire";
}

/** Which of the route's time to live and its destination's "give up after" ends delivery first, in one line. */
export function deliveryLimit(ttlSeconds: number | null | undefined, destination: Pick<Destination, "name" | "maxWaitSeconds"> | null) {
	if (!destination) return null;
	if (!ttlSeconds) return `${destination.name} gives up after ${formatDuration(destination.maxWaitSeconds)}`;
	if (ttlSeconds < destination.maxWaitSeconds) return `Shorter than ${destination.name}'s ${formatDuration(destination.maxWaitSeconds)}, so this one applies`;
	if (ttlSeconds > destination.maxWaitSeconds) return `${destination.name} gives up after ${formatDuration(destination.maxWaitSeconds)}, before this ends`;

	return null;
}

type SavedDeliveryOptions = {
	deliveryTtlSeconds: number | null;
	groupId: string | null;
	groupName: string | null;
	version: number;
};

type RouteDeliveryOptionsDialogProps = {
	route: Route;
	/** Which control the dialog opens on. */
	focus?: "destination" | "ttl";
	onClose: () => void;
	onSaved: (saved: SavedDeliveryOptions) => void;
};

/**
 * Edit where the route delivers and its time to live: events older than it (from when they were received or replayed) are never
 * delivered. A destination can be created right here, so a project without one is not a dead end.
 */
export function RouteDeliveryOptionsDialog({ route, focus = "destination", onClose, onSaved }: RouteDeliveryOptionsDialogProps) {
	const [limited, setLimited] = useState(Boolean(route.deliveryTtlSeconds));
	const [ttl, setTtl] = useState(route.deliveryTtlSeconds ?? 3600);
	const [groups, setGroups] = useState<Destination[] | null>(null);
	const [groupId, setGroupId] = useState(route.forwardGroupId ?? "");
	const [endpoint, setEndpoint] = useState<HttpEndpointDraft>({ deliveryUrl: "", name: "" });
	const [endpointErrors, setEndpointErrors] = useState<HttpEndpointErrors>({});

	useEffect(() => {
		let active = true;
		api<Destination[]>("/projects/" + route.projectId + "/target-groups").then(
			(loaded) => {
				if (!active) return;
				setGroups(loaded);
				if (!loaded.length) setGroupId((current) => current || newDestinationKey);
			},
			() => {
				if (active) setGroups([]);
			},
		);

		return () => {
			active = false;
		};
	}, [route.projectId]);

	const [submitted, setSubmitted] = useState(false);
	const [busy, setBusy] = useState(false);

	const creating = groupId === newDestinationKey;
	const chosen = groups?.find((group) => group.id === groupId) ?? null;

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setSubmitted(true);
		if (limited && durationError(ttl, 1, maxTtl)) return;
		if (!groupId) return;
		const nextEndpoint = creating ? validateHttpEndpoint(endpoint) : {};
		setEndpointErrors(nextEndpoint);
		if (Object.keys(nextEndpoint).length) return;

		setBusy(true);
		try {
			let target = chosen;
			if (creating) {
				try {
					target = await createHttpDestination(route.projectId, endpoint);
					setGroups((current) => [...(current ?? []), target!]);
					setGroupId(target.id);
				} catch (cause) {
					const fields = httpEndpointFailure(cause);
					if (fields) {
						setEndpointErrors(fields);

						return;
					}

					throw cause;
				}
			}

			const changedGroup = target && target.id !== route.forwardGroupId;
			const saved = await api<{ deliveryTtlSeconds: number | null; groupId: string | null; version: number }>("/endpoints/" + route.id, { method: "PATCH", version: route.version, json: { deliveryTtlSeconds: limited ? ttl : null, ...(changedGroup ? { groupId: target!.id } : {}) } });
			onSaved({ ...saved, groupName: target?.id === saved.groupId ? target.name : (route.forwardGroupName ?? null) });
		} catch (cause) {
			const description = cause instanceof ApiFailure && cause.code === "version_conflict" ? "Someone changed this route meanwhile. Close and open it again." : cause instanceof Error ? cause.message : "Try again.";
			notify.failed("Couldn't save the delivery settings", { description });
		} finally {
			setBusy(false);
		}
	}

	const limit = limited ? deliveryLimit(ttl, chosen) : null;

	return (
		<Modal
			isOpen
			onOpenChange={(next) => {
				if (!next && !busy) onClose();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size='lg'>
					<Modal.Dialog aria-label='Delivery settings' className='max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>Delivery settings</Modal.Heading>
							<p className='text-muted truncate text-sm'>For {route.name}</p>
						</Modal.Header>
						<Modal.Body>
							<Form id='route-delivery-form' autoComplete='off' validationBehavior='aria' onSubmit={submit} className='flex flex-col gap-4'>
								<Select autoFocus={focus === "destination"} fullWidth variant='secondary' value={groupId || null} isInvalid={submitted && !groupId} isDisabled={groups === null} onChange={(key) => setGroupId(String(key ?? ""))} placeholder='Choose a destination'>
									<Label>Delivers to</Label>
									<Select.Trigger>
										<Select.Value />
										<Select.Indicator />
									</Select.Trigger>
									<Select.Popover>
										<ListBox>
											{(groups ?? []).map((group) => {
												const summary = destinationSummary(group);

												return (
													<ListBox.Item key={group.id} id={group.id} textValue={group.name}>
														<span className='flex min-w-0 flex-col'>
															<span className='flex min-w-0 items-center gap-2'>
																<span className='truncate'>{group.name}</span>
																<TargetDots destination={group} />
															</span>
															<span className={cn("text-xs", summary.tone === "warning" ? "text-warning" : "text-muted")}>{summary.text}</span>
														</span>
														<ListBox.ItemIndicator />
													</ListBox.Item>
												);
											})}
											<ListBox.Item key={newDestinationKey} id={newDestinationKey} textValue='New HTTP endpoint'>
												<span className='flex min-w-0 items-center gap-2'>
													<IconPlus size={16} aria-hidden='true' className='shrink-0' />
													<span className='truncate'>New HTTP endpoint</span>
												</span>
												<ListBox.ItemIndicator />
											</ListBox.Item>
										</ListBox>
									</Select.Popover>
									<FieldError>Choose the destination this route delivers to.</FieldError>
								</Select>
								{creating && (
									<div className='border-border flex flex-col gap-4 rounded-xl border p-3'>
										<HttpEndpointFields
											draft={endpoint}
											errors={endpointErrors}
											onChange={(next) => {
												setEndpoint(next);
												setEndpointErrors({});
											}}
										/>
									</div>
								)}
								<Checkbox autoFocus={focus === "ttl"} variant='secondary' isSelected={limited} onChange={setLimited}>
									<Checkbox.Content className='min-w-0'>
										<Checkbox.Control>
											<Checkbox.Indicator />
										</Checkbox.Control>
										<Label>Expire undelivered events</Label>
									</Checkbox.Content>
								</Checkbox>
								{limited && <DurationField label='Time to live' value={ttl} onChange={setTtl} units={[durationUnits.seconds, durationUnits.minutes, durationUnits.hours, durationUnits.days]} min={1} max={maxTtl} showError={submitted} description={limit ? `Counted from when the event was received or replayed. ${limit}.` : "Counted from when the event was received or replayed. An older event is not sent, also not on a retry or when a Crane reconnects."} />}
							</Form>
						</Modal.Body>
						<DialogFooter form='route-delivery-form' busy={busy} submitLabel='Save' onCancel={onClose} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

type RenameRouteDialogProps = {
	route: Route;
	onClose: () => void;
	onSaved: (saved: { name: string; version: number }) => void;
};

/** Rename a route. Its receiving URL and its key stay the same. */
export function RenameRouteDialog({ route, onClose, onSaved }: RenameRouteDialogProps) {
	const [name, setName] = useState(route.name);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy) return;
		if (!name.trim()) {
			setError("Enter a name.");

			return;
		}

		setBusy(true);
		try {
			const saved = await api<{ name: string; version: number }>("/endpoints/" + route.id, { method: "PATCH", version: route.version, json: { name: name.trim() } });
			onSaved(saved);
		} catch (cause) {
			const description = cause instanceof ApiFailure && cause.code === "version_conflict" ? "Someone changed this route meanwhile. Close and open it again." : cause instanceof Error ? cause.message : "Try again.";
			notify.failed("Couldn't rename the route", { description });
		} finally {
			setBusy(false);
		}
	}

	return (
		<Modal
			isOpen
			onOpenChange={(next) => {
				if (!next && !busy) onClose();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size='sm'>
					<Modal.Dialog aria-label='Rename route' className='w-full max-w-md'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>Rename route</Modal.Heading>
						</Modal.Header>
						<Modal.Body>
							<Form id='rename-route' autoComplete='off' validationBehavior='aria' onSubmit={submit}>
								<TextField
									autoFocus
									value={name}
									isInvalid={Boolean(error)}
									maxLength={100}
									onChange={(next) => {
										setName(next);
										setError("");
									}}
								>
									<Label>Name</Label>
									<PlainInput />
									<FieldError>{error}</FieldError>
								</TextField>
							</Form>
						</Modal.Body>
						<DialogFooter form='rename-route' busy={busy} submitLabel='Rename route' onCancel={onClose} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
