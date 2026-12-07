"use client";

import { useMemo, useRef, useState } from "react";
import { Alert, Button, Chip, Description, Modal, Switch } from "@heroui/react";
import { IconRefresh } from "@tabler/icons-react";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { formatDateTime, formatNumber, formatRelative, pluralize } from "@lib/format";
import { CopyableValue } from "@components/ui/copyable-value";
import { OptionCards, type OptionCard } from "@components/ui/option-cards";
import { PublicationPicker } from "@components/publication-picker";
import { primaryExecutions, type EventDetailData, type Publication } from "@components/events/event-model";

function SideEffectWarning({ children }: { children: string }) {
	return (
		<Alert status='warning'>
			<Alert.Indicator />
			<Alert.Content>
				<Alert.Title>Side effects can happen again</Alert.Title>
				<Alert.Description>{children}</Alert.Description>
			</Alert.Content>
		</Alert>
	);
}

type TargetsSwitchProps = {
	value: boolean;
	onChange: (value: boolean) => void;
	isDisabled: boolean;
	description: string;
};

function TargetsSwitch({ value, onChange, isDisabled, description }: TargetsSwitchProps) {
	return (
		<Switch isSelected={value} onChange={onChange} isDisabled={isDisabled}>
			<Switch.Content>
				<Switch.Control>
					<Switch.Thumb />
				</Switch.Control>
				Pick targets again with current routing rules
			</Switch.Content>
			<Description>{description}</Description>
		</Switch>
	);
}

type EventReplayDialogProps = {
	detail: EventDetailData;
	publications: Publication[];
	isOpen: boolean;
	onOpenChange: (open: boolean) => void;
	/** Called after the replay is queued, with the new run number. */
	onReplayed: (run: number) => void;
};

/** Replay one event. Leads with the warning and defaults to the safest choice: the version that first ran it, same targets. */
export function EventReplayDialog({ detail, publications, isOpen, onOpenChange, onReplayed }: EventReplayDialogProps) {
	const [version, setVersion] = useState(detail.publicationId);
	const [reevaluate, setReevaluate] = useState(false);
	const [busy, setBusy] = useState(false);

	const options = useMemo(() => {
		const latest = publications[0];
		const active = publications.find((publication) => publication.active);
		const original = publications.find((publication) => publication.id === detail.publicationId);
		const cards: OptionCard[] = [];

		const chips = (publication: Publication | undefined, id: string) => (
			<span className='flex shrink-0 items-center gap-1'>
				{publication?.active && (
					<Chip size='sm' color='success' variant='soft'>
						Active
					</Chip>
				)}
				{id === detail.publicationId && (
					<Chip size='sm' variant='soft'>
						Original
					</Chip>
				)}
				{latest && latest.id === id && (
					<Chip size='sm' variant='soft'>
						Latest
					</Chip>
				)}
			</span>
		);

		cards.push({
			id: detail.publicationId,
			title: original ? `v${original.version_number}` : "Original version",
			description: `Ran this event on ${formatDateTime(detail.receivedAt)}`,
			badge: chips(original, detail.publicationId),
		});

		if (active && active.id !== detail.publicationId)
			cards.push({
				id: active.id,
				title: `v${active.version_number}`,
				description: "Handles new events on this route",
				badge: chips(active, active.id),
			});
		if (latest && latest.id !== detail.publicationId && latest.id !== active?.id)
			cards.push({
				id: latest.id,
				title: `v${latest.version_number}`,
				description: `Saved ${formatRelative(latest.created_at).toLowerCase()} · not published as active`,
				badge: chips(latest, latest.id),
			});

		return cards;
	}, [publications, detail.publicationId, detail.receivedAt]);

	const targets = detail.deliveryTargets?.filter((target) => target.execution_id === primaryExecutions(detail)[0]?.id).map((target) => target.target_name) ?? detail.routing?.targets?.map((target) => target.name) ?? [];
	const run = primaryExecutions(detail).length + 1;

	async function replay() {
		setBusy(true);
		try {
			await api("/events/" + detail.id + "/replay", { method: "POST", idempotencyKey: crypto.randomUUID(), json: { publicationPolicy: "selected", publicationId: version, ...(reevaluate ? { reevaluate: true } : {}) } });
			onOpenChange(false);
			onReplayed(run);
		} catch (cause) {
			notify.failed("Couldn't queue the replay", { description: cause instanceof Error ? cause.message : undefined, retry: () => void replay() });
		} finally {
			setBusy(false);
		}
	}

	return (
		<Modal
			isOpen={isOpen}
			onOpenChange={(open) => {
				if (!busy) onOpenChange(open);
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto'>
					<Modal.Dialog aria-label='Replay event' className='flex max-h-[calc(100dvh-1rem)] w-full max-w-lg flex-col'>
						<Modal.CloseTrigger />
						<Modal.Header className='min-w-0'>
							<Modal.Heading>Replay event</Modal.Heading>
							<span className='text-muted flex min-w-0 items-center gap-1 text-sm'>
								<span className='shrink-0'>{detail.endpointName} ·</span>
								<CopyableValue value={detail.id} label='Event ID' tail={8} copy={false} />
							</span>
						</Modal.Header>
						<Modal.Body className='flex min-h-0 flex-col gap-4 overflow-y-auto'>
							<SideEffectWarning>The handler runs again and the target receives this request a second time. If the receiver isn&apos;t idempotent, it may act twice.</SideEffectWarning>
							<OptionCards label='Script version' options={options} value={version} onChange={setVersion} columns={1} />
							{detail.routing && <TargetsSwitch value={reevaluate} onChange={setReevaluate} isDisabled={busy} description={reevaluate ? "On: the current routing rules pick the targets" : targets.length ? `Off: sends to ${targets.join(", ")}` : "Off: sends to the targets chosen when it arrived"} />}
						</Modal.Body>
						<Modal.Footer className='flex-wrap items-center'>
							<span className='text-muted mr-auto text-xs'>Creates run {formatNumber(run)} of this event</span>
							<Button slot='close' variant='ghost' isDisabled={busy}>
								Cancel
							</Button>
							<Button isDisabled={busy || !version} onPress={() => void replay()}>
								<IconRefresh size={16} aria-hidden='true' />
								{busy ? "Queuing…" : "Replay event"}
							</Button>
						</Modal.Footer>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

type BulkReplayDialogProps = {
	eventIds: string[];
	/** Route names of the selected events, for the summary line. */
	routes: { id: string; name: string }[];
	isOpen: boolean;
	onOpenChange: (open: boolean) => void;
	onReplayed: (count: number) => void;
};

/** Replay a fixed selection of events. */
export function BulkReplayDialog({ eventIds, routes, isOpen, onOpenChange, onReplayed }: BulkReplayDialogProps) {
	const [policy, setPolicy] = useState<"original" | "current" | "selected">("original");
	const [version, setVersion] = useState("");
	const [reevaluate, setReevaluate] = useState(false);
	const [busy, setBusy] = useState(false);
	// One idempotency key per dialog opening and choice, so a retried request can't queue twice.
	const [initialKey] = useState(() => crypto.randomUUID());
	const key = useRef(initialKey);

	const routeIds = [...new Set(routes.map((route) => route.id))];
	const singleRoute = routeIds.length === 1 ? routeIds[0] : "";

	const counts = routeIds.map((id) => {
		const name = routes.find((route) => route.id === id)?.name ?? "Route";
		const count = routes.filter((route) => route.id === id).length;

		return `${name} ×${formatNumber(count)}`;
	});

	const title = `Replay ${pluralize(eventIds.length, "event")}`;

	const options: OptionCard[] = [{ id: "original", title: "Original version of each event", description: "The version that first ran each event" }, { id: "current", title: "Active version of each route", description: "The version that handles new events now" }, ...(singleRoute ? [{ id: "selected", title: "Choose a specific version", description: "One version for every selected event" }] : [])];

	function changed<T>(set: (value: T) => void) {
		return (value: T) => {
			key.current = crypto.randomUUID();
			set(value);
		};
	}

	async function replay() {
		setBusy(true);
		try {
			const result = await api<{ count: number }>("/events/replay", {
				method: "POST",
				idempotencyKey: key.current,
				json: {
					eventIds,
					publicationPolicy: policy,
					...(policy === "selected" ? { publicationId: version } : {}),
					...(reevaluate ? { reevaluate: true } : {}),
				},
			});
			onOpenChange(false);
			onReplayed(result.count);
		} catch (cause) {
			notify.failed("Couldn't queue the replay", { description: cause instanceof Error ? cause.message : undefined, retry: () => void replay() });
		} finally {
			setBusy(false);
		}
	}

	return (
		<Modal
			isOpen={isOpen}
			onOpenChange={(open) => {
				if (!busy) onOpenChange(open);
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto'>
					<Modal.Dialog aria-label={title} className='flex max-h-[calc(100dvh-1rem)] w-full max-w-lg flex-col'>
						<Modal.CloseTrigger />
						<Modal.Header className='min-w-0'>
							<Modal.Heading>{title}</Modal.Heading>
							{counts.length > 0 && <p className='text-muted truncate text-sm'>{counts.join(" · ")}</p>}
						</Modal.Header>
						<Modal.Body className='flex min-h-0 flex-col gap-4 overflow-y-auto'>
							<SideEffectWarning>Each event runs its handler again and is sent to its target again. Receivers that aren&apos;t idempotent may act twice.</SideEffectWarning>
							<OptionCards label='Script version' options={options} value={policy} onChange={changed((value: string) => setPolicy(value as typeof policy))} columns={1} />
							{singleRoute && policy === "selected" && <PublicationPicker endpointId={singleRoute} value={version} onChange={changed(setVersion)} label='Bulk replay script version' disabled={busy} />}
							<TargetsSwitch value={reevaluate} onChange={changed(setReevaluate)} isDisabled={busy} description={reevaluate ? "On: the current routing rules pick each event's targets" : "Off: each event goes to the targets it used before"} />
						</Modal.Body>
						<Modal.Footer className='flex-wrap items-center'>
							<span className='text-muted mr-auto text-xs'>Events that arrive now aren&apos;t added</span>
							<Button slot='close' variant='ghost' isDisabled={busy}>
								Cancel
							</Button>
							<Button isDisabled={busy || !eventIds.length || (policy === "selected" && !version)} onPress={() => void replay()}>
								<IconRefresh size={16} aria-hidden='true' />
								{busy ? "Queuing…" : title}
							</Button>
						</Modal.Footer>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
