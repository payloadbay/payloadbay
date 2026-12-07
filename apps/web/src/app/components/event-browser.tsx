"use client";

import { Suspense } from "react";
import { TableSkeleton } from "@components/ui/page-state";
import { EventLog } from "@components/events/event-log";

type EventBrowserProps = {
	projectId?: string;
	endpointId?: string;
	/** Shown inside the route page ("Route events") instead of as its own page. */
	embedded?: boolean;
};

/**
 * The event log and, with `?event=<id>`, one event's detail. Filters, the open
 * event and its stage all live in the URL, so links can be shared and Back
 * returns to the same filtered list.
 */
export function EventBrowser({ projectId, endpointId, embedded = false }: EventBrowserProps) {
	return (
		<Suspense fallback={<TableSkeleton label='Loading events…' rows={embedded ? 4 : 8} columns={4} />}>
			<EventLog projectId={projectId} endpointId={endpointId} embedded={embedded} />
		</Suspense>
	);
}
