import { alertDetails, alertEventsPath, alertHeadline, type AlertDetails } from "../../contracts/src/alerts.ts";
import type { EmailContent } from "../../contracts/src/notification-channels.ts";

export type AlertScope = { type: "project" | "workspace"; id: string; name: string };

/** One alert, whether it goes out by email, through a module or to a Slack, Discord, Teams or webhook URL. */
export type AlertNotice = {
	test: boolean;
	severity: "info" | "warning" | "critical";
	scope: AlertScope;
	ruleId: string | null;
	/** Null for incidents recorded before alerts carried failure details. */
	details: AlertDetails | null;
	message: EmailContent;
};

/** Names end up in mail headers and chat messages, so they stay on one line. */
const line = (value: string, limit = 100) =>
	value
		.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
		.trim()
		.slice(0, limit);

function listed(names: string[], total: number) {
	const shown = names.map((name) => line(name));
	const more = total - shown.length;

	return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
}

function utc(value: string) {
	return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(value)) + " UTC";
}

export function alertSubject(scopeName: string, details: AlertDetails) {
	return `${line(scopeName)}: ${alertHeadline(details)}`;
}

type AlertInput = {
	scope: AlertScope;
	severity: AlertNotice["severity"];
	ruleId: string | null;
	/** Stored incident data; only valid details are used. */
	details: unknown;
	publicUrl: string;
	test?: boolean;
	fallbackSubject?: string;
};

/**
 * The text of a failure alert. A test says so in its subject and first line, so nobody mistakes the sample for a real
 * failure.
 */
export function alertNotice(input: AlertInput): AlertNotice {
	const { scope, severity, ruleId, publicUrl, test = false } = input;
	const parsed = alertDetails.safeParse(input.details);
	const details = parsed.success ? parsed.data : null;
	const notice = {
		test,
		severity,
		scope,
		ruleId,
		details,
	};
	const rulesUrl = new URL((scope.type === "workspace" ? "/workspaces/" : "/projects/") + scope.id + "/notifications", publicUrl).href;

	if (!details) {
		const subject = line(input.fallbackSubject ?? "Delivery failure threshold reached", 200);

		return {
			...notice,
			message: {
				subject,
				title: subject,
				paragraphs: [`A delivery failure threshold was reached in ${line(scope.name)}.`],
				action: { label: "Review notifications", url: rulesUrl },
			},
		};
	}

	const subject = (test ? "Test alert: " : "") + alertSubject(scope.name, details);
	const paragraphs = [
		...(test ? ["This is a test alert with sample data. Nothing failed."] : []),
		...(details.routes.length
			? [
					`${details.routeCount === 1 ? "Route" : "Routes"}: ${listed(
						details.routes.map((route) => route.name),
						details.routeCount,
					)}`,
				]
			: []),
		...(details.destinations.length ? [`${details.destinationCount === 1 ? "Destination" : "Destinations"}: ${listed(details.destinations, details.destinationCount)}`] : []),
		`First failure: ${utc(details.firstFailureAt)}`,
	];

	return {
		...notice,
		message: {
			subject,
			title: subject,
			paragraphs,
			action: test ? { label: "Open notification rules", url: rulesUrl } : { label: "View failed events", url: new URL(alertEventsPath(scope, details), publicUrl).href },
		},
	};
}
