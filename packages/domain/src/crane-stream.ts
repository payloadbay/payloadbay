import type { Pool } from "pg";
import { transaction } from "./db.ts";
import { accessKeys, accessParameter, authenticate, claimForScope, craneHeartbeatMs, recordPresence, type CraneAccess } from "./crane.ts";
import { subscribe } from "./notifications-hub.ts";

/** At most this many requests of one scope are out with Cranes and not yet acknowledged; more wait until some settle. */
export const craneInFlightCeiling = 256;

const encoder = new TextEncoder();

const line = (value: unknown) => encoder.encode(JSON.stringify(value) + "\n");

/**
 * The permanent outbound tunnel of one Crane: a streamed response of NDJSON lines. It opens with `hello`, carries every
 * waiting request of the Crane's scope as an `http` line the moment it is queued (oldest first, so a reconnecting Crane
 * gets its backlog in order), and a `ping` each heartbeat. Results come back over the separate acknowledgement route.
 * The credential is checked before the stream opens and again every heartbeat; a revoked one ends the stream. A
 * project credential serves every Crane target bound to it: the stream listens on `t:<targetId>` for each, the
 * in-flight ceiling covers all of them together, and a binding added or removed applies from the next heartbeat.
 */
export async function openCraneStream(pool: Pool, token: string, encryptionKey: string, signal?: AbortSignal) {
	let access: CraneAccess = await transaction(pool, async (db) => {
		const authorized = await authenticate(db, token);
		await recordPresence(db, authorized);

		return authorized;
	});
	let closed = false;
	let pumping = false;
	let again = false;
	let heartbeat: ReturnType<typeof setInterval> | undefined;
	/** One subscription per notification key the stream currently listens on. */
	const subscriptions = new Map<string, () => void>();
	let controller!: ReadableStreamDefaultController<Uint8Array>;

	const close = (error?: unknown) => {
		if (closed) return;
		closed = true;
		clearInterval(heartbeat);
		for (const unsubscribe of subscriptions.values()) unsubscribe();
		subscriptions.clear();
		signal?.removeEventListener("abort", onAbort);
		try {
			if (error) controller.error(error);
			else controller.close();
		} catch {}
	};

	const onAbort = () => close();

	/** Hand out everything that is waiting, up to the ceiling. Wake-ups during a run make it run once more. */
	const pump = async () => {
		if (pumping) {
			again = true;

			return;
		}

		pumping = true;
		try {
			do {
				again = false;
				while (!closed) {
					const sent = await transaction(pool, async (db) => {
						const out = (await db.query(`SELECT count(*)::int AS n FROM payloadbay.runner_delivery WHERE target_id=ANY($1::uuid[]) AND lease_digest IS NOT NULL AND result IS NULL AND payload IS NOT NULL AND expires_at>clock_timestamp()`, [accessParameter(access)])).rows[0].n as number;
						const room = Math.min(32, craneInFlightCeiling - out);
						if (room <= 0) return 0;
						const envelopes = await claimForScope(db, access, encryptionKey, room);
						// Write inside the transaction: if the stream is gone the claim rolls back and the requests stay waiting.
						if (closed) throw Error("stream closed");
						for (const envelope of envelopes) controller.enqueue(line({ type: "http", ...envelope }));

						return envelopes.length === room ? room : 0;
					});
					if (!sent) break;
				}
			} while (again && !closed);
		} catch (error) {
			if (!closed) {
				console.error("Crane stream failed", error instanceof Error ? error.message : error);
				close();
			}
		} finally {
			pumping = false;
		}
	};

	/** Listen on exactly the keys of the current access; a key that is new also gets a pump, since work may already wait there. */
	const listen = async () => {
		const wanted = new Set(accessKeys(access));
		for (const [key, unsubscribe] of subscriptions) {
			if (wanted.has(key)) continue;
			unsubscribe();
			subscriptions.delete(key);
		}

		let added = false;
		for (const key of wanted) {
			if (subscriptions.has(key) || closed) continue;
			const unsubscribe = await subscribe(pool, "payloadbay_crane", key, () => void pump());
			if (closed) unsubscribe();
			else subscriptions.set(key, unsubscribe);
			added = true;
		}

		return added;
	};

	const beat = async () => {
		try {
			access = await transaction(pool, async (db) => {
				const authorized = await authenticate(db, token);
				await recordPresence(db, authorized);

				return authorized;
			});
			if (await listen()) void pump();
			if (!closed) controller.enqueue(line({ type: "ping" }));
		} catch {
			// A revoked credential, lost permission or an unreachable database ends the tunnel; the Crane reconnects.
			close();
		}
	};

	return new ReadableStream<Uint8Array>({
		async start(streamController) {
			controller = streamController;
			signal?.addEventListener("abort", onAbort);
			controller.enqueue(line({ type: "hello", heartbeatMs: craneHeartbeatMs }));
			await listen();
			// A tunnel closed while it was still subscribing must not start a heartbeat nobody clears.
			if (closed) return;
			heartbeat = setInterval(() => void beat(), craneHeartbeatMs);
			void pump();
		},
		cancel() {
			close();
		},
	});
}
