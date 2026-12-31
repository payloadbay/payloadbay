import type { Pool } from "pg";
import type { RunnerOptions, Task } from "graphile-worker";
import { nextOrganizationFlags } from "@payloadbay/domain/organization-scheduling";

/** Parallel deliveries and forwarding executions per worker process; neither runs a script. */
export function deliveryConcurrency(env: Record<string, string | undefined> = process.env) {
	const value = Number(env.PAYLOADBAY_DELIVERY_CONCURRENCY ?? 16);

	return Number.isInteger(value) && value >= 1 && value <= 128 ? value : 16;
}

/**
 * Shares the delivery lane between organizations. A quarter of the slots stays free for organizations that have nothing
 * running yet, and the rest is split between the busy ones. With a single organization the whole lane is its own.
 */
export function deliverySharing(organizations: () => Promise<number>, concurrency: number) {
	const running = new Map<string, number>();
	let known = { count: 1, until: 0 };

	return {
		track(task: Task): Task {
			return async (payload, helpers) => {
				const flag = Object.keys(helpers.job.flags ?? {}).find((name) => name.startsWith("organization:"));
				if (!flag) return task(payload, helpers);
				running.set(flag, (running.get(flag) ?? 0) + 1);
				try {
					return await task(payload, helpers);
				} finally {
					const left = running.get(flag)! - 1;
					if (left) running.set(flag, left);
					else running.delete(flag);
				}
			};
		},
		async forbiddenFlags() {
			if (!running.size) return [];
			if (known.until <= Date.now()) known = { count: await organizations(), until: Date.now() + 60000 };
			if (known.count < 2) return [];
			const share = Math.max(1, Math.floor((concurrency * 0.75) / running.size));

			return [...running].filter(([, count]) => count >= share).map(([flag]) => flag);
		},
	};
}

export function workerLanes(
	pool: Pool,
	tasks: {
		process_event: Task;
		forward_event: Task;
		platform_job: Task;
	},
	concurrency = deliveryConcurrency(),
): Pick<RunnerOptions, "taskList" | "forbiddenFlags" | "concurrency">[] {
	const sharing = deliverySharing(async () => (await pool.query("SELECT count(*)::int AS n FROM payloadbay.organization WHERE archived_at IS NULL")).rows[0].n, concurrency);

	return [
		{ taskList: { process_event: tasks.process_event }, forbiddenFlags: () => nextOrganizationFlags(pool, "critical"), concurrency: 2 },
		{ taskList: { process_event: tasks.process_event }, forbiddenFlags: () => nextOrganizationFlags(pool, "bulk"), concurrency: 1 },
		// Deliveries wait on receivers, not on the CPU, so they get a wide lane of their own.
		{ taskList: { forward_event: sharing.track(tasks.forward_event) }, forbiddenFlags: sharing.forbiddenFlags, concurrency },
		{ taskList: { platform_job: tasks.platform_job }, forbiddenFlags: ["critical", "bulk", "maintenance"], concurrency: 1 },
		{ taskList: { platform_job: tasks.platform_job }, forbiddenFlags: ["critical", "bulk", "platform"], concurrency: 1 },
	];
}
