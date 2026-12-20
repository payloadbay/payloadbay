import type { Pool } from "pg";
import { probeExecutor } from "./installation.ts";
import type { InstallationHealth } from "../../contracts/src/installation.ts";
import type { ServerConfig } from "./config.ts";
import { installationReadinessSchema, type InstallationReadiness } from "../../contracts/src/installation.ts";

/** A worker counts as running while its heartbeat (every 15 seconds) is at most this old. */
const workerWindowSeconds = 60;

/** How long one answer is reused, so repeated public requests cannot load the database or the executor. */
export const readinessCacheMs = 5000;

const databaseTimeoutMs = 3000;

type Probes = {
	worker: () => Promise<"recent" | "not_seen">;
	executor: () => Promise<InstallationReadiness["executor"]>;
	now?: () => Date;
};

/** Combines the probes. A failed or slow database read reports the database unavailable and the worker unknown. */
export async function evaluateReadiness({ worker, executor, now = () => new Date() }: Probes): Promise<InstallationReadiness> {
	const [workerResult, executorState] = await Promise.all([
		worker().then(
			(state) => ({ state }),
			() => undefined,
		),
		executor().catch(() => "unavailable" as const),
	]);
	const database = workerResult ? "available" : "unavailable";
	const workerState = workerResult?.state ?? "unknown";
	const ready = database === "available" && workerState === "recent" && (executorState === "ready" || executorState === "disabled");

	return installationReadinessSchema.parse({
		ready,
		checkedAt: now().toISOString(),
		database,
		worker: workerState,
		executor: executorState,
	});
}

function withTimeout<T>(promise: Promise<T>, ms: number) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(Error("timeout")), ms);
	});

	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The executor state readiness reports. A hosted instance runs other people's scripts, so its executor must be observed running
 * under gVisor; a ready executor that isn't is reported `degraded`, which is not ready. A self-hosted executor keeps its own state.
 */
export function readinessExecutorState(executor: Pick<InstallationHealth["executor"], "state" | "observedRuntime">, deploymentMode: ServerConfig["deploymentMode"]): InstallationReadiness["executor"] {
	if (deploymentMode === "hosted" && executor.state === "ready" && executor.observedRuntime !== "gvisor") return "degraded";

	return executor.state;
}

/** Reads readiness from the database heartbeat and the executor's own health answer. */
export function readInstallationReadiness(pool: Pool, config: Pick<ServerConfig, "executorUrl" | "executorEnabled" | "deploymentMode">) {
	return evaluateReadiness({
		worker: async () => {
			const result = await withTimeout(pool.query<{ recent: boolean }>(`SELECT coalesce(bool_or(worker_seen_at>clock_timestamp()-interval '${workerWindowSeconds} seconds'),false) AS recent FROM payloadbay.installation WHERE singleton`), databaseTimeoutMs);

			return result.rows[0]?.recent ? "recent" : "not_seen";
		},
		executor: async () => readinessExecutorState(await probeExecutor(config), config.deploymentMode),
	});
}

/** Shares one answer between callers for `ttlMs`, and one probe between concurrent callers while it runs. */
export function cachedReadiness(read: () => Promise<InstallationReadiness>, ttlMs = readinessCacheMs, clock: () => number = Date.now) {
	let cached: { at: number; value: Promise<InstallationReadiness> } | undefined;

	return () => {
		const now = clock();
		if (!cached || now - cached.at >= ttlMs) {
			const value = read();
			const entry = { at: now, value };
			cached = entry;
			// A failed read is not reused: the next caller probes again.
			value.catch(() => {
				if (cached === entry) cached = undefined;
			});
		}

		return cached.value;
	};
}
