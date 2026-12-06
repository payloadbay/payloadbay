import { probeMail } from "./mail.ts";
import type { Pool } from "pg";
import type { Actor } from "./authorization.ts";
import { requirePermission } from "./membership.ts";
import { publicConfiguration, executorIsolation, type ServerConfig } from "./config.ts";
import { executorHealthSchema, installationHealthSchema, installationSettingsSchema, type InstallationHealth } from "../../contracts/src/installation.ts";

export async function readInstallationSettings(pool: Pool, actor: Actor, installationId: string, config: ServerConfig) {
	await requirePermission(pool, actor, { type: "instance", id: installationId }, "settings.manage");

	return installationSettingsSchema.parse({
		...publicConfiguration(config),
		registrationPolicy: config.registrationPolicy,
		eventRetentionDays: config.eventRetentionDays,
		deadlines: { ingressMs: config.ingressDeadlineMs, processingMs: config.processingDeadlineMs, httpMs: config.httpTimeoutMs },
	});
}

export async function probeExecutor(config: Pick<ServerConfig, "executorUrl"> & { executorEnabled?: boolean; deploymentMode?: ServerConfig["deploymentMode"] }): Promise<InstallationHealth["executor"]> {
	if (config.executorEnabled === false)
		return {
			state: "disabled",
			runtime: null,
			configuredMode: null,
			observedRuntime: null,
			isolation: "not_applicable",
			hostAttestation: false,
		};

	try {
		const response = await fetch(new URL("/health", config.executorUrl), { signal: AbortSignal.timeout(3000), redirect: "error" });
		const reader = response.body?.getReader();
		if (!reader) throw Error();
		const parts: Uint8Array[] = [];
		let bytes = 0;
		try {
			while (true) {
				const chunk = await reader.read();
				if (chunk.done) break;
				bytes += chunk.value.byteLength;
				if (bytes > 16384) throw Error();
				parts.push(chunk.value);
			}
		} finally {
			await reader.cancel();
		}

		const result = executorHealthSchema.parse(JSON.parse(Buffer.concat(parts).toString("utf8")));

		// The executor reports the mode it was started with. A caller that omits the deployment mode is treated as hosted (fail closed).
		const isolation = executorIsolation({ deploymentMode: config.deploymentMode ?? "hosted", executorMode: result.configuredMode });
		const ready = response.ok && result.ready;

		return {
			state: ready ? (isolation === "degraded" ? "degraded" : "ready") : "not_ready",
			runtime: result.runtime,
			configuredMode: result.configuredMode,
			observedRuntime: result.observedRuntime ?? null,
			isolation,
			hostAttestation: false,
		};
	} catch {
		return {
			state: "unavailable",
			runtime: null,
			configuredMode: null,
			observedRuntime: null,
			isolation: "not_applicable",
			hostAttestation: false,
		};
	}
}

export async function readInstallationHealth(pool: Pool, actor: Actor, installationId: string, config: ServerConfig) {
	await requirePermission(pool, actor, { type: "instance", id: installationId }, "settings.manage");
	await pool.query("SELECT singleton,bootstrap_state FROM payloadbay.installation LIMIT 1");

	return installationHealthSchema.parse({
		checkedAt: new Date().toISOString(),
		database: "available",
		executor: await probeExecutor(config),
		worker: (await pool.query("SELECT 1 FROM payloadbay.installation WHERE id=$1 AND worker_seen_at>clock_timestamp()-interval '60 seconds'", [installationId])).rowCount ? "recent" : "not_seen",
		smtp: await probeMail(config),
	});
}

/** Checks SMTP connectivity/authentication without sending mail or returning provider errors. */
export async function probeSmtp(config: Pick<ServerConfig, "smtp">): Promise<"ready" | "unavailable"> {
	return probeMail({ smtp: config.smtp, mail: { transport: "smtp", from: config.smtp?.from ?? "" } });
}
