"use client";

import { useEffect, useState } from "react";
import { Button, Chip, Spinner } from "@heroui/react";
import { IconCopy, IconFilterOff, IconInbox } from "@tabler/icons-react";
import Link from "next/link";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { CopyableValue } from "@components/ui/copyable-value";
import { EmptyState } from "@components/ui/page-state";
import { useDashboard } from "@components/shell/dashboard-context";
import { curlCommand } from "@components/events/event-model";

type RouteWithUrl = {
	id: string;
	name: string;
	projectId: string;
	ingressUrl?: string;
};

/** The routes in scope with their receiving URL; the URL needs configure permission, so some may have none. */
function useScopeRoutes(projectIds: string[], endpointId?: string) {
	const [routes, setRoutes] = useState<RouteWithUrl[] | null>(null);

	const key = projectIds.join(",");

	useEffect(() => {
		let active = true;

		async function load() {
			const ids = endpointId ? [endpointId] : [];

			if (!endpointId) {
				for (const projectId of key.split(",").filter(Boolean).slice(0, 3)) {
					const rows = await api<{ id: string }[]>("/projects/" + projectId + "/endpoints").catch(() => []);
					ids.push(...rows.map((row) => row.id));
					if (ids.length >= 5) break;
				}
			}

			const details = await Promise.all(ids.slice(0, 5).map((id) => api<RouteWithUrl>("/endpoints/" + id).catch(() => null)));

			if (active) setRoutes(details.filter((route): route is RouteWithUrl => Boolean(route)));
		}

		void load();

		return () => {
			active = false;
		};
	}, [key, endpointId]);

	return routes;
}

/** No events yet: the routes to send to, a copyable test request and a live waiting indicator. */
export function NoEventsYet({ projectIds, endpointId, createHref }: { projectIds: string[]; endpointId?: string; createHref: string }) {
	const routes = useScopeRoutes(projectIds, endpointId);
	const { projects } = useDashboard();

	const sample = routes?.find((route) => route.ingressUrl);
	const command = sample?.ingressUrl ? curlCommand(sample.ingressUrl) : "";

	async function copyCommand() {
		try {
			await navigator.clipboard.writeText(command);
			notify.done("Test request copied");
		} catch {
			notify.failed("Couldn't copy", { description: "Select the command and copy it by hand." });
		}
	}

	if (routes && routes.length === 0) {
		return (
			<EmptyState
				title='No events yet'
				description='Create a route to start receiving requests.'
				icon={<IconInbox />}
				action={
					<Link href={createHref} className='button button--secondary'>
						Create a route
					</Link>
				}
			/>
		);
	}

	return (
		<EmptyState title='No events yet' description='Send a request to one of your routes. It appears here as soon as it arrives.' icon={<IconInbox />}>
			{routes === null ? (
				<Spinner size='sm' className='self-center' aria-label='Loading routes' />
			) : (
				<>
					<ul aria-label='Routes' className='border-border divide-border flex flex-col divide-y rounded-2xl border'>
						{routes.map((route) => (
							<li key={route.id} className='flex min-w-0 items-center gap-3 px-3 py-2'>
								<Chip size='sm' variant='soft' className='shrink-0'>
									POST
								</Chip>
								<Link href={`/projects/${route.projectId}/routes/${route.id}`} className='shrink-0 truncate text-sm font-medium hover:underline sm:max-w-40'>
									{route.name}
								</Link>
								{projectIds.length > 1 && <span className='text-muted hidden min-w-0 truncate text-sm sm:inline'>{projects.find((project) => project.id === route.projectId)?.name}</span>}
								{route.ingressUrl ? <CopyableValue value={route.ingressUrl} label='Route URL' className='ml-auto' /> : <span className='text-muted ml-auto text-xs'>URL hidden</span>}
							</li>
						))}
					</ul>
					{command && (
						<div className='flex min-w-0 flex-col gap-2'>
							<div className='flex items-center justify-between gap-2'>
								<span className='text-sm font-medium'>Send a test request</span>
								<Button size='sm' variant='secondary' onPress={() => void copyCommand()}>
									<IconCopy size={16} aria-hidden='true' />
									Copy
								</Button>
							</div>
							<pre aria-label='Test request' className='bg-surface-secondary overflow-x-auto rounded-xl p-3 font-mono text-xs'>
								{command}
							</pre>
						</div>
					)}
					<span role='status' className='text-muted flex items-center justify-center gap-2 text-sm'>
						<span aria-hidden='true' className='bg-success size-2 animate-pulse rounded-full motion-reduce:animate-none' />
						Waiting for the first request…
					</span>
				</>
			)}
		</EmptyState>
	);
}

export type WayOut = { id: string; label: string; onPress: () => void };

/** Filters match nothing: restate them and offer ways out. */
type NoMatchingEventsProps = {
	summary: string;
	ways: WayOut[];
	onClearAll: () => void;
	onLoadMore?: () => void;
};

export function NoMatchingEvents({ summary, ways, onClearAll, onLoadMore }: NoMatchingEventsProps) {
	return (
		<EmptyState title='No events match these filters' description={summary} icon={<IconFilterOff />}>
			<div className='flex flex-wrap justify-center gap-2'>
				{ways.map((way) => (
					<Button key={way.id} size='sm' variant='secondary' onPress={way.onPress}>
						{way.label}
					</Button>
				))}
				{onLoadMore && (
					<Button size='sm' variant='secondary' onPress={onLoadMore}>
						Load older events
					</Button>
				)}
				<Button size='sm' variant='ghost' onPress={onClearAll}>
					Clear all filters
				</Button>
			</div>
		</EmptyState>
	);
}
