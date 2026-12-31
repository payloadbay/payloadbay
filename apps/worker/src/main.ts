import { resolveInstallationConfiguration } from "@payloadbay/domain/installation-configuration";
import { startWorkerHealth } from "./health.ts";
import { probeExecutor } from "@payloadbay/domain/installation";
import { deliveryConcurrency, workerLanes } from "./runner-lanes.ts";
import { startBillingProducer } from "./billing.ts";
import { startLicenseProducer } from "./licenses.ts";
import { startNotificationProducer } from "./notifications.ts";
import { run, type Runner } from "graphile-worker";
import { readServerConfig } from "../../../packages/domain/src/config.ts";
import { database } from "../../../packages/domain/src/db.ts";
import { platformJobTask } from "./tasks/platform-job.ts";
import { processEventTask } from "./tasks/process-event.ts";
import { startRecovery } from "./recovery.ts";
import { createHealthServer } from "./health-server.ts";
import { startRetentionProducer } from "./retention.ts";
import { startTargetProber, startWaitingWaker } from "./targets.ts";

const config = readServerConfig(process.env);
// Each lane keeps a listening connection, and the delivery lane runs many short transactions in parallel.
const pool = database(config.databaseUrl, { max: deliveryConcurrency() + 14 });
const runners: Runner[] = [];
let recovery: ReturnType<typeof startRecovery> | undefined;

const currentConfig = async () => (await resolveInstallationConfiguration(pool, config)).config;

const healthServer = createHealthServer(pool);
let notificationProducer: ReturnType<typeof startNotificationProducer> | undefined;
let billingProducer: ReturnType<typeof startBillingProducer> | undefined;
let licenseProducer: ReturnType<typeof startLicenseProducer> | undefined;
let retentionProducer: ReturnType<typeof startRetentionProducer> | undefined;
let targetProber: ReturnType<typeof startTargetProber> | undefined;
let waitingWaker: ReturnType<typeof startWaitingWaker> | undefined;
let closing = false;
let health: ReturnType<typeof startWorkerHealth> | undefined;

async function shutdown(code: number) {
	if (closing) return;
	closing = true;
	const timer = setTimeout(() => process.exit(1), 10000);
	timer.unref();
	healthServer.closeAllConnections();
	await new Promise<void>((resolve) => healthServer.close(() => resolve())).catch(() => {});
	await health?.stop();
	await recovery?.stop();
	await notificationProducer?.stop();
	await Promise.all([billingProducer?.stop(), licenseProducer?.stop()]);
	await retentionProducer?.stop();
	await targetProber?.stop();
	await waitingWaker?.stop();
	await Promise.allSettled(runners.map((runner) => runner.stop()));
	await pool.end();
	clearTimeout(timer);
	process.exit(code);
}

try {
	await pool.query("SELECT max_attempts FROM payloadbay.execution LIMIT 0");
	const executor = await probeExecutor(config);
	if (executor.state === "degraded") throw Error("Hosted deployment requires a hardened executor runtime (PAYLOADBAY_EXECUTOR_RUNTIME=runsc or kata)");
	if (executor.state !== "ready" && executor.state !== "disabled") throw Error("Executor compatibility/readiness unavailable");
	recovery = startRecovery(pool);

	const event = async (input: unknown) => processEventTask(pool, await currentConfig())(input);

	const forward = async (input: unknown) => processEventTask(pool, await currentConfig(), undefined, "forwarding")(input);

	const platform = async (input: unknown) => platformJobTask(pool, await currentConfig())(input);
	// Independent reserved pools prevent bulk work from consuming the critical delivery/mail slots.
	for (const lane of workerLanes(pool, {
		process_event: event,
		forward_event: forward,
		platform_job: platform,
	})) {
		const runner = await run({
			pgPool: pool,
			noHandleSignals: true,
			pollInterval: 250,
			parsedCronItems: [],
			...lane,
		});
		runners.push(runner);
		runner.promise.catch(() => {
			console.error("Worker runner unavailable");
			void shutdown(1);
		});
	}

	health = startWorkerHealth(pool);
	notificationProducer = startNotificationProducer(pool, { encryptionKey: config.encryptionKey, publicUrl: config.publicUrl });
	licenseProducer = startLicenseProducer(pool);
	if (config.billing) billingProducer = startBillingProducer(pool, config.billing);
	retentionProducer = startRetentionProducer(pool, config, { resolveConfig: currentConfig });
	targetProber = startTargetProber(pool, config.encryptionKey);
	waitingWaker = startWaitingWaker(pool);
	healthServer.listen(Number(process.env.PORT ?? 8081), "0.0.0.0");
	process.on("SIGTERM", () => void shutdown(0));
	process.on("SIGINT", () => void shutdown(0));
} catch {
	console.error("Worker startup failed; check database migration, executor compatibility/readiness, hosted executor runtime and server configuration");
	await shutdown(1);
}
