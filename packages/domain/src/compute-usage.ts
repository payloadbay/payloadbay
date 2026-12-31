import type { Pool, PoolClient } from "pg";
import { computeMetrics, type ComputeSource, type ScriptUsage } from "../../contracts/src/usage.ts";
import { transaction } from "./db.ts";

export type MeteredUsage = ScriptUsage & { runs: number };

type ComputeOrigin = {
	source: ComputeSource;
	endpointId: string;
	eventId?: string;
	executionId?: string;
	attempt?: number;
};

/** Wrap a script runner and add up what its runs used, failed ones included. A runner that measures nothing adds nothing. */
export function computeMeter<Options, Result extends { usage?: ScriptUsage }>(run: (options: Options) => Promise<Result>) {
	const total: MeteredUsage = {
		runs: 0,
		cpuMs: 0,
		wallMs: 0,
		memoryMibMs: 0,
	};

	const add = (usage: ScriptUsage | undefined) => {
		if (!usage) return;
		total.runs++;
		total.cpuMs += usage.cpuMs;
		total.wallMs += usage.wallMs;
		total.memoryMibMs += usage.memoryMibMs;
	};

	return {
		run: async (options: Options) => {
			try {
				const result = await run(options);
				add(result.usage);

				return result;
			} catch (error) {
				if (error instanceof Error && "usage" in error) add(error.usage as ScriptUsage | undefined);
				throw error;
			}
		},
		total: () => total,
	};
}

/**
 * Store measured compute and add it to the organization's totals. Make it the last statement of a transaction: it locks
 * the organization before its counters, the same order request acceptance uses, so the two never wait for each other.
 */
export async function recordComputeUsage(db: PoolClient, origin: ComputeOrigin, usage: MeteredUsage) {
	if (!usage.runs) return;
	const scope = (await db.query("SELECT e.project_id,p.workspace_id,w.organization_id FROM payloadbay.endpoint e JOIN payloadbay.project p ON p.id=e.project_id JOIN payloadbay.workspace w ON w.id=p.workspace_id JOIN payloadbay.organization o ON o.id=w.organization_id WHERE e.id=$1 FOR KEY SHARE OF o", [origin.endpointId])).rows[0];
	if (!scope) return;
	await db.query(
		`WITH inserted AS (
 INSERT INTO payloadbay.compute_usage(organization_id,workspace_id,project_id,endpoint_id,event_id,execution_id,attempt,source,runs,cpu_ms,wall_ms,memory_mib_ms)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *
 ), amounts AS (
 SELECT i.organization_id,i.occurred_at,m.metric,m.quantity FROM inserted i CROSS JOIN LATERAL (
 VALUES($13::text,i.runs::bigint),($14,i.cpu_ms),($15,i.wall_ms),($16,i.memory_mib_ms)) AS m(metric,quantity)
 ), totals AS (
 INSERT INTO payloadbay.usage_counter(organization_id,metric,quantity)
 SELECT organization_id,metric,quantity FROM amounts ORDER BY metric
 ON CONFLICT(organization_id,metric) DO UPDATE SET quantity=payloadbay.usage_counter.quantity+EXCLUDED.quantity
 ) INSERT INTO payloadbay.usage_hour(organization_id,metric,window_start,quantity)
 SELECT organization_id,metric,date_trunc('hour',occurred_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',quantity FROM amounts ORDER BY metric
 ON CONFLICT(organization_id,metric,window_start) DO UPDATE SET quantity=payloadbay.usage_hour.quantity+EXCLUDED.quantity`,
		[scope.organization_id, scope.workspace_id, scope.project_id, origin.endpointId, origin.eventId ?? null, origin.executionId ?? null, origin.attempt ?? null, origin.source, usage.runs, usage.cpuMs, usage.wallMs, usage.memoryMibMs, computeMetrics.runs, computeMetrics.cpuMs, computeMetrics.wallMs, computeMetrics.memoryMibMs],
	);
}

/** Record compute on its own. Running a script again costs more than one missing measurement, so a failure is only logged. */
export async function saveComputeUsage(pool: Pool, origin: ComputeOrigin, usage: MeteredUsage) {
	if (!usage.runs) return;
	try {
		await transaction(pool, (db) => recordComputeUsage(db, origin, usage));
	} catch {
		console.error("Script usage could not be recorded");
	}
}
