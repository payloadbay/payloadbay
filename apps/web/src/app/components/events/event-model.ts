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
};

export type EventPage = { items: EventSummary[]; nextCursor: string | null };

export type Execution = {
	id: string;
	role?: "primary" | "copy";
	replay_of_id?: string | null;
	state: string;
	attempt_number: number;
	publication_id: string;
	created_at: string;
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

/** The one status of an event: the furthest stage it reached (a key of the `event` status dictionary). */
export function eventStatus(event: Pick<EventSummary, "ingressOutcome" | "state" | "deliveryState">) {
	if (event.ingressOutcome !== "accept") return event.ingressOutcome;
	if (event.state === "retry_wait") return "retry_wait";
	if (!event.deliveryState) return event.state ?? "accept";
	if (event.deliveryState === "running") return "pending";

	return event.deliveryState;
}

const inProgressStates = new Set(["queued", "running", "delivering", "pending", "accept"]);

export function isInProgress(status: string) {
	return inProgressStates.has(status);
}

export function isNeedsAttention(status: string) {
	return needsAttention.has(status);
}

/** Only accepted events run a handler, so only they can run again. */
export function isAccepted(event: { ingressOutcome: string }) {
	return event.ingressOutcome === "accept";
}

/**
 * The delivery history beside the status chip. Attempts to one target run in
 * order and stop at the first success, so the failed count follows from the
 * final state; broadcasts only show the attempt count.
 */
export function deliverySummary(event: EventSummary): {
	text: string;
	emphasis?: string;
	segments?: MeterSegment[];
	valueText?: string;
} {
	const sender = event.responseStatus ? `HTTP ${event.responseStatus} to sender` : "";

	if (event.ingressOutcome === "reject") return { text: ["Rejected", sender].filter(Boolean).join(" · ") };
	if (event.ingressOutcome === "respondOnly") return { text: ["Answered sender directly", sender && `HTTP ${event.responseStatus}`].filter(Boolean).join(" · ") };
	if (event.ingressOutcome === "error") return { text: ["Not processed", sender].filter(Boolean).join(" · ") };

	const attempts = event.deliveryAttempts;

	if (!attempts) {
		const text: Record<string, string> = {
			queued: "Waiting in queue",
			accept: "Waiting in queue",
			running: "Handler running",
			retry_wait: "Handler retry scheduled",
			succeeded: "Handler completed · nothing to deliver",
			failed_terminal: "Handler failed",
			interrupted: "Handler stopped",
		};

		return { text: text[event.state ?? ""] ?? "—" };
	}

	const state = event.deliveryState;
	const label = pluralize(attempts, "attempt");

	if (state === "delivered") {
		const failed = attempts - 1;

		return {
			text: label,
			emphasis: failed ? `${formatCount(failed)} failed` : undefined,
			segments: [
				{ value: failed, color: "danger", label: "Failed" },
				{ value: 1, color: "success", label: "Delivered" },
			],
			valueText: `1 of ${formatCount(attempts)} delivered`,
		};
	}

	if (state === "delivery_failed") {
		return {
			text: label,
			emphasis: attempts === 1 ? "failed" : "all failed",
			segments: [{ value: attempts, color: "danger", label: "Failed" }],
			valueText: `${formatCount(attempts)} of ${formatCount(attempts)} failed`,
		};
	}

	if (state === "running") {
		return {
			text: label,
			emphasis: attempts > 1 ? `${formatCount(attempts - 1)} failed` : undefined,
			segments: [
				{ value: attempts - 1, color: "danger", label: "Failed" },
				{ value: 1, color: "accent", label: "Sending" },
			],
			valueText: `${formatCount(attempts - 1)} of ${formatCount(attempts)} failed, 1 sending`,
		};
	}

	return { text: label };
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

export function processingSummary(detail: EventDetailData, versionOf: (id: string) => string | undefined): StageSummary | null {
	const latest = primaryExecutions(detail)[0];
	if (!latest) return null;

	const runs = detail.processingAttempts.filter((attempt) => attempt.execution_id === latest.id);
	const last = runs[0];
	const duration = last?.ended_at ? formatElapsed(new Date(last.ended_at).getTime() - new Date(last.started_at).getTime()) : "";
	const version = versionOf(latest.publication_id);
	const parts = [version, runs.length ? pluralize(runs.length, "run") : "", duration].filter(Boolean);

	return {
		status: latest.state,
		domain: "run",
		meta: parts.join(" · "),
		tone: resolveStatus("run", latest.state).color,
	};
}

export function outgoingSummary(detail: EventDetailData): StageSummary | null {
	const primary = detail.attempts.filter((attempt) => attempt.role !== "copy");
	const latest = primaryExecutions(detail)[0];

	if (detail.delivery) {
		const meta = `${formatCount(detail.delivery.delivered)} of ${pluralize(detail.delivery.targets, "target")} delivered`;

		return {
			status: detail.delivery.status,
			domain: "event",
			meta,
			tone: resolveStatus("event", detail.delivery.status).color,
		};
	}

	if (!primary.length) {
		if (!latest) return null;
		if (latest.state === "succeeded")
			return {
				status: "succeeded",
				domain: "event",
				meta: "Nothing to deliver",
				tone: "default",
			};

		return {
			status: "queued",
			domain: "event",
			meta: "Not sent yet",
			tone: "default",
		};
	}

	const newest = primary[0];
	const failed = primary.filter((attempt) => attempt.ended_at !== null && !(attempt.status_code && attempt.status_code >= 200 && attempt.status_code < 300)).length;
	const pending = newest.ended_at === null && newest.status_code === null && !newest.network_error;
	const delivered = Boolean(newest.status_code && newest.status_code >= 200 && newest.status_code < 300);
	const status = pending ? "pending" : delivered ? "delivered" : latest?.state === "retry_wait" ? "retry_wait" : "delivery_failed";
	const oldest = primary[primary.length - 1];
	const span = new Date(newest.started_at).getTime() - new Date(oldest.started_at).getTime();
	const parts = [pluralize(primary.length, "attempt"), failed ? `${formatCount(failed)} failed` : "", primary.length > 1 && span > 0 ? formatElapsed(span) : ""].filter(Boolean);

	return {
		status,
		domain: "event",
		meta: parts.join(" · "),
		tone: resolveStatus("event", status).color,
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

export function attemptResult(attempt: { status_code: number | null; network_error: string | null }) {
	return attempt.status_code ? `HTTP ${attempt.status_code}` : (attempt.network_error ?? "Pending");
}

/** A shell-safe test request for a route URL. */
export function curlCommand(url: string, method = "POST", contentType = "application/json", body = '{"test":true}') {
	const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

	return [`curl -X ${method} ${quote(url)}`, `  -H ${quote("content-type: " + contentType)}`, `  --data-binary ${quote(body)}`].join(" \\\n");
}
