import { redirect } from "next/navigation";

/** Shareable event link: `/events/{eventId}` opens the event in the event log. */
export default async function EventPage({ params }: { params: Promise<{ eventId: string }> }) {
	const { eventId } = await params;

	redirect("/events?event=" + encodeURIComponent(eventId));
}
