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
};

/** The sample body of a test event. */
const testBody = JSON.stringify({ test: true, from: "Payload Bay" });

/**
 * Posts a sample event to a route's receiving URL on this instance, then follows it until it is delivered or fails,
 * so the result shows next to the button instead of on the Events page.
 */
function TestEvent({ projectId, routeId, ingressUrl }: { projectId: string; routeId: string; ingressUrl: string }) {
	const [sending, setSending] = useState(false);
	const [event, setEvent] = useState<EventRow | null>(null);

	async function send() {
		setSending(true);
		setEvent(null);
		const sentAt = Date.now() - 5000;
		try {
			const response = await fetch(new URL(ingressUrl).pathname, { method: "POST", headers: { "content-type": "application/json" }, body: testBody });
			if (!response.ok) {
				notify.failed("The route didn't accept the test event", { description: `It answered HTTP ${response.status}.` });

				return;
			}

			for (let poll = 0; poll < 20; poll++) {
				await new Promise((resolve) => setTimeout(resolve, 1500));
				const list = await api<{ items: EventRow[] }>("/projects/" + projectId + "/events?limit=1&endpointId=" + routeId).catch(() => null);
				const latest = list?.items[0];
				if (!latest || Date.parse(latest.receivedAt) < sentAt) continue;
				setEvent(latest);
				if (latest.deliveryState === "delivered" || latest.deliveryState === "delivery_failed" || latest.state === "failed") break;
			}
		} catch (cause) {
			notify.failed("Couldn't send the test event", { description: cause instanceof Error ? cause.message : "Try again.", retry: () => void send() });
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
					<StatusChip domain='event' status={event.deliveryState ?? event.state} dot />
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
					<TestEvent projectId={projectId} routeId={route.id} ingressUrl={ingressUrl} />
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
