import { executorRuntimes, type ExecutorRuntime } from "../../packages/contracts/src/installation.ts";

export function executorRuntime(value?: string): ExecutorRuntime {
	if (value && !(executorRuntimes as readonly string[]).includes(value)) throw Error(`PAYLOADBAY_EXECUTOR_RUNTIME must be one of ${executorRuntimes.join(", ")}`);

	return (value || "runc") as ExecutorRuntime;
}

export function validateRuntime(value: string, runtimes: Record<string, unknown>) {
	const selected = executorRuntime(value);
	if (!runtimes[selected]) throw Error(`Selected executor runtime ${selected} is not registered on this Docker host. Install and register it (see docs/deployment/executor.md), or set PAYLOADBAY_EXECUTOR_RUNTIME=runc and recreate/redeploy. Set PAYLOADBAY_EXECUTOR_RUNTIME=runc for standard Docker isolation. No automatic fallback.`);

	return selected;
}
