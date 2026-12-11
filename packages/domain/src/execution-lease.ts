import { resolveOrganizationPolicy } from "./organization-policy.ts";
import { recordEndpointUsage } from "./usage.ts";
import { appendChange } from "./changes.ts";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db.ts";

export async function scheduleDispatch(
	client: PoolClient,
	execution: {
		id: string;
		endpoint_id: string;
		dispatch_generation: number;
		due_at: Date;
	},
	priority: number,
) {
	const key = `execution:${execution.id}:${execution.dispatch_generation}`;
	// Delivering to a target group runs no script, so it gets the wide delivery lane instead of a processing slot. An
	// execution whose processing script still has to run takes a processing slot like any other script.
	const forwards = Boolean((await client.query("SELECT 1 FROM payloadbay.execution x JOIN payloadbay.endpoint ep ON ep.id=x.endpoint_id JOIN payloadbay.publication p ON p.id=x.publication_id JOIN payloadbay.stage_revision r ON r.id=p.processing_revision_id WHERE x.id=$1 AND ep.forward_group_id IS NOT NULL AND (r.sdk_version='native' OR x.processed_at IS NOT NULL)", [execution.id])).rowCount);
	const job = (await client.query("SELECT payloadbay.enqueue($5,$1::json,$2,$3,$4::smallint) AS id", [JSON.stringify({ executionId: execution.id, generation: execution.dispatch_generation, endpointId: execution.endpoint_id }), execution.due_at, key, priority, forwards ? "forward_event" : "process_event"])).rows[0].id;
	await client.query(`INSERT INTO payloadbay.dispatch(execution_id,endpoint_id,generation,graphile_job_id,job_key,claim_deadline_at) VALUES($1,$2,$3,$4,$5,GREATEST($6::timestamptz,clock_timestamp())+interval '30 seconds')`, [execution.id, execution.endpoint_id, execution.dispatch_generation, job, key, execution.due_at]);
}

export async function recoverExpired(pool: Pool) {
	return transaction(pool, async (client) => {
		await client.query("UPDATE payloadbay.runner_delivery SET payload=NULL,result=NULL WHERE id IN (SELECT id FROM payloadbay.runner_delivery WHERE expires_at<=clock_timestamp() AND (payload IS NOT NULL OR result IS NOT NULL) ORDER BY expires_at,id LIMIT 100 FOR UPDATE SKIP LOCKED)");
		const candidates = await client.query(`SELECT e.*,p.priority,p.project_id FROM payloadbay.execution e JOIN payloadbay.endpoint p ON p.id=e.endpoint_id LEFT JOIN payloadbay.dispatch d ON d.execution_id=e.id AND d.generation=e.dispatch_generation
   WHERE NOT p.paused AND ((e.state='running' AND e.lease_expiry<=clock_timestamp()) OR(e.state IN ('queued','retry_wait') AND e.due_at<=clock_timestamp() AND(d.claim_deadline_at<=clock_timestamp() OR d.execution_id IS NULL)))
   ORDER BY e.due_at,e.id FOR UPDATE OF e SKIP LOCKED LIMIT 100`);
		const recovered: string[] = [];
		const changes: { id: string; projectId: string }[] = [];
		for (const candidate of candidates.rows) {
			await client.query("UPDATE payloadbay.processing_attempt SET state='interrupted',ended_at=clock_timestamp() WHERE execution_id=$1 AND ended_at IS NULL", [candidate.id]);
			if (candidate.attempt_number >= candidate.max_attempts) {
				await client.query("UPDATE payloadbay.execution SET state='failed_terminal',dispatch_generation=dispatch_generation+1,lease_owner=NULL,lease_expiry=NULL,final_result=$2::jsonb WHERE id=$1", [candidate.id, JSON.stringify({ kind: "fail", reason: "processing_attempts_exhausted" })]);
				// A forwarding send interrupted with its execution has no lease of its own; scripted deliveries carry on.
				await client.query("UPDATE payloadbay.managed_operation SET state='uncertain' WHERE execution_id=$1 AND state='sending' AND lease_expiry IS NULL", [candidate.id]);
				await recordEndpointUsage(client, candidate.endpoint_id, "execution.failed", candidate.id);
				changes.push({ id: candidate.id, projectId: candidate.project_id });
				recovered.push(candidate.id);
				continue;
			}

			const fresh = (await client.query(`UPDATE payloadbay.execution SET dispatch_generation=dispatch_generation+1,state='queued',lease_owner=NULL,lease_expiry=NULL,due_at=clock_timestamp() WHERE id=$1 AND dispatch_generation=$2 RETURNING *`, [candidate.id, candidate.dispatch_generation])).rows[0];
			if (!fresh) continue;
			await scheduleDispatch(client, fresh, candidate.priority);
			recovered.push(fresh.id);
			changes.push({ id: fresh.id, projectId: candidate.project_id });
		}

		// An execution whose last delivery settled while nobody finished it (a crash between the two) is finished here.
		const waiting = await client.query("SELECT x.id FROM payloadbay.execution x WHERE x.state='delivering' AND NOT EXISTS(SELECT 1 FROM payloadbay.managed_operation o WHERE o.execution_id=x.id AND o.state IN ('queued','sending','retry_wait')) ORDER BY x.id LIMIT 100 FOR UPDATE SKIP LOCKED");
		for (const row of waiting.rows) if (await settleExecution(client, row.id)) recovered.push(row.id);

		for (const change of changes) await appendChange(client, { scope: { type: "project", id: change.projectId }, kind: "execution.changed", resourceId: change.id });

		return recovered;
	});
}

export type Authority = {
	executionId: string;
	generation: number;
	owner: string;
	endpointId: string;
};

export class FenceError extends Error {
	readonly code = "stale_execution";
	constructor() {
		super("Execution authority expired or changed");
	}
}

export async function assertAuthority(client: PoolClient, authority: Authority, lock = false) {
	if (lock) await client.query("SELECT id FROM payloadbay.execution WHERE id=$1 FOR UPDATE", [authority.executionId]);
	const result = await client.query(`SELECT * FROM payloadbay.execution WHERE id=$1 AND dispatch_generation=$2 AND lease_owner=$3 AND endpoint_id=$4 AND state='running' AND lease_expiry>clock_timestamp()`, [authority.executionId, authority.generation, authority.owner, authority.endpointId]);
	if (!result.rowCount) throw new FenceError();

	return result.rows[0];
}

/**
 * Where an execution's scripted deliveries stand: `open` while any is queued, in flight or waiting for a retry,
 * otherwise the outcome they decide. An execution without scripted deliveries is `delivered`.
 */
export async function deliveryVerdict(client: PoolClient, executionId: string): Promise<"open" | "delivered" | "partial_delivery" | "delivery_failed" | "expired"> {
	const counts = (await client.query("SELECT count(*) FILTER(WHERE state IN ('queued','sending','retry_wait'))::int AS open,count(*) FILTER(WHERE state='succeeded')::int AS delivered,count(*) FILTER(WHERE state='failed')::int AS failed,count(*) FILTER(WHERE state='expired')::int AS expired FROM payloadbay.managed_operation WHERE execution_id=$1", [executionId])).rows[0];
	if (counts.open) return "open";
	if (!counts.failed && !counts.expired) return "delivered";
	if (counts.delivered) return "partial_delivery";

	// Nothing reached a receiver: the event outlived its route's time to live unless a send also failed outright.
	return counts.failed ? "delivery_failed" : "expired";
}

/**
 * Finish an execution that waits in `delivering` once its last delivery settled. Callers hold no execution lease, so
 * the row lock serializes this with `finishExecution` and with other deliveries of the same execution.
 */
export async function settleExecution(client: PoolClient, executionId: string) {
	const execution = (await client.query("SELECT x.*,e.project_id FROM payloadbay.execution x JOIN payloadbay.endpoint e ON e.id=x.endpoint_id WHERE x.id=$1 FOR UPDATE OF x", [executionId])).rows[0];
	if (!execution || execution.state !== "delivering") return false;
	const verdict = await deliveryVerdict(client, executionId);
	if (verdict === "open") return false;
	const state = verdict === "delivered" ? "succeeded" : "failed_terminal";
	const result = verdict === "delivered" ? { kind: "complete" } : { kind: "fail", reason: verdict };
	await client.query("UPDATE payloadbay.execution SET state=$2,final_result=$3::jsonb WHERE id=$1", [executionId, state, JSON.stringify(result)]);
	await recordEndpointUsage(client, execution.endpoint_id, state === "succeeded" ? "execution.succeeded" : "execution.failed", executionId);
	await appendChange(client, { scope: { type: "project", id: execution.project_id }, kind: "execution.changed", resourceId: executionId });

	return true;
}

export async function finishExecution(pool: Pool, authority: Authority, decision: { kind: "complete" | "retry" | "fail"; reason?: string; delayMs?: number }, options: { maxAttempts?: number; deliveries?: boolean } = {}) {
	return transaction(pool, async (client) => {
		const execution = await assertAuthority(client, authority, true);
		// A completed script hands over to its deliveries: the execution waits without a lease until they settle.
		// Forwarding records its per-target sends as operations too, but decides its own outcome, so it opts out.
		const verdict = decision.kind === "complete" && options.deliveries !== false ? await deliveryVerdict(client, execution.id) : "delivered";
		const result = verdict === "partial_delivery" || verdict === "delivery_failed" || verdict === "expired" ? { kind: "fail" as const, reason: verdict } : decision;
		const retry = result.kind === "retry" && execution.attempt_number < (options.maxAttempts ?? 5);
		const state = verdict === "open" ? "delivering" : result.kind === "complete" ? "succeeded" : retry ? "retry_wait" : "failed_terminal";
		const attemptState = state === "delivering" ? "succeeded" : state;
		const delay = ("delayMs" in result ? result.delayMs : undefined) ?? Math.min(60000, 1000 * 2 ** Math.max(0, execution.attempt_number - 1));
		if (!Number.isInteger(delay) || delay < 0 || delay > 3600000) throw Error("Invalid retry delay");
		const updated = (await client.query(`UPDATE payloadbay.execution SET state=$2,final_result=$3::jsonb,lease_owner=NULL,lease_expiry=NULL,dispatch_generation=dispatch_generation+$4,due_at=CASE WHEN $4=1 THEN clock_timestamp()+$5::int*interval '1 millisecond' ELSE due_at END WHERE id=$1 RETURNING *`, [execution.id, state, JSON.stringify(result), retry ? 1 : 0, delay])).rows[0];
		await client.query("UPDATE payloadbay.processing_attempt SET state=$3,result=$4::jsonb,ended_at=clock_timestamp() WHERE execution_id=$1 AND attempt_number=$2 AND generation=$5 AND ended_at IS NULL", [execution.id, execution.attempt_number, attemptState, JSON.stringify(result), authority.generation]);
		if (retry) {
			const endpoint = (await client.query("SELECT priority FROM payloadbay.endpoint WHERE id=$1", [execution.endpoint_id])).rows[0];
			await scheduleDispatch(client, updated, endpoint.priority);
		}

		if (!retry && state !== "delivering") await recordEndpointUsage(client, execution.endpoint_id, state === "succeeded" ? "execution.succeeded" : "execution.failed", execution.id);
		const scope = (await client.query("SELECT project_id FROM payloadbay.endpoint WHERE id=$1", [execution.endpoint_id])).rows[0];
		await appendChange(client, { scope: { type: "project", id: scope.project_id }, kind: "execution.changed", resourceId: execution.id });

		return updated;
	});
}

/**
 * Put a claimed execution back in the queue without spending an attempt. Forwarding uses this while no
 * target is healthy: waiting is bounded by the group's time limit, not by the attempt limit. The in-flight
 * attempt row is removed so the next claim can reuse the same attempt number.
 */
export async function deferExecution(pool: Pool, authority: Authority, delayMs: number) {
	if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 3600000) throw Error("Invalid deferral delay");

	return transaction(pool, async (client) => {
		const execution = await assertAuthority(client, authority, true);
		const updated = (await client.query(`UPDATE payloadbay.execution SET state='retry_wait',attempt_number=attempt_number-1,lease_owner=NULL,lease_expiry=NULL,dispatch_generation=dispatch_generation+1,due_at=clock_timestamp()+$2::int*interval '1 millisecond' WHERE id=$1 RETURNING *`, [execution.id, delayMs])).rows[0];
		await client.query("DELETE FROM payloadbay.processing_attempt WHERE execution_id=$1 AND attempt_number=$2 AND generation=$3 AND ended_at IS NULL", [execution.id, execution.attempt_number, authority.generation]);
		const endpoint = (await client.query("SELECT priority FROM payloadbay.endpoint WHERE id=$1", [execution.endpoint_id])).rows[0];
		await scheduleDispatch(client, updated, endpoint.priority);

		return updated;
	});
}

/** Claim a due execution. Forwarding runs no script, so it skips the organization's processing concurrency (`capped: false`). */
export async function claimExecution(pool: Pool, executionId: string, generation: number, owner: string, options: { capped?: boolean } = {}) {
	return transaction(pool, async (db) => {
		const scope = (await db.query("SELECT w.organization_id,p.id AS project_id FROM payloadbay.execution x JOIN payloadbay.endpoint e ON e.id=x.endpoint_id JOIN payloadbay.project p ON p.id=e.project_id JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE x.id=$1", [executionId])).rows[0];
		if (!scope) return null;
		// Serialize claims across all worker processes, using database time for live capacity.
		await db.query("SELECT id FROM payloadbay.organization WHERE id=$1 FOR UPDATE", [scope.organization_id]);
		const candidate = (await db.query("SELECT e.*,p.priority FROM payloadbay.execution e JOIN payloadbay.endpoint p ON p.id=e.endpoint_id WHERE e.id=$1 AND e.dispatch_generation=$2 AND NOT p.paused AND e.state IN ('queued','retry_wait') AND e.attempt_number<e.max_attempts AND e.due_at<=clock_timestamp() FOR UPDATE OF e", [executionId, generation])).rows[0];
		if (!candidate) return null;
		const policy = await resolveOrganizationPolicy(db, scope.organization_id);
		const occupied = (await db.query("SELECT count(*)::int AS n FROM payloadbay.execution x JOIN payloadbay.endpoint e ON e.id=x.endpoint_id JOIN payloadbay.project p ON p.id=e.project_id JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE w.organization_id=$1 AND x.state='running' AND x.lease_expiry>clock_timestamp()", [scope.organization_id])).rows[0].n;
		if (options.capped !== false && occupied >= policy.processingConcurrency) {
			const deferred = (await db.query("UPDATE payloadbay.execution SET dispatch_generation=dispatch_generation+1,due_at=clock_timestamp()+interval '1 second' WHERE id=$1 RETURNING *", [executionId])).rows[0];
			await scheduleDispatch(db, deferred, candidate.priority);

			return null;
		}

		const result = await db.query(
			`UPDATE payloadbay.execution e SET state='running',lease_owner=$3,lease_expiry=clock_timestamp()+interval '30 seconds',attempt_number=attempt_number+1
 FROM payloadbay.endpoint p WHERE e.id=$1 AND e.dispatch_generation=$2 AND e.endpoint_id=p.id AND NOT p.paused AND e.state IN ('queued','retry_wait') AND e.attempt_number<e.max_attempts AND e.due_at<=clock_timestamp()
 RETURNING e.*`,
			[executionId, generation, owner],
		);
		const claimed = result.rows[0];
		if (claimed) {
			await db.query("INSERT INTO payloadbay.processing_attempt(execution_id,attempt_number,generation) VALUES($1,$2,$3)", [claimed.id, claimed.attempt_number, claimed.dispatch_generation]);
			await recordEndpointUsage(db, claimed.endpoint_id, "processing.attempt.started", claimed.id + ":" + claimed.attempt_number);
			await appendChange(db, { scope: { type: "project", id: scope.project_id }, kind: "execution.changed", resourceId: claimed.id });
		}

		return claimed ?? null;
	});
}

export async function heartbeat(pool: Pool, authority: Authority) {
	return transaction(pool, async (client) => {
		try {
			await assertAuthority(client, authority, true);
		} catch (error) {
			if (error instanceof FenceError) return false;
			throw error;
		}

		const result = await client.query("UPDATE payloadbay.execution SET lease_expiry=clock_timestamp()+interval '30 seconds' WHERE id=$1 AND dispatch_generation=$2 AND lease_owner=$3 RETURNING id", [authority.executionId, authority.generation, authority.owner]);

		return result.rowCount === 1;
	});
}
