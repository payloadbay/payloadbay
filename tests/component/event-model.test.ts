import { test } from "node:test";
import assert from "node:assert/strict";
import { attemptHint, attemptResult, deliverySummary, eventStatus, extensionFor, networkErrorLabel, nextTryText, type EventSummary } from "@components/events/event-model";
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
