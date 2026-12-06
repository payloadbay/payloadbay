import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { ExecutorRuntime, ObservedRuntime } from "../../../packages/contracts/src/installation.ts";

/**
 * gVisor's sentry reports a fixed identity in /proc/version: a fake build date (Sun Jan 10 15:06:54 PST 2016) and a kernel release that
 * is 4.4.0 in older releases and `<x.y.z>-gvisor` (for example 4.19.0-gvisor) in current ones. The whole line must match, so a host
 * kernel, a runc container (which shows the host kernel) or a lookalike with another release does not. The container runtime itself is
 * chosen before this process starts, so this only looks at what the process can see from inside. Keep scripts/deploy/verify-gvisor-host.sh
 * in step with this pattern (a test compares them); it uses [0-9] rather than \d so that both accept the same text.
 */
export const gvisorVersionSignature = /^Linux version (4\.4\.0|[0-9]+\.[0-9]+\.[0-9]+-gvisor) #1 SMP Sun Jan 10 15:06:54 PST 2016$/;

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
	if (gvisorVersionSignature.test(version.trim())) return "gvisor";
	if (gvisorLogSignature.test(await sources.kernelLog())) return "gvisor";

	return "none";
}

/** Throws when a hosted deployment cannot prove the runtime it was configured with. Returns the observation otherwise. */
export async function requireIsolation(input: { deploymentMode?: string; configured: ExecutorRuntime; sources?: RuntimeSources }): Promise<ObservedRuntime> {
	const observed = await observeRuntime(input.configured, input.sources);
	if (input.deploymentMode === "hosted" && input.configured === "runsc" && observed !== "gvisor") throw Error("PAYLOADBAY_EXECUTOR_RUNTIME=runsc is configured, but this executor is not running under gVisor. Register runsc on the Docker host and recreate the executor with runtime: runsc");

	return observed;
}
