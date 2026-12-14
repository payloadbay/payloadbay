import { test } from "node:test";
import assert from "node:assert/strict";
import { attemptHint, attemptResult, attentionStage, deliverySummary, detailStatus, eventStatus, extensionFor, failureReasonLabel, ingressSummary, networkErrorLabel, nextTryText, outgoingSummary, processingSummary, type EventDetailData, type EventSummary } from "@components/events/event-model";
import { httpStatusOf, resolveStatus } from "@lib/status";

const event = (patch: Partial<EventSummary>): EventSummary =>
	({
		id: "00000000-0000-4000-8000-000000000001",
		endpointId: "route",
		projectId: "project",
		endpointName: "Orders",
		publicationId: "publication",
		receivedAt: "2026-12-14T10:00:00.000Z",
		bodyBytes: 10,
		state: "succeeded",
		deliveryState: null,
		ingressOutcome: "accept",
		method: "POST",
		responseStatus: 202,
		deliveryAttempts: 0,
		...patch,
	}) as EventSummary;

test("the server status wins, and the fallback tells held, waiting and retrying apart", () => {
	assert.equal(eventStatus(event({ status: "delivered", state: "retry_wait" })), "delivered");
	assert.equal(eventStatus(event({ state: "queued", routePaused: true })), "held");
	assert.equal(eventStatus(event({ state: "retry_wait", waitingForTarget: true })), "waiting");
	assert.equal(eventStatus(event({ state: "retry_wait", deliveryState: "delivery_failed" })), "retry_wait");
	assert.equal(eventStatus(event({ ingressOutcome: "reject" })), "reject");
	assert.equal(resolveStatus("event", "retry_wait").label, "Retrying");
	assert.equal(resolveStatus("event", "held").label, "Held");
	assert.equal(resolveStatus("event", "waiting").label, "Waiting for a target");
});

test("the delivery summary counts failures from the server, not from the last result", () => {
	// A replayed event: three failed attempts in run 1, then one delivered in run 2.
	const replayed = deliverySummary(
		event({
			status: "delivered",
			deliveryState: "delivered",
			deliveryAttempts: 4,
			failedAttempts: 3,
			deliveredAttempts: 1,
			runs: 2,
		}),
	);
	assert.equal(replayed.text, "Run 2 · 4 attempts");
	assert.equal(replayed.emphasis, "3 failed before");
	assert.equal(replayed.valueText, "1 of 4 delivered, 3 failed");

	const now = Date.parse("2026-12-14T10:00:00.000Z");
	const retrying = deliverySummary(
		event({
			status: "retry_wait",
			state: "retry_wait",
			deliveryState: "delivery_failed",
			deliveryAttempts: 2,
			failedAttempts: 2,
			deliveredAttempts: 0,
			nextAttemptAt: "2026-12-14T10:00:30.000Z",
		}),
		now,
	);
	assert.equal(retrying.tone, "warning");
	assert.match(retrying.emphasis ?? "", /^2 failed so far · next try in/);

	assert.equal(deliverySummary(event({ status: "held", state: "queued" })).text, "Route paused · nothing sent yet");
	assert.match(deliverySummary(event({ status: "waiting", state: "retry_wait", nextAttemptAt: "2026-12-14T10:00:00.500Z" }), now).text, /^No target can take it yet · next try in a moment$/);
});

test("delivery errors read as plain words with a next step", () => {
	assert.equal(attemptResult({ status_code: null, network_error: "delivery_connection_refused" }), "Connection refused");
	assert.equal(attemptResult({ status_code: 503, network_error: null }), "HTTP 503");
	assert.equal(networkErrorLabel("delivery_something_new"), "Something new");
	assert.match(attemptHint({ status_code: null, network_error: "delivery_dns_failed" }, "Primary app"), /URL of Primary app/);
	assert.match(attemptHint({ status_code: 500, network_error: null }, "Primary app"), /^Primary app answered with a server error/);
	assert.deepEqual(httpStatusOf(503, null), { key: "server", label: "HTTP 503" });
	assert.equal(httpStatusOf(null, "delivery_timeout").label, "No response");
});

test("small helpers: next try text and body file extensions", () => {
	assert.equal(nextTryText(null), "");
	assert.equal(extensionFor("application/json; charset=utf-8"), "json");
	assert.equal(extensionFor("application/xml"), "xml");
	assert.equal(extensionFor(null), "txt");
});

/** A forwarded event whose only run ended failed: given up in delivery when `deliveryFailure` is set, otherwise in its script. */
const failedDetail = (patch: { scripted: boolean; deliveryFailure: string | null; replayed?: boolean }): EventDetailData => ({
	id: "event",
	endpointId: "route",
	projectId: "project",
	endpointName: "Orders",
	publicationId: "publication",
	receivedAt: "2026-12-13T10:00:00.000Z",
	ingressOutcome: "accept",
	method: "POST",
	responseStatus: 202,
	contentType: "application/json",
	bodyBytes: 10,
	executions: [
		{
			id: "run-2",
			role: "primary",
			state: "failed_terminal",
			attempt_number: 1,
			publication_id: "publication",
			created_at: "2026-12-14T10:00:00.000Z",
			replay_of_id: "run-1",
			delivery_failure: patch.deliveryFailure,
		},
		...(patch.replayed
			? [
					{
						id: "run-1",
						role: "primary" as const,
						state: "succeeded",
						attempt_number: 1,
						publication_id: "publication",
						created_at: "2026-12-13T10:00:00.000Z",
					},
				]
			: []),
	],
	processingAttempts: [
		{
			execution_id: "run-2",
			attempt_number: 1,
			state: "failed_terminal",
			started_at: "2026-12-14T10:00:00.000Z",
			ended_at: "2026-12-14T10:00:01.000Z",
			result: { kind: "fail", reason: patch.deliveryFailure ?? "Script threw" },
		},
	],
	attempts: patch.replayed
		? [
				{
					id: "attempt-1",
					execution_id: "run-1",
					operation_id: "primary",
					status_code: 204,
					network_error: null,
					started_at: "2026-12-13T10:00:00.000Z",
					ended_at: "2026-12-13T10:00:01.000Z",
					duration_ms: 10,
				},
			]
		: [],
	processingScripted: patch.scripted,
	destination: { id: "group", name: "Billing" },
});

const summaries = (detail: EventDetailData) => ({ ingress: ingressSummary(detail), processing: processingSummary(detail, () => "v1"), outgoing: outgoingSummary(detail) });

test("a run given up in delivery fails in Outgoing with a readable reason, and the detail opens there", () => {
	// No script: processing only passed the request through, so it isn't marked failed.
	const plain = failedDetail({ scripted: false, deliveryFailure: "delivery_time_limit" });
	assert.equal(processingSummary(plain, () => "v1")?.status, "passed");
	assert.deepEqual(outgoingSummary(plain), {
		status: "delivery_failed",
		domain: "event",
		meta: "Gave up: no target could take it in time",
		tone: "danger",
	});
	assert.equal(detailStatus(plain), "delivery_failed");
	assert.equal(attentionStage(plain, summaries(plain)), "outgoing");

	// With a script that finished, the script stays Completed.
	const scripted = failedDetail({ scripted: true, deliveryFailure: "expired" });
	assert.equal(processingSummary(scripted, () => "v1")?.status, "succeeded");
	assert.equal(outgoingSummary(scripted)?.meta, "Expired: the route's time to live ended");

	// A replay that failed at once no longer reads as queued.
	const replay = failedDetail({ scripted: false, deliveryFailure: "delivery_time_limit", replayed: true });
	assert.equal(outgoingSummary(replay)?.status, "delivery_failed");

	// A script that failed stops before delivery: Processing fails and Outgoing isn't reached.
	const broken = failedDetail({ scripted: true, deliveryFailure: null });
	assert.equal(processingSummary(broken, () => "v1")?.status, "failed_terminal");
	assert.equal(outgoingSummary(broken), null);
	assert.equal(attentionStage(broken, summaries(broken)), "processing");

	assert.equal(failureReasonLabel("target_rejected_404"), "Refused with HTTP 404");
	assert.equal(failureReasonLabel("some_new_code"), "Some new code");
});

test("an event given up in delivery before any attempt lists as a delivery failure with its reason", () => {
	const summary = deliverySummary(event({ status: "delivery_failed", state: "failed_terminal", deliveryFailure: "delivery_time_limit" }));
	assert.equal(summary.text, "Nothing sent");
	assert.equal(summary.emphasis, "Gave up: no target could take it in time");
	assert.equal(summary.tone, "danger");
	assert.equal(resolveStatus("event", "delivery_failed").label, "Failed");
});

/** Answers API reads from a path table, so helpers that read several resources can be tested without a server. */
async function withApi(routes: Record<string, unknown>, run: () => Promise<void>) {
	const original = globalThis.fetch;
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const path = String(input).replace(/^\/api\/v1/, "");
		if (!(path in routes)) return new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), { status: 404, headers: { "content-type": "application/json" } });

		return new Response(JSON.stringify(routes[path]), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	try {
		await run();
	} finally {
		globalThis.fetch = original;
	}
}

test("bulk replay asks only what applies: versions where a route has several, targets where rules exist", async () => {
	const { replayChoices } = await import("@components/events/event-replay");
	await withApi(
		{
			"/endpoints/plain/publications": [{ id: "p1" }],
			"/endpoints/plain": { forwardGroupId: "group-plain" },
			"/target-groups/group-plain": { routingRules: [], defaultAction: null },
			"/endpoints/scripted/publications": [{ id: "p2" }, { id: "p1" }],
			"/endpoints/scripted": { forwardGroupId: "group-rules" },
			"/target-groups/group-rules": { routingRules: [{ name: "Orders" }], defaultAction: null },
		},
		async () => {
			assert.deepEqual(await replayChoices(["plain"]), { versions: false, rules: false });
			assert.deepEqual(await replayChoices(["plain", "scripted"]), { versions: true, rules: true });
			// Unknown routes, or routes that can't be read, keep both choices.
			assert.deepEqual(await replayChoices(["unknown"]), { versions: true, rules: true });
			assert.deepEqual(await replayChoices(["missing"]), { versions: true, rules: true });
		},
	);
});

test("a Crane test event is refused up front while no Crane serves the destination", async () => {
	const { craneConnected } = await import("@components/crane/crane-routes");

	const crane = (state: string, enabled = true) => ({
		id: state,
		name: state,
		kind: "crane",
		enabled,
		crane: { state },
	});

	await withApi(
		{
			"/target-groups/waiting": { targets: [crane("never_connected")] },
			"/target-groups/served": { targets: [crane("never_connected"), crane("connected")] },
			"/target-groups/http": {
				targets: [
					{
						id: "h",
						name: "h",
						kind: "http",
						enabled: true,
					},
				],
			},
		},
		async () => {
			assert.equal(await craneConnected("waiting"), false);
			assert.equal(await craneConnected("served"), true);
			assert.equal(await craneConnected("http"), true);
			assert.equal(await craneConnected("missing"), null);
		},
	);
});
