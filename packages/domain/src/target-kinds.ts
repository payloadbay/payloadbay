import type { Pool } from "pg";
import { createHash } from "node:crypto";
import { AppError } from "../../contracts/src/errors.ts";
import { decryptPrivate } from "./private-crypto.ts";
import { assertAuthority, type Authority } from "./execution-lease.ts";
import { deliveryErrorCode, isBlockedTarget, logBlockedTarget, targetFetch } from "./target-fetch.ts";
import { cranePresenceSeconds, sendThroughCrane } from "./crane.ts";

/**
 * A target kind is how one stored request reaches one target and how that target's health is decided. Forwarding
 * walks a group's targets in priority order and knows nothing else about a kind, so a new kind (or a route mode that
 * delivers to several targets) only needs an entry in `targetKinds` and a health rule in `healthSql`.
 */
export type TargetKindName = "http" | "crane";

export type TargetRecord = {
	id: string;
	name: string;
	kind: TargetKindName;
	delivery_url: string | null;
	delivery_headers: Buffer | null;
	delivery_timeout_ms: number;
	health_interval_seconds: number;
	healthy: boolean;
};

export type DeliveryRequest = {
	attemptId: string;
	authority: Authority;
	operationId: string;
	method: string;
	headers: Headers;
	body: Buffer<ArrayBuffer>;
	encryptionKey: string;
	/** Milliseconds until the route's time to live ends, or null when the route has none. */
	ttlRemainingMs: number | null;
	signal?: AbortSignal;
};

/**
 * What came back from a target, whichever way it travelled. A `status` means the target answered; a `networkError`
 * means the exchange did not complete (it can accompany a status when the response body broke off).
 */
export type DeliveryOutcome = {
	status?: number;
	networkError?: string;
	response: Buffer;
	/** The address policy refused the target. Never stored; it only stops retries. */ blocked?: true;
};

export type TargetKind = {
	/** Send the request. Failures to reach the target are an outcome, not an exception. */
	deliver(pool: Pool, target: TargetRecord, request: DeliveryRequest): Promise<DeliveryOutcome>;
	/** The target failed an attempt: take it out of rotation until it can prove itself again. */
	failed(pool: Pool, target: TargetRecord, status: number | undefined, error: string): Promise<void>;
	/** The target accepted an event. */
	succeeded(pool: Pool, target: TargetRecord): Promise<void>;
};

/**
 * SQL boolean for "this target may receive events now", for a `payloadbay.target` row aliased `alias`.
 *
 * An HTTP target is healthy when its last probe passed. A Crane target is healthy while its Crane is connected
 * (it polled within the presence window, or holds an unfinished lease) and the last delivery to it did not fail
 * within the hold period.
 */
export const healthSql = (alias = "t") =>
	`(CASE WHEN ${alias}.kind='crane' THEN
 ((COALESCE(${alias}.runner_seen_at>clock_timestamp()-interval '${cranePresenceSeconds} seconds',false) OR EXISTS(SELECT 1 FROM payloadbay.runner_delivery d WHERE d.target_id=${alias}.id AND d.lease_digest IS NOT NULL AND d.payload IS NOT NULL AND d.expires_at>clock_timestamp()))
 AND (${alias}.runner_hold_until IS NULL OR ${alias}.runner_hold_until<=clock_timestamp()))
 ELSE ${alias}.healthy END)`;

/** Why a Crane target is not healthy, or null. HTTP targets report their own probe error. */
export const craneStateSql = (alias = "t") =>
	`(CASE WHEN ${alias}.kind<>'crane' THEN NULL WHEN ${alias}.runner_seen_at IS NULL THEN 'never_connected'
 WHEN ${alias}.runner_hold_until>clock_timestamp() THEN 'delivery_failed'
 WHEN NOT ${healthSql(alias)} THEN 'disconnected' ELSE 'connected' END)`;

const http: TargetKind = {
	async deliver(_pool, target, request) {
		const chunks: Buffer[] = [];
		let status: number | undefined;
		const timeout = AbortSignal.timeout(target.delivery_timeout_ms);
		try {
			const response = await targetFetch(target.delivery_url!, {
				method: request.method,
				headers: request.headers,
				body: request.body,
				signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout,
			});
			status = response.status;
			let size = 0;
			if (response.body)
				for await (const chunk of response.body) {
					size += chunk.byteLength;
					if (size > 1048576) break;
					chunks.push(Buffer.from(chunk));
				}
		} catch (failure) {
			const blocked = isBlockedTarget(failure);
			if (blocked) logBlockedTarget(target.delivery_url);

			return {
				status,
				networkError: request.signal?.aborted ? "delivery_aborted" : blocked ? "delivery_network_error" : deliveryErrorCode(failure, timeout.aborted),
				response: Buffer.concat(chunks),
				...(blocked ? { blocked: true as const } : {}),
			};
		}

		return { status, response: Buffer.concat(chunks) };
	},

	async failed(pool, target, status, error) {
		await pool.query(
			`UPDATE payloadbay.target SET healthy=false,last_status=$2,last_error=$3,consecutive_failures=consecutive_failures+1,
 health_changed_at=CASE WHEN healthy THEN clock_timestamp() ELSE health_changed_at END,
 next_check_at=LEAST(next_check_at,clock_timestamp()+health_interval_seconds*interval '1 second') WHERE id=$1`,
			[target.id, status ?? null, error],
		);
	},

	async succeeded() {},
};

const crane: TargetKind = {
	async deliver(pool, target, request) {
		try {
			const reported = await sendThroughCrane(
				pool,
				{
					attemptId: request.attemptId,
					scope: { targetId: target.id },
					fence: (db) => assertAuthority(db, request.authority, true),
					method: request.method,
					headers: Object.fromEntries(request.headers),
					body: request.body,
					// One key for every attempt of this execution, so the receiver can recognize a redelivery.
					idempotencyKey: createHash("sha256")
						.update("forward:" + request.authority.executionId)
						.digest("hex"),
				},
				{
					encryptionKey: request.encryptionKey,
					timeoutMs: target.delivery_timeout_ms,
					// A Crane that has not picked the request up when the route's time to live ends must not get it later.
					pickupMs: request.ttlRemainingMs,
					signal: request.signal,
				},
			);
			if ("networkError" in reported) return { networkError: "crane_local_delivery_failed", response: Buffer.alloc(0) };

			// Only the status counts. A Crane target's response is never kept, so a target URL cannot be used to read a private service.
			return { status: reported.status, response: Buffer.alloc(0) };
		} catch (error) {
			if (request.signal?.aborted) return { networkError: "delivery_aborted", response: Buffer.alloc(0) };
			if (error instanceof AppError) return { networkError: error.code, response: Buffer.alloc(0) };
			throw error;
		}
	},

	async failed(pool, target, status, error) {
		// Hold the target out of rotation for its check interval, even if the Crane keeps polling; it rejoins afterwards.
		await pool.query(
			`UPDATE payloadbay.target SET last_status=$2,last_error=$3,consecutive_failures=consecutive_failures+1,
 health_changed_at=clock_timestamp(),runner_hold_until=clock_timestamp()+health_interval_seconds*interval '1 second' WHERE id=$1`,
			[target.id, status ?? null, error],
		);
	},

	async succeeded(pool, target) {
		await pool.query("UPDATE payloadbay.target SET last_status=NULL,last_error=NULL,consecutive_failures=0,runner_hold_until=NULL WHERE id=$1 AND (consecutive_failures>0 OR runner_hold_until IS NOT NULL)", [target.id]);
	},
};

export const targetKinds: Record<TargetKindName, TargetKind> = { http, crane };

/** Decrypt a target's stored delivery headers, if it has any. */
export function storedDeliveryHeaders(target: Pick<TargetRecord, "delivery_headers">, encryptionKey: string) {
	return target.delivery_headers ? decryptPrivate<Record<string, string>>(target.delivery_headers, encryptionKey) : null;
}
