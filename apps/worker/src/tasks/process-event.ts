import { assertExecutionDependencies } from "@payloadbay/domain/execution-dependencies";
import { executePipeline } from "../../../../packages/domain/src/pipeline.ts";
import { computeMeter, saveComputeUsage } from "../../../../packages/domain/src/compute-usage.ts";
import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { executionReference as reference } from "../../../../packages/contracts/src/executor.ts";
import type { ServerConfig } from "../../../../packages/domain/src/config.ts";
import { assertAuthority, claimExecution, deferExecution, discardEvent, finishExecution, FenceError, type Authority } from "../../../../packages/domain/src/execution-lease.ts";
import { projectConnections } from "../../../../packages/domain/src/flow-connections.ts";
import { resolvePinnedSecrets } from "../../../../packages/domain/src/secrets.ts";
import { executeSource } from "../../../../packages/domain/src/executor-client.ts";
import { forwardEvent } from "../../../../packages/domain/src/forwarding.ts";
import { connectionDecision, scriptDecision } from "../../../../packages/domain/src/routing.ts";
import { transaction } from "../../../../packages/domain/src/db.ts";
import { processingDecision } from "../../../../packages/contracts/src/lifecycle.ts";
import { startHeartbeat } from "../recovery.ts";
import type { ExecuteOptions, ExecutionResult } from "../../../executor/src/supervisor.ts";

/** Run one execution. The forwarding lane passes `forwarding` so its executions skip the processing concurrency cap. */
export function processEventTask(pool: Pool, config: ServerConfig, run?: (options: ExecuteOptions) => Promise<ExecutionResult>, lane: "processing" | "forwarding" = "processing") {
	return async (payload: unknown) => {
		const input = reference.parse(payload);
		const found = (await pool.query("SELECT endpoint_id FROM payloadbay.execution WHERE id=$1", [input.executionId])).rows[0];
		if (!found || found.endpoint_id !== input.endpointId) return;
		const owner = "event-" + randomUUID();
		const execution = await claimExecution(pool, input.executionId, input.generation, owner, { capped: lane === "processing" });
		if (!execution) return;
		const authority = {
			executionId: execution.id,
			endpointId: execution.endpoint_id,
			generation: execution.dispatch_generation,
			owner,
		};
		const abort = new AbortController();
		const heartbeat = startHeartbeat(pool, authority, () => abort.abort());
		// What an unexpected error is reported as: the script while processing runs, delivery after that.
		let failure = "configured_script_failed";

		/** Run the route's processing script for this execution. */
		async function runProcessing(claimed: NonNullable<typeof execution>, authority: Authority, signal: AbortSignal) {
			const row = (await pool.query(`SELECT e.id,e.original_body,e.accepted_body,e.content_type,e.headers,e.metadata,p.shared_versions,p.effective_bindings,r.bundle,ep.project_id FROM payloadbay.event e JOIN payloadbay.publication p ON p.id=$2 JOIN payloadbay.stage_revision r ON r.id=p.processing_revision_id JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id WHERE e.id=$1`, [claimed.event_id, claimed.publication_id])).rows[0];
			await assertExecutionDependencies(pool, row.project_id, "processing", row.shared_versions.processing ?? {}, row.effective_bindings ?? []);
			const secrets = await resolvePinnedSecrets(pool, row.project_id, row.shared_versions.processing?.secrets ?? {}, config.encryptionKey);
			const options: ExecuteOptions = {
				stage: "processing",
				bundle: row.bundle,
				deadlineMs: config.processingDeadlineMs,
				signal: signal,
				input: {
					event: {
						id: row.id,
						body: new Uint8Array(row.accepted_body),
						originalBody: new Uint8Array(row.original_body),
						contentType: row.content_type,
						headers: row.headers,
						metadata: row.metadata,
					},
					executionId: claimed.id,
					generation: authority.generation,
					attempt: claimed.attempt_number,
					secrets,
				},
			};
			const meter = computeMeter(run ?? ((next) => executeSource(config, next)));
			try {
				const result = await executePipeline({
					...options,
					bindings: row.effective_bindings ?? [],
					resolveSecrets: (refs) => resolvePinnedSecrets(pool, row.project_id, refs, config.encryptionKey),
					run: meter.run,
				});

				return processingDecision.parse(result.decision);
			} finally {
				// Recorded on its own: the compute was used even when the script failed or this worker lost the execution.
				await saveComputeUsage(
					pool,
					{
						source: "processing",
						endpointId: claimed.endpoint_id,
						eventId: claimed.event_id,
						executionId: claimed.id,
						attempt: claimed.attempt_number,
					},
					meter.total(),
				);
			}
		}

		try {
			const route = (await pool.query("SELECT ep.forward_group_id,ep.project_id,r.sdk_version AS processing_sdk,x.processed_at FROM payloadbay.execution x JOIN payloadbay.endpoint ep ON ep.id=x.endpoint_id JOIN payloadbay.publication p ON p.id=x.publication_id JOIN payloadbay.stage_revision r ON r.id=p.processing_revision_id WHERE x.id=$1", [execution.id])).rows[0];
			// Every route delivers through a target group. One created before that rule has none until it is given one.
			if (!route?.forward_group_id) {
				await finishExecution(pool, authority, { kind: "fail", reason: "no_target_group" }, { maxAttempts: execution.max_attempts });

				return;
			}

			// A target group route runs every stage: its processing script once per execution, then delivery to the group.
			// Later delivery attempts reuse the stored result instead of running the script again.
			if (route.processing_sdk !== "native" && !route.processed_at) {
				const decision = await runProcessing(execution, authority, abort.signal);
				if (decision.kind === "discard") {
					await discardEvent(pool, authority);

					return;
				}

				if (decision.kind !== "complete") {
					await finishExecution(pool, authority, decision, { maxAttempts: execution.max_attempts });

					return;
				}

				let chosen = decision.targets ? await scriptDecision(pool, route.forward_group_id, decision.targets) : undefined;
				if (decision.connection) {
					const [connection] = await projectConnections(pool, route.project_id, [decision.connection]);
					chosen = connectionDecision(connection ?? { id: decision.connection, name: "Removed connection" });
				}

				await transaction(pool, async (db) => {
					await assertAuthority(db, authority, true);
					await db.query("UPDATE payloadbay.execution SET processed_at=clock_timestamp(),processed_body=$2,processed_content_type=$3,routing_decision=COALESCE($4::jsonb,CASE WHEN routing_decision->>'source'='connection' THEN NULL ELSE routing_decision END) WHERE id=$1", [execution.id, decision.event ? Buffer.from(decision.event.body) : null, decision.event?.contentType ?? null, chosen ? JSON.stringify(chosen) : null]);
				});
			}

			failure = "forwarding_failed";
			const outcome = await forwardEvent(pool, { encryptionKey: config.encryptionKey, authority, signal: abort.signal });
			if (outcome.kind === "defer" || outcome.kind === "wait") await deferExecution(pool, authority, outcome.delayMs, { waiting: outcome.kind === "wait" });
			else await finishExecution(pool, authority, outcome.kind === "complete" ? { kind: "complete" } : { kind: "fail", reason: outcome.reason }, { maxAttempts: execution.max_attempts });
		} catch (error) {
			if (error instanceof FenceError || abort.signal.aborted) return;
			const revoked = typeof error === "object" && error !== null && "code" in error && error.code === "secret_revoked";
			try {
				await finishExecution(pool, authority, { kind: revoked ? "fail" : "retry", reason: revoked ? "pinned_secret_revoked" : failure }, { maxAttempts: execution.max_attempts });
			} catch (failure) {
				if (!(failure instanceof FenceError)) throw failure;
			}
		} finally {
			abort.abort();
			await heartbeat.stop();
		}
	};
}
