"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Chip, Description, Modal, Switch } from "@heroui/react";
import { IconRefresh } from "@tabler/icons-react";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { formatDateTime, formatNumber, formatRelative, pluralize } from "@lib/format";
import { CopyableValue } from "@components/ui/copyable-value";
import { OptionCards, type OptionCard } from "@components/ui/option-cards";
import { PublicationPicker } from "@components/publication-picker";
import { detailStatus, latestRunAttempts, primaryExecutions, type EventDetailData, type Publication } from "@components/events/event-model";

type GroupTargets = { id: string; targets: { id: string; name: string; deliveryUrl?: string | null }[] }[];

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
				description: `Saved ${formatRelative(latest.created_at).toLowerCase()} · not current`,
				badge: chips(latest, latest.id),
			});

		return cards;
	}, [publications, detail.publicationId, detail.receivedAt]);

	const latestTargets = detail.deliveryTargets?.filter((target) => target.execution_id === primaryExecutions(detail)[0]?.id).map((target) => ({ id: target.target_id, name: target.target_name })) ?? [];
	const targets = latestTargets.length ? latestTargets : (detail.routing?.targets?.map((target) => ({ id: target.id, name: target.name })) ?? []);
	const run = primaryExecutions(detail).length + 1;
	const status = detailStatus(detail);
	const lastDelivered = latestRunAttempts(detail).find((attempt) => attempt.status_code && attempt.status_code >= 200 && attempt.status_code < 300);
	// Rules exist when the stored decision came from a rule or the destination's default action.
	const hasRules = detail.routing?.source === "rule" || detail.routing?.source === "default";
	const receiver = targets.length === 1 ? targets[0].name : "the target";

	const [urls, setUrls] = useState<Map<string, string>>(new Map());

	useEffect(() => {
		if (!isOpen) return;
		let active = true;

		api<GroupTargets>("/projects/" + detail.projectId + "/target-groups").then(
			(groups) => active && setUrls(new Map(groups.flatMap((group) => group.targets.flatMap((target) => (target.deliveryUrl ? [[target.id, target.deliveryUrl] as const] : []))))),
			() => undefined,
		);

		return () => {
			active = false;
		};
	}, [isOpen, detail.projectId]);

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
							<section aria-label='Where it goes' className='flex min-w-0 flex-col gap-1 text-sm'>
								{targets.length ? (
									targets.map((target) => (
										<p key={target.id} className='flex min-w-0 items-center gap-2'>
											<span className='shrink-0'>Sends to {target.name}</span>
											{urls.get(target.id) && <CopyableValue value={urls.get(target.id)!} label={`${target.name} URL`} tail={14} className='text-muted' />}
										</p>
									))
								) : (
									<p>Sends to {detail.destination ? `the first healthy target of ${detail.destination.name}` : "the route's destination"}</p>
								)}
								{status === "delivered" && lastDelivered && <p className='text-muted'>Already delivered {formatRelative(lastDelivered.started_at).toLowerCase()}. Replaying sends it again.</p>}
								{(status === "retry_wait" || status === "waiting" || status === "held") && <p className='text-warning'>This event is still waiting to be delivered. Replaying sends a second copy.</p>}
							</section>
							<SideEffectWarning>{detail.processingScripted === false ? `${receiver.charAt(0).toUpperCase() + receiver.slice(1)} receives this request a second time. If it isn't idempotent, it may act twice.` : `The script runs again and ${receiver} receives the result a second time. If it isn't idempotent, it may act twice.`}</SideEffectWarning>
							{options.length > 1 && <OptionCards label='Script version' options={options} value={version} onChange={setVersion} columns={1} />}
							{hasRules && <TargetsSwitch value={reevaluate} onChange={setReevaluate} isDisabled={busy} description={reevaluate ? "On: the current routing rules pick the targets" : targets.length ? `Off: sends to ${targets.map((target) => target.name).join(", ")}` : "Off: sends to the targets chosen when it arrived"} />}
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

/** What a replay of these routes can choose: a script version only where a route has more than one, targets only where its destination has routing rules. */
export type ReplayChoices = { versions: boolean; rules: boolean };

type RouteFacts = { forwardGroupId: string | null };

type GroupFacts = { routingRules?: unknown[]; defaultAction?: unknown };

/** Reads the choices for the selected routes. A route that can't be read (or "Older events" of unknown routes) keeps both choices. */
export async function replayChoices(routeIds: string[]): Promise<ReplayChoices> {
	if (!routeIds.length || routeIds.includes("unknown")) return { versions: true, rules: true };

	const facts = await Promise.all(
		routeIds.map(async (id) => {
			const [publications, route] = await Promise.all([api<unknown[]>("/endpoints/" + id + "/publications").catch(() => null), api<RouteFacts>("/endpoints/" + id).catch(() => null)]);
			const group = route?.forwardGroupId ? await api<GroupFacts>("/target-groups/" + route.forwardGroupId).catch(() => null) : null;

			return {
				versions: publications === null || publications.length > 1,
				rules: !route || (route.forwardGroupId !== null && (!group || Boolean(group.routingRules?.length) || Boolean(group.defaultAction))),
			};
		}),
	);

	return { versions: facts.some((fact) => fact.versions), rules: facts.some((fact) => fact.rules) };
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
	const routeKey = [...routeIds].sort().join(",");

	// Only what applies to these routes is asked: no version choice without a second version, no targets without rules.
	const [choices, setChoices] = useState<ReplayChoices | null>(null);

	useEffect(() => {
		if (!isOpen) return;
		let active = true;

		void replayChoices(routeKey ? routeKey.split(",") : []).then((next) => active && setChoices(next));

		return () => {
			active = false;
		};
	}, [isOpen, routeKey]);

	const counts = routeIds.map((id) => {
		const name = routes.find((route) => route.id === id)?.name ?? "Route";
		const count = routes.filter((route) => route.id === id).length;

		return `${name} ×${formatNumber(count)}`;
	});

	const title = `Replay ${pluralize(eventIds.length, "event")}`;

	const options: OptionCard[] = [{ id: "original", title: "Original version of each event", description: "The version that first ran each event" }, { id: "current", title: "Current version of each route", description: "The version that handles new events now" }, ...(singleRoute ? [{ id: "selected", title: "Choose a specific version", description: "One version for every selected event" }] : [])];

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
							<SideEffectWarning>{choices?.versions === false ? "Each event is sent to its target again. Receivers that aren't idempotent may act twice." : "Each event is processed and sent to its target again. Receivers that aren't idempotent may act twice."}</SideEffectWarning>
							{choices?.versions && <OptionCards label='Script version' options={options} value={policy} onChange={changed((value: string) => setPolicy(value as typeof policy))} columns={1} />}
							{choices?.versions && singleRoute && policy === "selected" && <PublicationPicker endpointId={singleRoute} value={version} onChange={changed(setVersion)} label='Bulk replay script version' disabled={busy} />}
							{choices?.rules && <TargetsSwitch value={reevaluate} onChange={changed(setReevaluate)} isDisabled={busy} description={reevaluate ? "On: the current routing rules pick each event's targets" : "Off: each event goes to the targets it used before"} />}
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
