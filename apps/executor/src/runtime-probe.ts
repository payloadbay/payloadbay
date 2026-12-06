import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { ExecutorRuntime, ObservedRuntime } from "../../../packages/contracts/src/installation.ts";

/**
 * gVisor's sentry reports a fixed Linux 4.4.0 identity in /proc/version. The container runtime itself is chosen before this process
 * starts, so this only looks at what the process can see from inside.
 */
export const gvisorVersionSignature = /^Linux version 4\.4\.0 #1 SMP Sun Jan 10 15:06:54 PST 2016/m;

/** The sentry's own kernel log (`dmesg`) begins with this line. */
export const gvisorLogSignature = /Starting gVisor/;

export interface RuntimeSources {
	procVersion(): Promise<string>;
	kernelLog(): Promise<string>;
}

export const hostSources: RuntimeSources = {
	procVersion: () => readFile("/proc/version", "utf8").catch(() => ""),
	kernelLog: () =>
		new Promise((resolve) => {
			execFile("dmesg", { timeout: 2000, maxBuffer: 1048576 }, (error, stdout) => resolve(error ? "" : stdout));
		}),
};

/**
 * Reports what the executor can observe about its own sandbox: `gvisor` when a gVisor signature is present, `none` when the configured
 * runtime is `runc` or no signature was found, and `unverified` for Kata, whose signature is not probed. This catches a runtime
 * setting that the container platform did not apply. It is not host attestation: a process that has already escaped could lie.
 */
export async function observeRuntime(configured: ExecutorRuntime, sources: RuntimeSources = hostSources): Promise<ObservedRuntime> {
	if (configured === "kata") return "unverified";
	const version = await sources.procVersion();
	if (gvisorVersionSignature.test(version)) return "gvisor";
	if (gvisorLogSignature.test(await sources.kernelLog())) return "gvisor";

	return "none";
}

/** Throws when a hosted deployment cannot prove the runtime it was configured with. Returns the observation otherwise. */
export async function requireIsolation(input: { deploymentMode?: string; configured: ExecutorRuntime; sources?: RuntimeSources }): Promise<ObservedRuntime> {
	const observed = await observeRuntime(input.configured, input.sources);
	if (input.deploymentMode === "hosted" && input.configured === "runsc" && observed !== "gvisor") throw Error("PAYLOADBAY_EXECUTOR_RUNTIME=runsc is configured, but this executor is not running under gVisor. Register runsc on the Docker host and recreate the executor with runtime: runsc");

	return observed;
}
