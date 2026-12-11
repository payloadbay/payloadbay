import { assertExecutionDependencies } from "@payloadbay/domain/execution-dependencies";
import { executePipeline } from "../../../../packages/domain/src/pipeline.ts";
import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { executionReference as reference } from "../../../../packages/contracts/src/executor.ts";
import type { ServerConfig } from "../../../../packages/domain/src/config.ts";
import { assertAuthority, claimExecution, deferExecution, finishExecution, FenceError, type Authority } from "../../../../packages/domain/src/execution-lease.ts";
import { resolvePinnedSecrets } from "../../../../packages/domain/src/secrets.ts";
import { executeSource } from "../../../../packages/domain/src/executor-client.ts";
import { managedSend } from "../../../../packages/domain/src/delivery.ts";
import { forwardEvent } from "../../../../packages/domain/src/forwarding.ts";
import { scriptDecision } from "../../../../packages/domain/src/routing.ts";
import { transaction } from "../../../../packages/domain/src/db.ts";
import { mintBrokerToken } from "../../../../packages/domain/src/broker-auth.ts";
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
		let forwarding = false;

		/** Run the route's processing script for this execution. A target group route offers no destinations to send to. */
		async function runProcessing(claimed: NonNullable<typeof execution>, authority: Authority, signal: AbortSignal, groupRoute: boolean) {
			const row = (await pool.query(`SELECT e.id,e.original_body,e.accepted_body,e.content_type,e.metadata,p.shared_versions,p.effective_bindings,r.bundle,ep.project_id FROM payloadbay.event e JOIN payloadbay.publication p ON p.id=$2 JOIN payloadbay.stage_revision r ON r.id=p.processing_revision_id JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id WHERE e.id=$1`, [claimed.event_id, claimed.publication_id])).rows[0];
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
						metadata: row.metadata,
					},
					executionId: claimed.id,
					generation: authority.generation,
					attempt: claimed.attempt_number,
					secrets,
				},
				broker: (target, value) => (groupRoute ? Promise.reject(Error("destinations_unavailable_on_target_group_routes")) : managedSend(pool, authority, target as Parameters<typeof managedSend>[2], value as Parameters<typeof managedSend>[3], { encryptionKey: config.encryptionKey })),
			};
			const result = await executePipeline({
				...options,
				bindings: row.effective_bindings ?? [],
				resolveSecrets: (refs) => resolvePinnedSecrets(pool, row.project_id, refs, config.encryptionKey),
				run: run ?? ((next) => executeSource(config, { ...next, brokerToken: mintBrokerToken(config.brokerSecret, authority, Date.now() + (next.deadlineMs ?? config.processingDeadlineMs) + 5000) })),
			});

			return processingDecision.parse(result.decision);
		}

		try {
			const route = (await pool.query("SELECT ep.forward_group_id,r.sdk_version AS processing_sdk,x.processed_at FROM payloadbay.execution x JOIN payloadbay.endpoint ep ON ep.id=x.endpoint_id JOIN payloadbay.publication p ON p.id=x.publication_id JOIN payloadbay.stage_revision r ON r.id=p.processing_revision_id WHERE x.id=$1", [execution.id])).rows[0];
			forwarding = Boolean(route?.forward_group_id);
			// A target group route runs every stage: its processing script once per execution, then delivery to the group.
			// Later delivery attempts reuse the stored result instead of running the script again.
			if (forwarding && route.processing_sdk !== "native" && !route.processed_at) {
				const decision = await runProcessing(execution, authority, abort.signal, true);
				if (decision.kind !== "complete") {
					await finishExecution(pool, authority, decision, { maxAttempts: execution.max_attempts });

					return;
				}

				const chosen = decision.targets ? await scriptDecision(pool, route.forward_group_id, decision.targets) : undefined;
				await transaction(pool, async (db) => {
					await assertAuthority(db, authority, true);
					await db.query("UPDATE payloadbay.execution SET processed_at=clock_timestamp(),processed_body=$2,processed_content_type=$3,routing_decision=COALESCE($4::jsonb,routing_decision) WHERE id=$1", [execution.id, decision.event ? Buffer.from(decision.event.body) : null, decision.event?.contentType ?? null, chosen ? JSON.stringify(chosen) : null]);
				});
			}

			if (forwarding) {
				const outcome = await forwardEvent(pool, { encryptionKey: config.encryptionKey, authority, signal: abort.signal });
				if (outcome.kind === "defer") await deferExecution(pool, authority, outcome.delayMs);
				else await finishExecution(pool, authority, outcome.kind === "complete" ? { kind: "complete" } : { kind: "fail", reason: outcome.reason }, { maxAttempts: execution.max_attempts, deliveries: false });

				return;
			}

			const decision = await runProcessing(execution, authority, abort.signal, false);
			// A route without a target group delivers through its script's destinations; there is nothing to hand over.
			if (decision.kind === "complete" && (decision.event || decision.targets)) await finishExecution(pool, authority, { kind: "fail", reason: "set_target_needs_target_group" }, { maxAttempts: execution.max_attempts });
			else await finishExecution(pool, authority, decision, { maxAttempts: execution.max_attempts });
		} catch (error) {
			if (error instanceof FenceError || abort.signal.aborted) return;
			const revoked = typeof error === "object" && error !== null && "code" in error && error.code === "secret_revoked";
			try {
				await finishExecution(pool, authority, { kind: revoked ? "fail" : "retry", reason: revoked ? "pinned_secret_revoked" : forwarding ? "forwarding_failed" : "configured_script_failed" }, { maxAttempts: execution.max_attempts });
			} catch (failure) {
				if (!(failure instanceof FenceError)) throw failure;
			}
		} finally {
			abort.abort();
			await heartbeat.stop();
		}
	};
}
