import { readFile } from "node:fs/promises";
import type { ScriptUsage } from "../../../packages/contracts/src/usage.ts";

export type ProcessMeasurement = {
	readonly peakRssBytes: number;
	/** Take a last sample and stop. Call it while the process still runs; later calls return the same result. */
	finish(): Promise<ScriptUsage>;
};

/** Linux reports process CPU time in clock ticks; USER_HZ is 100 on every platform the executor runs on. */
const tickMs = 10;

/** CPU time (user and system) from `/proc/<pid>/stat`. The command name may contain spaces and brackets, so parse after it. */
export function cpuTimeMs(stat: string) {
	const fields = stat
		.slice(stat.lastIndexOf(")") + 1)
		.trim()
		.split(/\s+/);
	const ticks = Number(fields[11]) + Number(fields[12]);

	return Number.isFinite(ticks) ? ticks * tickMs : 0;
}

/** Sample a runtime every 10 ms: memory for the limit and the memory-time integral, CPU time as a running total. */
export function measureProcess(pid: number, onSample: (rssBytes: number) => void): ProcessMeasurement {
	const started = performance.now();
	let sampledAt = started;
	let rss = 0;
	let peak = 0;
	let cpuMs = 0;
	let byteMs = 0;
	let running: Promise<void> | undefined;
	let finished: Promise<ScriptUsage> | undefined;

	async function read() {
		try {
			const [status, stat] = await Promise.all([readFile(`/proc/${pid}/status`, "utf8"), readFile(`/proc/${pid}/stat`, "utf8")]);
			const now = performance.now();
			const next = Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 0) * 1024;
			byteMs += ((rss + next) / 2) * (now - sampledAt);
			sampledAt = now;
			rss = next;
			peak = Math.max(peak, next);
			cpuMs = Math.max(cpuMs, cpuTimeMs(stat));
			onSample(next);
		} catch {
			// The process is gone, or this platform has no /proc: keep what was measured so far.
		}
	}

	const sample = () => (running ??= read().finally(() => (running = undefined)));

	const timer = setInterval(sample, 10);

	return {
		get peakRssBytes() {
			return peak;
		},
		finish() {
			clearInterval(timer);

			return (finished ??= (async () => {
				await running;
				await sample();

				return { cpuMs, wallMs: Math.round(performance.now() - started), memoryMibMs: Math.round(byteMs / 1048576) };
			})());
		},
	};
}
