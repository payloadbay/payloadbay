import type { Pool, PoolClient } from "pg";
import { createHash, randomUUID } from "node:crypto";
import { recordEndpointUsage } from "./usage.ts";
import { transaction } from "./db.ts";
import { sendThroughCrane } from "./crane.ts";
import { appendChange } from "./changes.ts";
import { encryptPrivate, decryptPrivate } from "./private-crypto.ts";
import { isBlockedTarget, logBlockedTarget, targetFetch } from "./target-fetch.ts";
import { assertAuthority, settleExecution, type Authority } from "./execution-lease.ts";
import { AppError } from "../../contracts/src/errors.ts";
import type { DestinationTarget, SendInput, SendResult } from "../../script-sdk/src/lifecycle.ts";

function httpTarget(value: string) {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new AppError("invalid_target", 400, "Provide an HTTP or HTTPS destination");
	}

	if (!["http:", "https:"].includes(url.protocol)) throw new AppError("invalid_target", 400, "Provide an HTTP or HTTPS destination");

	return url.toString();
}

function canonical(value: unknown): string {
	if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
	if (value && typeof value === "object")
		return (
			"{" +
			Object.entries(value)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
				.join(",") +
			"}"
		);

	return JSON.stringify(value);
}

type Destination = {
	id: string;
	name: string;
	isDefault?: boolean;
	concurrency?: number;
	httpConfig: {
		url: string;
		method?: string;
		headers?: Record<string, string>;
		transport?: "crane";
	};
};

/** The request a delivery sends, stored encrypted until the delivery settles: script headers may carry secrets. */
type StoredRequest = {
	url: string;
	method: string;
	headers: Record<string, string>;
	bodyBase64: string;
	transport?: "crane";
	destinationId: string;
};

/** A delivery attempt either reached the receiver, was refused by it, or never got a usable answer. */
export function classifyStatus(status: number | undefined): "delivered" | "rejected" | "target_failure" {
	if (status === undefined) return "target_failure";
	if (status >= 200 && status < 300) return "delivered";
	if (status === 408 || status === 425 || status === 429 || status >= 500 || status < 200 || (status >= 300 && status < 400)) return "target_failure";

	return "rejected";
}

/** Wait before the next attempt: one second, doubling, at most a minute. */
export const retryDelayMs = (attempt: number) => Math.min(60000, 1000 * 2 ** Math.max(0, attempt - 1));

/** Queue the delivery job. `claim_deadline_at` lets recovery re-queue a delivery whose job was lost. */
async function enqueueDelivery(db: PoolClient, deliveryId: string, delayMs = 0) {
	await db.query("UPDATE payloadbay.managed_operation SET due_at=clock_timestamp()+$2::int*interval '1 millisecond',claim_deadline_at=clock_timestamp()+($2::int+30000)*interval '1 millisecond',updated_at=clock_timestamp() WHERE delivery_id=$1", [deliveryId, delayMs]);
	await db.query("SELECT payloadbay.enqueue('deliver',$1::json,clock_timestamp()+$2::int*interval '1 millisecond',NULL,0::smallint)", [JSON.stringify({ deliveryId }), delayMs]);
}

/**
 * Accept one send of a processing script. The request is stored as a queued delivery and the call returns at once with
 * the delivery's id; `runDelivery` sends it, retries it and finally decides the execution's outcome. The operation id
 * keeps a send idempotent across retries of the script: the same id with the same input returns the same delivery.
 */
export async function managedSend(pool: Pool, authority: Authority, target: DestinationTarget, input: SendInput, options: { encryptionKey?: string } = {}): Promise<SendResult> {
	if (typeof input.operationId !== "string" || !input.operationId || input.operationId.length > 128) throw new AppError("invalid_operation", 400, "Provide a stable operation identifier");
	if (typeof input.body !== "string" && !(input.body instanceof Uint8Array)) throw new AppError("invalid_body", 400, "Provide a string or binary request body");
	const body = Buffer.from(input.body);
	if (body.byteLength > 1048576) throw new AppError("body_too_large", 413, "Delivery body exceeds 1 MiB");
	if (input.orderingKey !== undefined && (typeof input.orderingKey !== "string" || !input.orderingKey || input.orderingKey.length > 200)) throw new AppError("invalid_ordering_key", 400, "Provide an ordering key of 1 to 200 characters");
	const orderingKey = input.orderingKey ?? null;
	if (!options.encryptionKey) throw new AppError("delivery_unavailable", 503, "Delivery is unavailable");
	const encryptionKey = options.encryptionKey;

	return transaction(pool, async (db) => {
		const execution = await assertAuthority(db, authority, true);
		const publication = (await db.query("SELECT destination_snapshot FROM payloadbay.publication WHERE id=$1", [execution.publication_id])).rows[0];
		if (typeof target !== "string") throw new AppError("invalid_target", 400, "Choose a configured destination");

		const entries = Object.values(publication.destination_snapshot) as Destination[];
		const destination = target === "default" ? (entries.find((d) => d.isDefault) ?? entries.find((d) => d.name === "default")) : entries.find((d) => d.id === target || d.name === target);
		if (!destination) throw new AppError("destination_unavailable", 409, "Destination is not in this publication");
		const url = httpTarget(destination.httpConfig.url);
		const method = input.method ?? destination.httpConfig.method ?? "POST";
		if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(method)) throw new AppError("invalid_method", 400, "Choose a supported HTTP method");
		if (["GET", "HEAD"].includes(method) && body.byteLength) throw new AppError("invalid_body", 400, "GET and HEAD requests cannot have a body");

		const headers = new Headers(destination.httpConfig.headers ?? {});
		for (const [key, value] of Object.entries(input.headers ?? {})) headers.set(key, value);
		const normalized = Object.fromEntries(headers);
		const digest = createHash("sha256")
			.update(
				canonical({
					url,
					method,
					headers: normalized,
					...(orderingKey === null ? {} : { orderingKey }),
				}),
			)
			.update(body)
			.digest("hex");
		const existing = (await db.query("SELECT delivery_id,input_digest,state,claim_deadline_at FROM payloadbay.managed_operation WHERE execution_id=$1 AND operation_id=$2 FOR UPDATE", [execution.id, input.operationId])).rows[0];
		if (existing && existing.input_digest !== digest) throw new AppError("operation_input_changed", 409, "Operation identifier was reused with different input");
		// A send recorded before deliveries were queued (no claim deadline) that did not succeed is sent again as a delivery.
		const legacy = existing && existing.claim_deadline_at === null && existing.state !== "succeeded";
		if (existing && !legacy) return { accepted: true, deliveryId: existing.delivery_id, reused: true };

		const projectId = (await db.query("SELECT project_id FROM payloadbay.endpoint WHERE id=$1", [execution.endpoint_id])).rows[0].project_id as string;
		const capacityKey =
			projectId +
			":" +
			createHash("sha256")
				.update("configured:" + destination.id)
				.digest("hex");
		const request: StoredRequest = {
			url,
			method,
			headers: normalized,
			bodyBase64: body.toString("base64"),
			destinationId: destination.id,
			...(destination.httpConfig.transport === "crane" ? { transport: "crane" as const } : {}),
		};
		const payload = encryptPrivate(request, encryptionKey);
		const stored = (
			await db.query(
				`INSERT INTO payloadbay.managed_operation(execution_id,operation_id,input_digest,destination_snapshot,generation,state,payload,capacity_key,max_attempts,endpoint_id,ordering_key)
 VALUES($1,$2,$3,$4,$5,'queued',$6,$7,$8,$9,$10)
 ON CONFLICT(execution_id,operation_id) DO UPDATE SET state='queued',payload=EXCLUDED.payload,capacity_key=EXCLUDED.capacity_key,generation=EXCLUDED.generation,attempts=0,result=NULL,final_reason=NULL,lease_owner=NULL,lease_expiry=NULL,
 endpoint_id=EXCLUDED.endpoint_id,ordering_key=EXCLUDED.ordering_key,created_at=clock_timestamp()
 RETURNING delivery_id`,
				[execution.id, input.operationId, digest, JSON.stringify(destination), authority.generation, payload, capacityKey, execution.max_attempts, execution.endpoint_id, orderingKey],
			)
		).rows[0];
		await enqueueDelivery(db, stored.delivery_id);

		return { accepted: true, deliveryId: stored.delivery_id };
	});
}

type ClaimedDelivery = {
	deliveryId: string;
	executionId: string;
	operationId: string;
	endpointId: string;
	attempt: number;
	maxAttempts: number;
	attemptId: string;
	orderingKey: string | null;
	/** Milliseconds until the route's time to live ends, or null when the route has none. */
	ttlRemainingMs: number | null;
	request: StoredRequest;
};

/** Same-key deliveries of a route go out one at a time: the next one is woken when the one before it settles. */
async function wakeNextInOrder(db: PoolClient, endpointId: string | null, orderingKey: string | null) {
	if (!endpointId || orderingKey === null) return;
	const next = (
		await db.query(
			`SELECT delivery_id,GREATEST(0,extract(epoch FROM (due_at-clock_timestamp()))*1000)::int AS wait_ms FROM payloadbay.managed_operation
 WHERE endpoint_id=$1 AND ordering_key=$2 AND state IN ('queued','sending','retry_wait') ORDER BY created_at,delivery_id LIMIT 1`,
			[endpointId, orderingKey],
		)
	).rows[0] as { delivery_id: string; wait_ms: number } | undefined;
	if (next) await enqueueDelivery(db, next.delivery_id, next.wait_ms);
}

/** A delivery older than its route's time to live is never sent; it settles as expired. */
async function expireDelivery(
	db: PoolClient,
	operation: {
		delivery_id: string;
		execution_id: string;
		endpoint_id: string | null;
		ordering_key: string | null;
	},
) {
	await db.query("UPDATE payloadbay.managed_operation SET state='expired',final_reason='expired',payload=NULL,lease_owner=NULL,lease_expiry=NULL,updated_at=clock_timestamp() WHERE delivery_id=$1", [operation.delivery_id]);
	await settleExecution(db, operation.execution_id);
	await wakeNextInOrder(db, operation.endpoint_id, operation.ordering_key);
	const scope = (await db.query("SELECT e.project_id FROM payloadbay.execution x JOIN payloadbay.endpoint e ON e.id=x.endpoint_id WHERE x.id=$1", [operation.execution_id])).rows[0];
	await appendChange(db, { scope: { type: "project", id: scope.project_id }, kind: "execution.changed", resourceId: operation.execution_id });
}

/** Take the delivery's lease if it is due and its destination has a free slot; otherwise leave it for a later job. */
async function claimDelivery(pool: Pool, deliveryId: string, owner: string, leaseMs: number, encryptionKey: string): Promise<ClaimedDelivery | null> {
	return transaction(pool, async (db) => {
		const operation = (
			await db.query(
				`SELECT o.*,x.endpoint_id AS execution_endpoint_id,ep.delivery_ttl_seconds,
 CASE WHEN ep.delivery_ttl_seconds IS NULL THEN NULL ELSE (extract(epoch FROM (e.received_at+make_interval(secs=>ep.delivery_ttl_seconds)-clock_timestamp()))*1000)::float8 END AS ttl_remaining_ms
 FROM payloadbay.managed_operation o JOIN payloadbay.execution x ON x.id=o.execution_id JOIN payloadbay.event e ON e.id=x.event_id JOIN payloadbay.endpoint ep ON ep.id=x.endpoint_id WHERE o.delivery_id=$1 FOR UPDATE OF o`,
				[deliveryId],
			)
		).rows[0];
		if (!operation || !["queued", "retry_wait"].includes(operation.state) || !operation.payload) return null;
		operation.endpoint_id = operation.execution_endpoint_id;
		if (operation.ttl_remaining_ms !== null && operation.ttl_remaining_ms <= 0) {
			await expireDelivery(db, operation);

			return null;
		}

		if ((await db.query("SELECT $1::timestamptz>clock_timestamp() AS later", [operation.due_at])).rows[0].later) return null;

		// Same key, same route: wait until every delivery sent before this one has settled. The one before wakes this one.
		if (operation.ordering_key !== null) {
			await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["delivery-order:" + operation.endpoint_id + ":" + operation.ordering_key]);
			const ahead = await db.query(
				`SELECT 1 FROM payloadbay.managed_operation WHERE endpoint_id=$1 AND ordering_key=$2 AND delivery_id<>$3 AND state IN ('queued','sending','retry_wait')
 AND (state='sending' OR (created_at,delivery_id)<($4::timestamptz,$3::uuid)) LIMIT 1`,
				[operation.endpoint_id, operation.ordering_key, deliveryId, operation.created_at],
			);
			if (ahead.rowCount) {
				// Recovery looks again only if the wake-up is lost.
				await db.query("UPDATE payloadbay.managed_operation SET claim_deadline_at=clock_timestamp()+interval '5 minutes' WHERE delivery_id=$1", [deliveryId]);

				return null;
			}
		}

		// A destination's concurrency setting bounds its parallel deliveries across every worker.
		const snapshot = operation.destination_snapshot as Destination;
		const current = (await db.query("SELECT d.concurrency FROM payloadbay.destination d JOIN payloadbay.endpoint e ON e.project_id=d.project_id WHERE d.id::text=$1 AND e.id=$2", [snapshot.id, operation.endpoint_id])).rows[0];
		const limit = current?.concurrency ?? snapshot.concurrency ?? 4;
		await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["destination-capacity:" + operation.capacity_key]);
		const occupied = (await db.query("SELECT count(*)::int AS n FROM payloadbay.managed_operation WHERE capacity_key=$1 AND state='sending' AND lease_expiry>clock_timestamp()", [operation.capacity_key])).rows[0].n;
		if (occupied >= limit) {
			await enqueueDelivery(db, deliveryId, 250);

			return null;
		}

		const attempt = operation.attempts + 1;
		const attemptId = randomUUID();
		await db.query("UPDATE payloadbay.managed_operation SET state='sending',attempts=$2,lease_owner=$3,lease_expiry=clock_timestamp()+$4::int*interval '1 millisecond',updated_at=clock_timestamp() WHERE delivery_id=$1", [deliveryId, attempt, owner, leaseMs]);
		await db.query("INSERT INTO payloadbay.delivery_attempt(id,execution_id,operation_id,execution_attempt,generation,capacity_key) VALUES($1,$2,$3,$4,$5,$6)", [attemptId, operation.execution_id, operation.operation_id, attempt, operation.generation, operation.capacity_key]);
		await recordEndpointUsage(db, operation.endpoint_id, "delivery.attempt.started", attemptId);

		return {
			deliveryId,
			executionId: operation.execution_id,
			operationId: operation.operation_id,
			endpointId: operation.endpoint_id,
			attempt,
			maxAttempts: operation.max_attempts,
			attemptId,
			orderingKey: operation.ordering_key,
			ttlRemainingMs: operation.ttl_remaining_ms === null ? null : Math.max(1, Math.floor(operation.ttl_remaining_ms)),
			request: decryptPrivate<StoredRequest>(operation.payload, encryptionKey),
		};
	});
}

/** Send one claimed request over HTTP or through the destination's Crane. A failure to reach the receiver is an outcome. */
async function transmit(pool: Pool, claimed: ClaimedDelivery, owner: string, options: { encryptionKey: string; timeoutMs: number; signal?: AbortSignal }) {
	const { request } = claimed;
	const body = Buffer.from(request.bodyBase64, "base64");
	let status: number | undefined;
	let networkError: string | undefined;
	let blocked = false;
	const chunks: Buffer[] = [];
	try {
		if (request.transport === "crane") {
			const reported = await sendThroughCrane(
				pool,
				{
					attemptId: claimed.attemptId,
					scope: { destinationId: request.destinationId },
					method: request.method,
					headers: request.headers,
					body,
					idempotencyKey: createHash("sha256")
						.update(claimed.executionId + ":" + claimed.operationId)
						.digest("hex"),
					fence: async (db) => {
						const live = await db.query("SELECT 1 FROM payloadbay.managed_operation WHERE delivery_id=$1 AND lease_owner=$2 AND state='sending' AND lease_expiry>clock_timestamp()", [claimed.deliveryId, owner]);
						if (!live.rowCount) throw new AppError("stale_delivery", 409, "Delivery lease is no longer active");
					},
				},
				// A Crane that has not picked the request up when the route's time to live ends must not get it later.
				{ ...options, timeoutMs: claimed.ttlRemainingMs === null ? options.timeoutMs : Math.min(options.timeoutMs, claimed.ttlRemainingMs) },
			);
			if ("networkError" in reported) networkError = "delivery_network_error";
			else {
				status = reported.status;
				chunks.push(Buffer.from(reported.bodyBase64, "base64"));
			}
		} else {
			const timeout = AbortSignal.timeout(options.timeoutMs);
			const response = await targetFetch(request.url, {
				method: request.method,
				headers: request.headers,
				body: ["GET", "HEAD"].includes(request.method) ? undefined : body,
				signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
			});
			status = response.status;
			let size = 0;
			if (response.body)
				for await (const chunk of response.body) {
					size += chunk.byteLength;
					if (size > 1048576) throw Error("response_limit");
					chunks.push(Buffer.from(chunk));
				}
		}
	} catch (failure) {
		if (isBlockedTarget(failure)) {
			blocked = true;
			logBlockedTarget(request.url);
		}

		networkError = "delivery_network_error";
	}

	return {
		status,
		networkError,
		blocked,
		response: Buffer.concat(chunks),
	};
}

/**
 * Run one delivery job: claim the delivery, send it, record the attempt and decide what comes next. A `2xx` delivers;
 * another `4xx` than 408, 425 and 429 fails for good; anything else is retried with backoff until the attempt limit.
 * The last delivery of an execution to settle finishes that execution.
 */
export async function runDelivery(pool: Pool, deliveryId: string, options: { encryptionKey: string; timeoutMs?: number; signal?: AbortSignal }) {
	const owner = "delivery-" + randomUUID();
	const timeoutMs = Math.min(options.timeoutMs ?? 10000, 60000);
	const claimed = await claimDelivery(pool, deliveryId, owner, timeoutMs + 30000, options.encryptionKey);
	if (!claimed) return null;
	const started = performance.now();
	const sent = await transmit(pool, claimed, owner, { encryptionKey: options.encryptionKey, timeoutMs, signal: options.signal });
	const outcome = classifyStatus(sent.networkError ? undefined : sent.status);
	const ok = outcome === "delivered";

	return transaction(pool, async (db) => {
		await db.query("UPDATE payloadbay.delivery_attempt SET ended_at=clock_timestamp(),status_code=$2,network_error=$3,response_digest=$4,response_body=$5,duration_ms=$6 WHERE id=$1", [claimed.attemptId, sent.status ?? null, sent.networkError ?? null, createHash("sha256").update(sent.response).digest("hex"), sent.response.subarray(0, 65536), Math.round(performance.now() - started)]);
		const live = (await db.query("SELECT 1 FROM payloadbay.managed_operation WHERE delivery_id=$1 AND lease_owner=$2 AND state='sending' FOR UPDATE", [deliveryId, owner])).rowCount;
		// Recovery took the delivery over after the lease ran out; the attempt stays recorded, the decision is its.
		if (!live) return null;
		const result = JSON.stringify({
			ok,
			attemptId: claimed.attemptId,
			status: sent.status ?? null,
			networkError: sent.networkError ?? null,
		});
		const exhausted = claimed.attempt >= claimed.maxAttempts;
		const finalReason = ok ? null : outcome === "rejected" ? "target_rejected_" + sent.status : sent.blocked ? "target_unavailable" : exhausted ? "attempts_exhausted" : null;
		const state = ok ? "succeeded" : finalReason ? "failed" : "retry_wait";
		await db.query(
			`UPDATE payloadbay.managed_operation SET state=$2,result=$3::jsonb,successful_attempt_id=$4,final_reason=$5,lease_owner=NULL,lease_expiry=NULL,updated_at=clock_timestamp(),
 payload=CASE WHEN $2='retry_wait' THEN payload END WHERE delivery_id=$1`,
			[deliveryId, state, result, ok ? claimed.attemptId : null, finalReason],
		);
		if (state === "retry_wait") await enqueueDelivery(db, deliveryId, retryDelayMs(claimed.attempt));
		else {
			await settleExecution(db, claimed.executionId);
			await wakeNextInOrder(db, claimed.endpointId, claimed.orderingKey);
		}

		const scope = (await db.query("SELECT project_id FROM payloadbay.endpoint WHERE id=$1", [claimed.endpointId])).rows[0];
		await appendChange(db, { scope: { type: "project", id: scope.project_id }, kind: "execution.changed", resourceId: claimed.executionId });

		return { state, attemptId: claimed.attemptId, status: sent.status ?? null };
	});
}

/**
 * Recovery for deliveries: a lease that ran out (a worker died mid-send) counts as a failed attempt and is retried or
 * failed; a queued delivery whose job was lost is queued again. At-least-once: the receiver may see a send twice.
 */
export async function recoverDeliveries(pool: Pool) {
	return transaction(pool, async (db) => {
		const expired = (
			await db.query(
				`UPDATE payloadbay.managed_operation SET state=CASE WHEN attempts>=max_attempts THEN 'failed' ELSE 'retry_wait' END,final_reason=CASE WHEN attempts>=max_attempts THEN 'attempts_exhausted' END,
 payload=CASE WHEN attempts>=max_attempts THEN NULL ELSE payload END,lease_owner=NULL,lease_expiry=NULL,updated_at=clock_timestamp()
 WHERE delivery_id IN (SELECT delivery_id FROM payloadbay.managed_operation WHERE state='sending' AND lease_expiry IS NOT NULL AND lease_expiry<=clock_timestamp() ORDER BY lease_expiry LIMIT 100 FOR UPDATE SKIP LOCKED)
 RETURNING delivery_id,execution_id,operation_id,state,attempts,endpoint_id,ordering_key`,
			)
		).rows as {
			delivery_id: string;
			execution_id: string;
			operation_id: string;
			state: string;
			attempts: number;
			endpoint_id: string | null;
			ordering_key: string | null;
		}[];
		for (const row of expired) {
			await db.query("UPDATE payloadbay.delivery_attempt SET ended_at=clock_timestamp(),network_error='delivery_interrupted' WHERE execution_id=$1 AND operation_id=$2 AND ended_at IS NULL", [row.execution_id, row.operation_id]);
			if (row.state === "retry_wait") await enqueueDelivery(db, row.delivery_id, retryDelayMs(row.attempts));
			else {
				await settleExecution(db, row.execution_id);
				await wakeNextInOrder(db, row.endpoint_id, row.ordering_key);
			}
		}

		const lost = (await db.query("SELECT delivery_id,GREATEST(0,extract(epoch FROM (due_at-clock_timestamp()))*1000)::int AS wait_ms FROM payloadbay.managed_operation WHERE state IN ('queued','retry_wait') AND claim_deadline_at<=clock_timestamp() ORDER BY claim_deadline_at LIMIT 100 FOR UPDATE SKIP LOCKED")).rows as { delivery_id: string; wait_ms: number }[];
		for (const row of lost) await enqueueDelivery(db, row.delivery_id, row.wait_ms);

		return expired.length + lost.length;
	});
}
