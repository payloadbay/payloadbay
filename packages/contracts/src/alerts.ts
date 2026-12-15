import { z } from "zod";

/** What a failure incident stores about the failures behind it: names, counts and times, never payloads. */
export const alertDetails = z.object({
	observedCount: z.number().int().nonnegative(),
	windowSeconds: z.number().int().positive(),
	deliveries: z.number().int().nonnegative(),
	scriptRuns: z.number().int().nonnegative(),
	firstFailureAt: z.iso.datetime(),
	/** Received time of the oldest affected event: the events page filters on it. */
	eventsFrom: z.iso.datetime(),
	eventsTo: z.iso.datetime(),
	routes: z.array(z.object({ id: z.uuid(), name: z.string() })),
	routeCount: z.number().int().nonnegative(),
	destinations: z.array(z.string()),
	destinationCount: z.number().int().nonnegative(),
});

export type AlertDetails = z.infer<typeof alertDetails>;

const plural = (count: number, noun: string) => `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;

export function alertSpan(seconds: number) {
	if (seconds % 86400 === 0) return plural(seconds / 86400, "day");
	if (seconds % 3600 === 0) return plural(seconds / 3600, "hour");
	if (seconds % 60 === 0) return plural(seconds / 60, "minute");

	return plural(seconds, "second");
}

/** "5 deliveries failed in 15 minutes", or both kinds when deliveries and script runs failed. */
export function alertHeadline(details: Pick<AlertDetails, "observedCount" | "deliveries" | "scriptRuns" | "windowSeconds">) {
	const count = details.observedCount;

	const deliveries = (total: number) => (total === 1 ? "1 delivery" : `${total.toLocaleString("en-US")} deliveries`);
	// Both kinds count toward the rule; a mixed alert names each, so nobody has to open the events to see which broke.
	const what = details.scriptRuns === 0 ? deliveries(count) : details.deliveries === 0 ? plural(count, "script run") : `${deliveries(details.deliveries)} and ${plural(details.scriptRuns, "script run")}`;

	return `${what} failed in ${alertSpan(details.windowSeconds)}`;
}

/** The events page showing the affected events: what needs attention, in this time range, on the route when only one failed. */
export function alertEventsPath(scope: { type: string; id: string }, details: AlertDetails) {
	const query = new URLSearchParams({
		...(scope.type === "workspace" ? { workspace: scope.id } : {}),
		tab: "attention",
		range: "custom",
		from: String(Date.parse(details.eventsFrom)),
		to: String(Date.parse(details.eventsTo)),
		...(details.routeCount === 1 && details.routes.length === 1 && scope.type === "project" ? { route: details.routes[0].id } : {}),
	});

	return (scope.type === "workspace" ? "/events?" : `/projects/${scope.id}/events?`) + query.toString();
}
