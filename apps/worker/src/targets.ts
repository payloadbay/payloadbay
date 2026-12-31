import type { Pool } from "pg";
import { claimDueProbes, wakeWaitingExecutions } from "@payloadbay/domain/forwarding";

/** Health checks are leased in PostgreSQL; this loop only offers due targets, so several workers can run it. */
export function startTargetProber(pool: Pool, encryptionKey: string, options: { intervalMs?: number } = {}) {
	const interval = options.intervalMs ?? 1000;
	if (!Number.isInteger(interval) || interval < 20) throw Error("Invalid target prober interval");
	const abort = new AbortController();
	let stopped = false;
	let claiming = false;
	const active = new Set<Promise<unknown>>();

	const track = (work: Promise<unknown>) => {
		const tracked = work
			.catch(() => console.error("Target prober database unavailable"))
			.finally(() => {
				active.delete(tracked);
			});
		active.add(tracked);

		return tracked;
	};

	// Checks that still wait for an answer do not hold up the next ones.
	const tick = () => {
		if (stopped || claiming) return;
		claiming = true;
		void track(
			claimDueProbes(pool, encryptionKey, { signal: abort.signal })
				.then(({ finished }) => void track(finished))
				.finally(() => {
					claiming = false;
				}),
		);
	};

	const timer = setInterval(tick, interval);
	timer.unref();
	tick();

	return {
		async stop() {
			stopped = true;
			clearInterval(timer);
			abort.abort();
			while (active.size) await Promise.all(active);
		},
	};
}

/**
 * Wake parked deliveries once a target they may use is healthy again. It looks every `intervalMs` and keeps going
 * while full batches come back, so a large backlog drains in batches rather than in one transaction.
 */
export function startWaitingWaker(pool: Pool, options: { intervalMs?: number; limit?: number } = {}) {
	const interval = options.intervalMs ?? 1000;
	if (!Number.isInteger(interval) || interval < 20) throw Error("Invalid waiting waker interval");
	const limit = options.limit ?? 100;
	let stopped = false;
	let active: Promise<unknown> | undefined;

	const drain = async () => {
		while (!stopped && (await wakeWaitingExecutions(pool, { limit })) === limit);
	};

	const tick = () => {
		if (stopped || active) return;
		active = drain()
			.catch(() => console.error("Waiting waker database unavailable"))
			.finally(() => {
				active = undefined;
			});
	};

	const timer = setInterval(tick, interval);
	timer.unref();
	tick();

	return {
		async stop() {
			stopped = true;
			clearInterval(timer);
			await active;
		},
	};
}
