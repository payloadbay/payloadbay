import type { Pool } from "pg";
import { probeDueTargets } from "@payloadbay/domain/forwarding";

/** Health checks are leased in PostgreSQL; this loop only offers due targets, so several workers can run it. */
export function startTargetProber(pool: Pool, encryptionKey: string, options: { intervalMs?: number } = {}) {
	const interval = options.intervalMs ?? 1000;
	if (!Number.isInteger(interval) || interval < 20) throw Error("Invalid target prober interval");
	const abort = new AbortController();
	let stopped = false;
	let active: Promise<unknown> | undefined;

	const tick = () => {
		if (stopped || active) return;
		active = probeDueTargets(pool, encryptionKey, { signal: abort.signal })
			.catch(() => console.error("Target prober database unavailable"))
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
			abort.abort();
			await active;
		},
	};
}
