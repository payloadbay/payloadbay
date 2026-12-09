"use client";

import { useState, type FormEvent } from "react";
import { Checkbox, Form, Label, Modal } from "@heroui/react";
import { DurationField, durationError } from "@components/duration-field";
import { DialogFooter } from "@components/ui/dialog-form";
import { api, ApiFailure } from "@lib/api-client";
import { durationUnits, formatDuration } from "@lib/duration";
import { notify } from "@lib/feedback";
import type { Route } from "./route-types";

const maxTtl = 2592000;

/** How the route's time to live reads in one line. */
export function ttlSummary(seconds: number | null | undefined) {
	return seconds ? "Events expire after " + formatDuration(seconds) : "Events never expire";
}

type RouteDeliveryOptionsDialogProps = {
	route: Route;
	onClose: () => void;
	onSaved: (saved: { deliveryTtlSeconds: number | null; version: number }) => void;
};

/** Edit the route's time to live: events older than it (from when they were received) are never delivered. */
export function RouteDeliveryOptionsDialog({ route, onClose, onSaved }: RouteDeliveryOptionsDialogProps) {
	const [limited, setLimited] = useState(Boolean(route.deliveryTtlSeconds));
	const [ttl, setTtl] = useState(route.deliveryTtlSeconds ?? 3600);
	const [submitted, setSubmitted] = useState(false);
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setSubmitted(true);
		if (limited && durationError(ttl, 1, maxTtl)) return;

		setBusy(true);
		try {
			const saved = await api<{ deliveryTtlSeconds: number | null; version: number }>("/endpoints/" + route.id, { method: "PATCH", version: route.version, json: { deliveryTtlSeconds: limited ? ttl : null } });
			onSaved(saved);
		} catch (cause) {
			const description = cause instanceof ApiFailure && cause.code === "version_conflict" ? "Someone changed this route meanwhile. Close and open it again." : cause instanceof Error ? cause.message : "Try again.";
			notify.failed("Couldn't save delivery options", { description });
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
				<Modal.Container placement='auto' size='lg'>
					<Modal.Dialog aria-label='Delivery options' className='max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>Delivery options</Modal.Heading>
						</Modal.Header>
						<Modal.Body>
							<Form id='route-delivery-form' validationBehavior='aria' onSubmit={submit} className='flex flex-col gap-4'>
								<Checkbox variant='secondary' isSelected={limited} onChange={setLimited}>
									<Checkbox.Content className='min-w-0'>
										<Checkbox.Control>
											<Checkbox.Indicator />
										</Checkbox.Control>
										<Label>Expire undelivered events</Label>
									</Checkbox.Content>
								</Checkbox>
								{limited && <DurationField label='Time to live' value={ttl} onChange={setTtl} units={[durationUnits.seconds, durationUnits.minutes, durationUnits.hours, durationUnits.days]} min={1} max={maxTtl} showError={submitted} description='Counted from when the event was received. An older event is not sent, also not on a retry or when a Crane reconnects.' />}
							</Form>
						</Modal.Body>
						<DialogFooter form='route-delivery-form' busy={busy} submitLabel='Save' onCancel={onClose} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
