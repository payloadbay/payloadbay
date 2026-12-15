"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Button, FieldError, Form, Label, Spinner, TextField } from "@heroui/react";
import { IconSend } from "@tabler/icons-react";
import { CopyableValue } from "@components/ui/copyable-value";
import { ListSkeleton } from "@components/ui/page-state";
import { PlainInput } from "@components/ui/plain-input";
import { slugify } from "@components/ui/slug-field";
import { StatusChip } from "@components/ui/status-chip";
import type { Destination } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { useApiResource } from "@lib/use-api-resource";

export type CraneRouteSummary = { id: string; name: string; forward_group_id: string | null };

type EventRow = {
	id: string;
	receivedAt: string;
	state: string;
	deliveryState: string | null;
	/** The one status the Events page shows. */
	status?: string;
};

/** Statuses after which a test event changes no more. */
const settled = new Set(["delivered", "delivery_failed", "failed", "failed_terminal", "partial", "succeeded"]);

/** The sample body of a test event. */
const testBody = JSON.stringify({ test: true, from: "Payload Bay" });

/** How long the button follows a test event before it leaves the result to the Events page. */
export const testEventBudgetMs = 30_000;

/** Settles with null after `ms`, so one slow request can't hold the button. */
function within<T>(ms: number, promise: Promise<T>) {
	return Promise.race([promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);
}

/** Whether a Crane serves any of the destination's Crane targets right now; null when it can't be read. */
export async function craneConnected(groupId: string, timeoutMs = 5000) {
	const group = await within(
		timeoutMs,
		api<Destination>("/target-groups/" + groupId).catch(() => null),
	);
	if (!group) return null;
	const cranes = group.targets.filter((target) => target.kind === "crane" && target.enabled);

	return !cranes.length || cranes.some((target) => target.crane?.state === "connected");
}

type TestEventProps = {
	projectId: string;
	routeId: string;
	/** The route's destination, to check that a Crane serves it before sending. */
	groupId: string | null;
	ingressUrl: string;
};

/**
 * Posts a sample event to a route's receiving URL on this instance, then follows it until it is delivered or fails,
 * so the result shows next to the button instead of on the Events page. Without a connected Crane nothing can
 * deliver it, so it says so instead of waiting.
 */
function TestEvent({ projectId, routeId, groupId, ingressUrl }: TestEventProps) {
	const [sending, setSending] = useState(false);
	const [event, setEvent] = useState<EventRow | null>(null);

	async function send() {
		setSending(true);
		setEvent(null);
		const deadline = Date.now() + testEventBudgetMs;
		const sentAt = Date.now() - 5000;
		try {
			if (groupId && (await craneConnected(groupId)) === false) {
				notify.failed("No Crane connected yet", { description: "Start the Crane with the commands from the previous step, then send the test event.", retry: () => void send() });

				return;
			}

			const response = await fetch(new URL(ingressUrl).pathname, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: testBody,
				signal: AbortSignal.timeout(15_000),
			});
			if (!response.ok) {
				notify.failed("The route didn't accept the test event", { description: `It answered HTTP ${response.status}.` });

				return;
			}

			let latest: EventRow | null = null;
			while (Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 1500));
				const list = await within(
					Math.max(0, deadline - Date.now()),
					api<{ items: EventRow[] }>("/projects/" + projectId + "/events?limit=1&endpointId=" + routeId).catch(() => null),
				);
				const row = list?.items[0];
				if (!row || Date.parse(row.receivedAt) < sentAt) continue;
				latest = row;
				setEvent(row);
				if (settled.has(row.status ?? row.deliveryState ?? row.state)) break;
			}

			if (!latest) notify.failed("The test event hasn't shown up yet", { description: "Open the route's events to check on it.", retry: () => void send() });
		} catch (cause) {
			const timedOut = cause instanceof DOMException && cause.name === "TimeoutError";
			notify.failed("Couldn't send the test event", { description: timedOut ? "The receiving URL didn't answer in time." : cause instanceof Error ? cause.message : "Try again.", retry: () => void send() });
		} finally {
			setSending(false);
		}
	}

	return (
		<div className='flex flex-wrap items-center gap-2'>
			<Button size='sm' variant='secondary' isPending={sending} isDisabled={sending} onPress={() => void send()}>
				{sending ? <Spinner size='sm' color='current' /> : <IconSend size={16} aria-hidden='true' />}
				Send test event
			</Button>
			{event && (
				<>
					<StatusChip domain='event' status={event.status ?? event.deliveryState ?? event.state} dot />
					<Link href={"/projects/" + projectId + "/events?event=" + event.id} className='text-accent text-sm hover:underline'>
						Open event
					</Link>
				</>
			)}
		</div>
	);
}

function RouteRow({ projectId, route }: { projectId: string; route: CraneRouteSummary }) {
	const detail = useApiResource<{ id: string; ingressUrl?: string }>("/endpoints/" + route.id);

	const ingressUrl = detail.data?.ingressUrl;

	return (
		<li className='flex min-w-0 flex-col gap-2'>
			<Link href={"/projects/" + projectId + "/routes/" + route.id} className='w-fit font-medium hover:underline'>
				{route.name}
			</Link>
			{ingressUrl ? (
				<>
					<div className='bg-surface-secondary flex min-w-0 items-center rounded-xl px-3 py-2'>
						<CopyableValue value={ingressUrl} label='Receiving URL' tail={16} className='flex-1' />
					</div>
					<TestEvent projectId={projectId} routeId={route.id} groupId={route.forward_group_id} ingressUrl={ingressUrl} />
				</>
			) : detail.isLoading ? (
				<Spinner size='sm' aria-label='Loading the receiving URL' />
			) : null}
		</li>
	);
}

function NewRouteRow({ projectId, destination, onCreated }: { projectId: string; destination: Destination; onCreated: () => void }) {
	const [name, setName] = useState(destination.name);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);

	async function create(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!name.trim()) {
			setError("Enter a name.");

			return;
		}

		setBusy(true);
		try {
			await api("/projects/" + projectId + "/endpoints", { method: "POST", json: { name: name.trim(), slug: slugify(name), groupId: destination.id } });
			onCreated();
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "slug_conflict") setError("Another route has a similar name. Choose another one.");
			else notify.failed("Couldn't create the route", { description: cause instanceof Error ? cause.message : "Try again." });
		} finally {
			setBusy(false);
		}
	}

	return (
		<Form autoComplete='off' validationBehavior='aria' onSubmit={create} className='flex min-w-0 flex-wrap items-start gap-2'>
			<TextField
				value={name}
				isInvalid={Boolean(error)}
				isDisabled={busy}
				maxLength={100}
				className='min-w-48 flex-1'
				onChange={(next) => {
					setName(next);
					setError("");
				}}
			>
				<Label>Route name</Label>
				<PlainInput placeholder='Stripe' />
				<FieldError>{error}</FieldError>
			</TextField>
			<Button type='submit' variant='primary' className='mt-6' isPending={busy} isDisabled={busy}>
				Create route
			</Button>
		</Form>
	);
}

/**
 * For each destination of the new Crane: the routes that deliver to it, each with its receiving URL and a test event,
 * or a one-field form to create the first one.
 */
export function CraneRoutes({ projectId, groupIds }: { projectId: string; groupIds: string[] }) {
	const destinationsResource = useApiResource<Destination[]>("/projects/" + projectId + "/target-groups");
	const routesResource = useApiResource<CraneRouteSummary[]>("/projects/" + projectId + "/endpoints");

	if (destinationsResource.isLoading || routesResource.isLoading) return <ListSkeleton label='Loading routes…' rows={2} />;

	const destinations = (destinationsResource.data ?? []).filter((destination) => groupIds.includes(destination.id));
	const routes = routesResource.data ?? [];

	return (
		<div className='flex min-w-0 flex-col gap-5'>
			<p className='text-muted text-sm'>A route gives your provider a URL to send webhooks to and delivers them to a destination. Paste its receiving URL into the provider&apos;s webhook settings.</p>
			{destinations.map((destination) => {
				const own = routes.filter((route) => route.forward_group_id === destination.id);

				return (
					<section key={destination.id} aria-label={destination.name} className='border-separator flex min-w-0 flex-col gap-3 rounded-xl border p-3'>
						<h3 className='text-sm font-semibold'>To {destination.name}</h3>
						{own.length > 0 ? (
							<ul className='flex flex-col gap-4'>
								{own.map((route) => (
									<RouteRow key={route.id} projectId={projectId} route={route} />
								))}
							</ul>
						) : (
							<NewRouteRow projectId={projectId} destination={destination} onCreated={() => void routesResource.refresh()} />
						)}
					</section>
				);
			})}
			<p className='text-muted text-sm'>To send events of one route to different apps by event type, add routing rules to its destination on the Destinations page.</p>
		</div>
	);
}
