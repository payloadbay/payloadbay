import { formatBytes, formatElapsed, formatNumber, pluralize } from "@lib/format";
import { needsAttention, resolveStatus } from "@lib/status";
import type { MeterSegment } from "@components/ui/segmented-meter";

/** One row of the event log, as `/events` returns it. */
export type EventSummary = {
	id: string;
	endpointId: string;
	projectId: string;
	endpointName: string;
	publicationId?: string;
	processingPublicationId?: string | null;
	executionId?: string | null;
	receivedAt: string;
	bodyBytes: number;
	state: string | null;
	deliveryState?: string | null;
	ingressOutcome: string;
	method?: string;
	responseStatus?: number | null;
	processingAttempts?: number | null;
	deliveryAttempts: number;
	/** The status the server computed (same keys as the `event` status dictionary). */
	status?: string;
	routePaused?: boolean;
	waitingForTarget?: boolean;
	nextAttemptAt?: string | null;
	failedAttempts?: number;
	deliveredAttempts?: number;
	latestRunAttempts?: number;
	runs?: number;
	/** Why the latest run was given up in delivery before it sent anything, such as `delivery_time_limit`. */
	deliveryFailure?: string | null;
};

export type EventCounts = {
	all: number;
	attention: number;
	progress: number;
	capped: boolean;
};

export type EventPage = { items: EventSummary[]; nextCursor: string | null; counts?: EventCounts };

export type Execution = {
	id: string;
	role?: "primary" | "copy";
	replay_of_id?: string | null;
	state: string;
	attempt_number: number;
	publication_id: string;
	created_at: string;
	/** Set when the run ended failed in delivery (not in a script): the reason code. */
	delivery_failure?: string | null;
};

export type Attempt = {
	id: string;
	execution_id: string;
	operation_id: string;
	target_name?: string | null;
	target_kind?: "http" | "crane" | null;
	role?: "primary" | "copy";
	status_code: number | null;
	network_error: string | null;
	started_at: string;
	ended_at?: string | null;
	duration_ms: number | null;
};

export type DeliveryTarget = {
	execution_id: string;
	target_id: string;
	target_name: string;
	target_kind: "http" | "crane";
	state: "pending" | "retry_wait" | "delivered" | "failed";
	attempts: number;
	last_status: number | null;
	last_error: string | null;
	final_reason: string | null;
};

export type RoutingDecision = {
	source: "rule" | "default" | "mode" | "script";
	ruleIndex: number | null;
	ruleName: string | null;
	action: string;
	targets:
		| {
				id: string;
				name: string;
				kind: "http" | "crane";
				role: string;
		  }[]
		| null;
	copies: { id: string; name: string; kind: "http" | "crane" }[];
	unresolved?: true;
};

export type ProcessingAttempt = {
	execution_id: string;
	attempt_number: number;
	state: string;
	started_at: string;
	ended_at: string | null;
	result: { kind: string; reason?: string } | null;
};

/** Measured compute of the scripts one request or one processing attempt ran. */
export type ComputeEntry = {
	source: "ingress" | "processing" | "test";
	executionId: string | null;
	attempt: number | null;
	executor: string;
	runs: number;
	cpuMs: number;
	wallMs: number;
	memoryMibMs: number;
};

export type EventDetailData = {
	protection?: { kind: "filter" | "rate_limit" | "work_limit"; scope: { type: string; id: string }; rule: { id: string; name: string } | null } | null;
	id: string;
	endpointId: string;
	projectId: string;
	endpointName: string;
	publicationId: string;
	receivedAt: string;
	ingressOutcome: string;
	method: string;
	responseStatus: number | null;
	contentType: string;
	bodyBytes: number;
	executions: Execution[];
	processingAttempts: ProcessingAttempt[];
	compute?: ComputeEntry[];
	attempts: Attempt[];
	deliveryTargets?: DeliveryTarget[];
	routing?: RoutingDecision | null;
	copies?: { executionId: string; state: string; target: { name: string } | null }[];
	delivery?: {
		mode: "broadcast";
		executionId: string;
		status: string;
		targets: number;
		delivered: number;
		failed: number;
	} | null;
	/** Whether the run's processing stage is a script; false for routes that deliver requests as received. */
	processingScripted?: boolean;
	routePaused?: boolean;
	destination?: { id: string; name: string } | null;
	nextAttemptAt?: string | null;
	givesUpAt?: string | null;
};

export type AttemptDetail = {
	id: string;
	operationId: string;
	status: number | null;
	networkError: string | null;
	durationMs: number | null;
	startedAt?: string;
	endedAt?: string | null;
	responseBody?: string | null;
	targetId?: string | null;
	/** The target's current delivery URL (HTTP targets only). */
	url?: string | null;
	request?: {
		method: string;
		contentType: string | null;
		headers: Record<string, string>;
		body: string;
	};
};

export type EventPayload = {
	originalBody: string;
	acceptedBody: string;
	headers: Record<string, string>;
	contentType?: string;
};

export type Publication = {
	id: string;
	version_number: number;
	active: boolean;
	created_at: string;
};

export type Stage = "ingress" | "processing" | "outgoing";

export const stages: Stage[] = ["ingress", "processing", "outgoing"];

export const stageLabels: Record<Stage, string> = { ingress: "Ingress", processing: "Processing", outgoing: "Outgoing" };

/** Base64 from the API to text. */
export function decode(value: string) {
	return new TextDecoder().decode(Uint8Array.from(atob(value), (character) => character.charCodeAt(0)));
}

/** The one status of an event: the furthest stage its latest run reached (a key of the `event` status dictionary). */
export function eventStatus(event: Pick<EventSummary, "ingressOutcome" | "state" | "deliveryState"> & Partial<Pick<EventSummary, "status" | "routePaused" | "waitingForTarget">>) {
	if (event.status) return event.status;
	if (event.ingressOutcome !== "accept") return event.ingressOutcome;
	if (event.routePaused && (event.state === "queued" || event.state === "retry_wait")) return "held";
	if (event.state === "retry_wait") return event.waitingForTarget ? "waiting" : "retry_wait";
	if (!event.deliveryState) return event.state ?? "accept";
	if (event.deliveryState === "running") return "pending";

	return event.deliveryState;
}

const inProgressStates = new Set(["queued", "running", "delivering", "pending", "accept", "held"]);

export function isInProgress(status: string) {
	return inProgressStates.has(status);
}

export function isNeedsAttention(status: string) {
	return needsAttention.has(status);
}

/** Only accepted events run the processing script, so only they can run again. */
export function isAccepted(event: { ingressOutcome: string }) {
	return event.ingressOutcome === "accept";
}

/** "next try in 12 s", "next try in a moment", or "" when there is no time. */
export function nextTryText(at: string | null | undefined, now = Date.now()) {
	if (!at) return "";
	const wait = new Date(at).getTime() - now;

	return wait <= 1000 ? "next try in a moment" : `next try in ${formatElapsed(wait)}`;
}

/**
 * The delivery history beside the status chip, counted from the server: total attempts, how many failed, and for an
 * event that ran more than once (a replay) which run the status belongs to.
 */
export function deliverySummary(
	event: EventSummary,
	now = Date.now(),
): {
	text: string;
	emphasis?: string;
	tone?: "danger" | "warning";
	segments?: MeterSegment[];
	valueText?: string;
} {
	const sender = event.responseStatus ? `HTTP ${event.responseStatus} to sender` : "";

	if (event.ingressOutcome === "reject") return { text: ["Rejected", sender].filter(Boolean).join(" · ") };
	if (event.ingressOutcome === "respondOnly") return { text: ["Answered sender directly", sender && `HTTP ${event.responseStatus}`].filter(Boolean).join(" · ") };
	if (event.ingressOutcome === "error") return { text: ["Not processed", sender].filter(Boolean).join(" · ") };

	const status = eventStatus(event);
	const attempts = event.deliveryAttempts;
	const run = (event.runs ?? 1) > 1 ? `Run ${formatCount(event.runs!)}` : "";
	const failed = event.failedAttempts ?? (event.deliveryState === "delivered" ? Math.max(0, attempts - 1) : event.deliveryState === "running" ? Math.max(0, attempts - 1) : attempts);
	const delivered = event.deliveredAttempts ?? (event.deliveryState === "delivered" ? 1 : 0);
	const sending = Math.max(0, attempts - failed - delivered);

	if (status === "held") return { text: ["Route paused", attempts ? pluralize(attempts, "attempt") : "nothing sent yet"].join(" · ") };
	if (status === "waiting") return { text: ["No target can take it yet", nextTryText(event.nextAttemptAt, now)].filter(Boolean).join(" · ") };

	if (!attempts && status === "delivery_failed" && event.deliveryFailure) return { text: "Nothing sent", emphasis: failureReasonLabel(event.deliveryFailure), tone: "danger" };

	if (!attempts) {
		const text: Record<string, string> = {
			queued: "Waiting in queue",
			accept: "Waiting in queue",
			running: "Processing",
			retry_wait: ["Processing failed", nextTryText(event.nextAttemptAt, now)].filter(Boolean).join(" · "),
			succeeded: "Completed · nothing to deliver",
			failed_terminal: "Processing failed",
			interrupted: "Processing stopped",
		};

		return { text: text[event.state ?? ""] ?? "—" };
	}

	const segments: MeterSegment[] = [{ value: failed, color: "danger", label: "Failed" }, ...(sending ? [{ value: sending, color: "accent" as const, label: "Sending" }] : []), { value: delivered, color: "success", label: "Delivered" }];
	const valueText = `${formatCount(delivered)} of ${formatCount(attempts)} delivered${failed ? `, ${formatCount(failed)} failed` : ""}`;
	const label = [run, pluralize(attempts, "attempt")].filter(Boolean).join(" · ");

	if (status === "retry_wait")
		return {
			text: label,
			emphasis: [`${formatCount(failed)} failed so far`, nextTryText(event.nextAttemptAt, now)].filter(Boolean).join(" · "),
			tone: "warning",
			segments,
			valueText,
		};
	if (status === "delivered")
		return {
			text: label,
			emphasis: failed ? `${formatCount(failed)} failed before` : undefined,
			tone: "warning",
			segments,
			valueText,
		};
	if (status === "delivery_failed" || status === "failed")
		return {
			text: label,
			emphasis: failed === attempts ? (attempts === 1 ? "failed" : "all failed") : `${formatCount(failed)} failed`,
			tone: "danger",
			segments,
			valueText,
		};

	return {
		text: label,
		emphasis: failed ? `${formatCount(failed)} failed` : undefined,
		tone: "danger",
		segments,
		valueText,
	};
}

const formatCount = formatNumber;

/** Histogram series, shared with the Overview colors. */
export const outcomeSeries = [
	{ key: "delivered", label: "Delivered or completed", color: "var(--success)" },
	{ key: "progress", label: "In progress", color: "var(--accent)" },
	{ key: "warning", label: "Retrying or rejected", color: "var(--warning)" },
	{ key: "failed", label: "Failed", color: "var(--danger)" },
	{ key: "responseOnly", label: "Response only", color: "var(--chart-teal, #2dd4bf)" },
] as const;

export type OutcomeKey = (typeof outcomeSeries)[number]["key"];

export function outcomeOf(status: string): OutcomeKey {
	if (status === "respondOnly") return "responseOnly";
	const color = resolveStatus("event", status).color;

	if (color === "success") return "delivered";
	if (color === "warning") return "warning";
	if (color === "danger") return "failed";

	return "progress";
}

/** The verdict of each stage, for the stage tabs. */
export type StageSummary = {
	status: string;
	domain: "event" | "run";
	meta: string;
	tone: "success" | "danger" | "warning" | "accent" | "default";
};

export function primaryExecutions(detail: EventDetailData) {
	return detail.executions.filter((execution) => execution.role !== "copy");
}

export function ingressSummary(detail: EventDetailData): StageSummary {
	const parts = [detail.responseStatus ? `HTTP ${detail.responseStatus} to sender` : "", formatBytes(detail.bodyBytes)].filter(Boolean);

	return {
		status: detail.ingressOutcome,
		domain: "event",
		meta: parts.join(" · "),
		tone: resolveStatus("event", detail.ingressOutcome).color,
	};
}

/** Primary attempts of the latest run, newest first. */
export function latestRunAttempts(detail: EventDetailData) {
	const latest = primaryExecutions(detail)[0];

	return detail.attempts.filter((attempt) => attempt.role !== "copy" && (!latest || attempt.execution_id === latest.id));
}

export function processingSummary(detail: EventDetailData, versionOf: (id: string) => string | undefined): StageSummary | null {
	const latest = primaryExecutions(detail)[0];
	if (!latest) return null;

	const runs = detail.processingAttempts.filter((attempt) => attempt.execution_id === latest.id);

	// A route without a processing script passes requests straight to delivery: its runs only deliver, so their
	// outcome belongs to Outgoing.
	if (detail.processingScripted === false)
		return {
			status: "passed",
			domain: "run",
			meta: "No script",
			tone: "default",
		};

	const last = runs[0];
	const duration = last?.ended_at ? formatElapsed(new Date(last.ended_at).getTime() - new Date(last.started_at).getTime()) : "";
	const version = versionOf(latest.publication_id);
	const parts = [version, runs.length ? pluralize(runs.length, "run") : "", duration].filter(Boolean);
	// Once delivery has started, the script finished; a retry or a failure in delivery belongs to Outgoing.
	const status = latest.delivery_failure || (latestRunAttempts(detail).length && ["retry_wait", "delivering", "running", "queued"].includes(latest.state)) ? "succeeded" : latest.state;

	return {
		status,
		domain: "run",
		meta: parts.join(" · "),
		tone: resolveStatus("run", status).color,
	};
}

/** The event's one status, computed the same way as in the event list. */
export function detailStatus(detail: EventDetailData) {
	const latest = primaryExecutions(detail)[0];
	const attempts = latestRunAttempts(detail);
	const newest = attempts[0];
	const deliveryState = detail.delivery ? detail.delivery.status : newest ? (attemptOutcome(newest) === "pending" ? "running" : attemptOutcome(newest) === "delivered" ? "delivered" : "delivery_failed") : latest?.delivery_failure ? "delivery_failed" : null;
	const processingRetrying = detail.processingAttempts.some((attempt) => attempt.execution_id === latest?.id && ["retry_wait", "failed_terminal", "interrupted"].includes(attempt.state));

	return eventStatus({
		ingressOutcome: detail.ingressOutcome,
		state: latest?.state ?? null,
		deliveryState,
		routePaused: detail.routePaused,
		waitingForTarget: latest?.state === "retry_wait" && !attempts.length && !processingRetrying,
	});
}

export function outgoingSummary(detail: EventDetailData, now = Date.now()): StageSummary | null {
	const latest = primaryExecutions(detail)[0];
	const status = detailStatus(detail);

	if (detail.delivery) {
		const meta = `${formatCount(detail.delivery.delivered)} of ${pluralize(detail.delivery.targets, "target")} delivered`;
		const shown = status === "held" ? "held" : detail.delivery.status;

		return {
			status: shown,
			domain: "event",
			meta,
			tone: resolveStatus("event", shown).color,
		};
	}

	const primary = latestRunAttempts(detail);

	if (!primary.length) {
		if (!latest) return null;
		if (latest.delivery_failure)
			return {
				status: "delivery_failed",
				domain: "event",
				meta: failureReasonLabel(latest.delivery_failure),
				tone: "danger",
			};
		// The script failed, so delivery was never reached.
		if (latest.state === "failed_terminal" || latest.state === "interrupted") return null;
		if (latest.state === "succeeded")
			return {
				status: "succeeded",
				domain: "event",
				meta: "Nothing to deliver",
				tone: "default",
			};
		if (status === "held")
			return {
				status,
				domain: "event",
				meta: "Nothing sent yet",
				tone: "warning",
			};
		if (status === "waiting")
			return {
				status,
				domain: "event",
				meta: nextTryText(detail.nextAttemptAt, now) || "Nothing sent yet",
				tone: "warning",
			};

		return {
			status: "queued",
			domain: "event",
			meta: "Not sent yet",
			tone: "default",
		};
	}

	const newest = primary[0];
	const failed = primary.filter((attempt) => attemptOutcome(attempt) === "failed").length;
	const shown = ["held", "retry_wait", "delivered", "delivery_failed", "pending"].includes(status) ? status : attemptOutcome(newest) === "delivered" ? "delivered" : attemptOutcome(newest) === "pending" ? "pending" : "delivery_failed";
	const parts = [pluralize(primary.length, "attempt"), failed ? `${formatCount(failed)} failed` : "", shown === "retry_wait" ? nextTryText(detail.nextAttemptAt, now) : ""].filter(Boolean);

	return {
		status: shown,
		domain: "event",
		meta: parts.join(" · "),
		tone: resolveStatus("event", shown).color,
	};
}

/** The stage the detail opens on: the first failed or unfinished one, otherwise Outgoing. */
export function attentionStage(detail: EventDetailData, summaries: Record<Stage, StageSummary | null>): Stage {
	if (detail.ingressOutcome !== "accept") return "ingress";

	for (const stage of ["processing", "outgoing"] as const) {
		const summary = summaries[stage];
		if (summary && summary.tone !== "success" && summary.tone !== "default") return stage;
	}

	return "outgoing";
}

/** Whether a delivery attempt succeeded, failed or is still open. */
export function attemptOutcome(attempt: { status_code: number | null; network_error: string | null; ended_at?: string | null }): "delivered" | "failed" | "pending" {
	if (attempt.status_code && attempt.status_code >= 200 && attempt.status_code < 300) return "delivered";
	if (attempt.status_code || attempt.network_error) return "failed";

	return "pending";
}

/** Plain words for the stored delivery error codes; the raw code stays available in a tooltip. */
const networkErrors: Record<string, { label: string; hint: string }> = {
	delivery_connection_refused: { label: "Connection refused", hint: "Nothing accepted the connection. Check that {target} is running and the URL and port are right." },
	delivery_connection_reset: { label: "Connection dropped", hint: "{target} closed the connection before answering. Check its logs." },
	delivery_dns_failed: { label: "Host not found", hint: "The host name doesn't resolve. Check the URL of {target}." },
	delivery_timeout: { label: "Timed out", hint: "{target} didn't answer in time. Make it answer faster or raise its timeout." },
	delivery_host_unreachable: { label: "Host unreachable", hint: "The network can't reach {target}. Check the URL and any firewall." },
	delivery_tls_failed: { label: "TLS error", hint: "The HTTPS certificate of {target} isn't trusted. Check the certificate." },
	delivery_network_error: { label: "Couldn't connect", hint: "Payload Bay couldn't reach {target}. Check the URL and that it's reachable from Payload Bay." },
	delivery_aborted: { label: "Stopped", hint: "The attempt was stopped before {target} answered." },
	crane_local_delivery_failed: { label: "Crane couldn't reach the app", hint: "The Crane is connected, but the local app didn't answer. Check that it's running." },
	crane_unclaimed: { label: "No Crane picked it up", hint: "No connected Crane took the request in time. Check that the Crane is running." },
	crane_lease_expired: { label: "Crane didn't report back", hint: "The Crane took the request but didn't report a result in time." },
};

/** A short label for a delivery error code ("Connection refused"), or a readable form of an unknown one. */
export function networkErrorLabel(code: string) {
	if (networkErrors[code]) return networkErrors[code].label;
	const words = code.replace(/^delivery_/, "").replace(/[_-]+/g, " ");

	return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What to do about a failed attempt, naming the target. */
export function attemptHint(attempt: { status_code: number | null; network_error: string | null }, target = "the target") {
	if (attempt.network_error) return (networkErrors[attempt.network_error]?.hint ?? "The request didn't get an answer from {target}.").replaceAll("{target}", target);
	if (!attempt.status_code) return "";
	if (attempt.status_code >= 500) return `${target} answered with a server error. Check its logs.`;
	if (attempt.status_code === 429) return `${target} is rate limiting requests. It's tried again later.`;
	if (attempt.status_code === 408) return `${target} timed out reading the request.`;
	if (attempt.status_code >= 400) return `${target} refused the request. Check what it expects, then replay.`;
	if (attempt.status_code >= 300) return `${target} answered with a redirect. Use the final URL as the target URL.`;

	return "";
}

export function attemptResult(attempt: { status_code: number | null; network_error: string | null }) {
	if (attempt.status_code) return `HTTP ${attempt.status_code}`;

	return attempt.network_error ? networkErrorLabel(attempt.network_error) : "Pending";
}

/** Plain words for the codes a run is given up with in delivery; the raw code stays available in a tooltip. */
const failureReasons: Record<string, { label: string; hint: string }> = {
	configured_script_failed: { label: "A node in the flow stopped with an error", hint: "Open the event in the flow to see which node and why." },
	delivery_time_limit: { label: "Gave up: no target could take it in time", hint: "No target of {destination} could take it before it stopped trying. Get a target working, then replay the event." },
	expired: { label: "Expired: the route's time to live ended", hint: "It wasn't delivered within the route's time to live. Replay it to send it now." },
	target_removed: { label: "The chosen target was removed", hint: "The target picked for it no longer exists. Replay it to pick a target again." },
	connection_removed: { label: "The connection was removed", hint: "Choose another connection in the flow, then replay the event." },
	target_unavailable: { label: "Target address isn't allowed", hint: "This instance doesn't allow connections to that address. Change the target's URL." },
	attempts_exhausted: { label: "Out of attempts", hint: "Every attempt failed. Fix the target, then replay the event." },
	delivery_failed: { label: "Every target failed", hint: "No target accepted it. Fix the targets, then replay the event." },
	partial_delivery: { label: "Some targets failed", hint: "At least one target didn't receive it. Fix it, then replay the event." },
	forward_group_unavailable: { label: "The route has no destination", hint: "Choose a destination for the route, then replay the event." },
	no_target_group: { label: "The route has no destination", hint: "Choose a destination for the route, then replay the event." },
	forwarding_failed: { label: "Delivery stopped with an error", hint: "Delivery failed on every try. Replay the event; if it fails again, check the instance logs." },
	processing_attempts_exhausted: { label: "Stopped after too many tries", hint: "The run was tried too often without finishing. Replay the event." },
};

/** A readable label for a delivery failure code ("Gave up: no target could take it in time"), or a readable form of an unknown one. */
export function failureReasonLabel(code: string) {
	const refused = /^target_rejected_(\d{3})$/.exec(code);
	if (refused) return `Refused with HTTP ${refused[1]}`;
	if (failureReasons[code]) return failureReasons[code].label;
	const words = code.replace(/[_-]+/g, " ");

	return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What to do about a delivery failure code, naming the destination. */
export function failureReasonHint(code: string, destination = "the destination") {
	if (/^target_rejected_\d{3}$/.test(code)) return "The target refused it. Check what it expects, then replay the event.";

	return (failureReasons[code]?.hint ?? "").replaceAll("{destination}", destination);
}

/** Whether a stored run result is one of the codes above (not a script's own message). */
export function isFailureCode(value: string) {
	return Boolean(failureReasons[value]) || /^target_rejected_\d{3}$/.test(value);
}

/** Why the latest run was given up in delivery, or null. */
export function deliveryFailureOf(detail: EventDetailData) {
	return primaryExecutions(detail)[0]?.delivery_failure ?? null;
}

/** File extension for a body by its content type. */
export function extensionFor(contentType?: string | null) {
	const type = (contentType ?? "").toLowerCase();

	if (type.includes("json")) return "json";
	if (type.includes("xml")) return "xml";
	if (type.includes("html")) return "html";
	if (type.includes("csv")) return "csv";
	if (type.includes("x-www-form-urlencoded")) return "txt";

	return "txt";
}

/** A shell-safe test request for a route URL. */
export function curlCommand(url: string, method = "POST", contentType = "application/json", body = '{"test":true}') {
	const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

	return [`curl -X ${method} ${quote(url)}`, `  -H ${quote("content-type: " + contentType)}`, `  --data-binary ${quote(body)}`].join(" \\\n");
}
