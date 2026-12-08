import type { Pool } from "pg";
import type { RunnerOptions, Task } from "graphile-worker";
import { nextOrganizationFlags } from "@payloadbay/domain/organization-scheduling";

/** Parallel deliveries and forwarding executions per worker process; neither runs a script. */
export function deliveryConcurrency(env: Record<string, string | undefined> = process.env) {
	const value = Number(env.PAYLOADBAY_DELIVERY_CONCURRENCY ?? 16);

	return Number.isInteger(value) && value >= 1 && value <= 128 ? value : 16;
}

export function workerLanes(
	pool: Pool,
	tasks: {
		process_event: Task;
		forward_event: Task;
		deliver: Task;
		platform_job: Task;
	},
	concurrency = deliveryConcurrency(),
): Pick<RunnerOptions, "taskList" | "forbiddenFlags" | "concurrency">[] {
	return [
		{ taskList: { process_event: tasks.process_event }, forbiddenFlags: () => nextOrganizationFlags(pool, "critical"), concurrency: 2 },
		{ taskList: { process_event: tasks.process_event }, forbiddenFlags: () => nextOrganizationFlags(pool, "bulk"), concurrency: 1 },
		// Deliveries wait on receivers, not on the CPU, so they get a wide lane of their own.
		{ taskList: { deliver: tasks.deliver, forward_event: tasks.forward_event }, concurrency },
		{ taskList: { platform_job: tasks.platform_job }, forbiddenFlags: ["critical", "bulk", "maintenance"], concurrency: 1 },
		{ taskList: { platform_job: tasks.platform_job }, forbiddenFlags: ["critical", "bulk", "platform"], concurrency: 1 },
	];
}
