import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { gvisorVersionSignature, observeRuntime, requireIsolation } from "../../apps/executor/src/runtime-probe.ts";
import { executorIsolation, readExecutorRuntime, readServerConfig } from "../../packages/domain/src/config.ts";
import { compileSource, executeSource } from "../../packages/domain/src/executor-client.ts";
import { probeExecutor } from "../../packages/domain/src/installation.ts";
import { executorHealthSchema } from "../../packages/contracts/src/installation.ts";
import { executorRuntime, validateRuntime } from "../../scripts/tests/runtime.ts";

const base = { executorUrl: "http://127.0.0.1:1", executorToken: "fixture-executor-token-32-characters" };
const options = { stage: "processing" as const, bundle: "export default 1", input: {} };

test("executor runtime defaults to runc and accepts only the allowlist", () => {
	expect(readExecutorRuntime({})).toBe("runc");
	expect(readExecutorRuntime({ PAYLOADBAY_EXECUTOR_RUNTIME: " " })).toBe("runc");
	expect(readExecutorRuntime({ PAYLOADBAY_EXECUTOR_RUNTIME: "runsc" })).toBe("runsc");
	expect(readExecutorRuntime({ PAYLOADBAY_EXECUTOR_RUNTIME: "kata" })).toBe("kata");
	for (const value of ["gvisor", "runsc2", "nvidia", "RUNC", "runc;--privileged"]) expect(() => readExecutorRuntime({ PAYLOADBAY_EXECUTOR_RUNTIME: value })).toThrow("Server configuration requires attention");
});

test("server configuration carries the validated runtime", () => {
	const env = {
		DATABASE_URL: "postgres://fixture:fixture@localhost/fixture",
		PUBLIC_URL: "http://localhost:3000",
		SMTP_HOST: "127.0.0.1",
		SMTP_PORT: "25",
		SMTP_FROM: "fixture@example.test",
		BETTER_AUTH_SECRET: "fixture-auth-secret-32-characters",
		PAYLOADBAY_ENCRYPTION_KEY: "fixture-encryption-key-32-characters",
		PAYLOADBAY_BOOTSTRAP_SECRET: "fixture-bootstrap-key-32-characters",
		PAYLOADBAY_EXECUTOR_TOKEN: "fixture-executor-token-32-characters",
		PAYLOADBAY_BROKER_SECRET: "fixture-broker-secret-32-characters",
	};
	expect(readServerConfig({ ...env, PAYLOADBAY_EXECUTOR_RUNTIME: "kata" }).executorMode).toBe("kata");
	expect(() => readServerConfig({ ...env, PAYLOADBAY_EXECUTOR_RUNTIME: "gvisor" })).toThrow("Server configuration requires attention");
});

test("isolation posture requires a hardened runtime only for hosted instances", () => {
	expect(executorIsolation({ deploymentMode: "hosted", executorMode: "runc" })).toBe("degraded");
	expect(executorIsolation({ deploymentMode: "hosted", executorMode: "runsc" })).toBe("hardened");
	expect(executorIsolation({ deploymentMode: "hosted", executorMode: "kata" })).toBe("hardened");
	expect(executorIsolation({ deploymentMode: "self-hosted", executorMode: "runc" })).toBe("standard");
	expect(executorIsolation({ deploymentMode: "self-hosted", executorMode: "runsc" })).toBe("hardened");
	expect(executorIsolation({ deploymentMode: "hosted", executorMode: "runc", executorEnabled: false })).toBe("not_applicable");
	expect(executorIsolation({ deploymentMode: "hosted", executorMode: null })).toBe("not_applicable");
	expect(executorIsolation({ executorMode: "runc" })).toBe("standard");
});

test("a hosted instance on runc refuses to compile or execute without contacting the executor", async () => {
	const hosted = { ...base, deploymentMode: "hosted" as const, executorMode: "runc" as const };
	await expect(executeSource(hosted, options)).rejects.toMatchObject({ code: "executor_isolation_required", status: 503 });
	await expect(compileSource(hosted, {})).rejects.toMatchObject({ code: "executor_isolation_required", status: 503 });
});

test("hardened hosted and standard self-hosted configurations pass the isolation guard", async () => {
	// Port 1 refuses connections, so reaching executor_unavailable proves the guard allowed the call.
	await expect(executeSource({ ...base, deploymentMode: "hosted", executorMode: "runsc" }, options)).rejects.toMatchObject({ code: "executor_unavailable" });
	await expect(executeSource({ ...base, deploymentMode: "self-hosted", executorMode: "runc" }, options)).rejects.toMatchObject({ code: "executor_unavailable" });
	await expect(compileSource({ ...base, deploymentMode: "hosted", executorMode: "kata" }, {})).rejects.toMatchObject({ code: "compiler_unavailable" });
	await expect(
		executeSource(
			{
				...base,
				executorEnabled: false,
				deploymentMode: "hosted",
				executorMode: "runc",
			},
			options,
		),
	).rejects.toMatchObject({ code: "executor_disabled" });
});

function health(configuredMode: string, ready = true) {
	return Bun.serve({
		port: 0,
		fetch: () =>
			Response.json({
				protocolVersion: 1,
				sdkVersion: "1",
				compatibilityDate: "2026-07-01",
				ready,
				runtime: "workerd",
				configuredMode,
				hostAttestation: false,
			}),
	});
}

test("executor probe reports degraded for hosted runc and ready for hardened or self-hosted", async () => {
	const runc = health("runc");
	const runsc = health("runsc");
	const kata = health("kata");
	const notReady = health("runc", false);
	try {
		const url = (server: { port?: number }) => `http://127.0.0.1:${server.port}`;

		expect(await probeExecutor({ executorUrl: url(runc), deploymentMode: "hosted" })).toMatchObject({ state: "degraded", isolation: "degraded", configuredMode: "runc" });
		expect(await probeExecutor({ executorUrl: url(runc) })).toMatchObject({ state: "degraded" });
		expect(await probeExecutor({ executorUrl: url(runc), deploymentMode: "self-hosted" })).toMatchObject({ state: "ready", isolation: "standard" });
		expect(await probeExecutor({ executorUrl: url(runsc), deploymentMode: "hosted" })).toMatchObject({ state: "ready", isolation: "hardened", configuredMode: "runsc" });
		expect(await probeExecutor({ executorUrl: url(kata), deploymentMode: "hosted" })).toMatchObject({ state: "ready", isolation: "hardened", configuredMode: "kata" });
		expect(await probeExecutor({ executorUrl: url(notReady), deploymentMode: "hosted" })).toMatchObject({ state: "not_ready" });
		expect(await probeExecutor({ executorUrl: "http://127.0.0.1:1", deploymentMode: "hosted" })).toMatchObject({ state: "unavailable", isolation: "not_applicable" });
		expect(await probeExecutor({ executorUrl: url(runc), executorEnabled: false })).toMatchObject({ state: "disabled", isolation: "not_applicable" });
	} finally {
		for (const server of [runc, runsc, kata, notReady]) await server.stop(true);
	}
});

test("executor health accepts the allowlist and rejects other runtimes", () => {
	const reply = {
		protocolVersion: 1,
		sdkVersion: "1",
		compatibilityDate: "2026-07-01",
		ready: true,
		runtime: "workerd",
		hostAttestation: false,
	};
	for (const configuredMode of ["runc", "runsc", "kata"]) expect(executorHealthSchema.safeParse({ ...reply, configuredMode }).success).toBe(true);
	expect(executorHealthSchema.safeParse({ ...reply, configuredMode: "gvisor" }).success).toBe(false);
});

test("deployment preflight accepts kata and fails without silent fallback", () => {
	expect(executorRuntime("kata")).toBe("kata");
	expect(() => executorRuntime("gvisor")).toThrow("one of runc, runsc, kata");
	expect(validateRuntime("kata", { kata: {}, runc: {} })).toBe("kata");
	expect(() => validateRuntime("kata", { runc: {} })).toThrow("not registered");
});

const gvisorVersion = "Linux version 4.19.0-gvisor #1 SMP Sun Jan 10 15:06:54 PST 2016\n";
const futureGvisorVersion = "Linux version 6.1.0-gvisor #1 SMP Sun Jan 10 15:06:54 PST 2016\n";
const lookalikeVersions = [
	"Linux version 4.4.0 #1 SMP Sun Jan 10 15:06:54 PST 2016\n",
	"Linux version 5.15.0-generic #1 SMP Sun Jan 10 15:06:54 PST 2016\n",
	"Linux version 4.4.0-gvisor-evil #1 SMP Sun Jan 10 15:06:54 PST 2016\n",
	"Linux version 4.19.0-gvisor #1 SMP Sun Jan 10 15:06:54 PST 2017\n",
	"Linux version 4.19.0-gvisor #1 SMP Sun Jan 10 15:06:54 PST 2016 extra\n",
	"Linux version 6.12.0-gvisor (builder@host) #1 SMP Sun Jan 10 15:06:54 PST 2016\n",
	"prefix Linux version 4.4.0 #1 SMP Sun Jan 10 15:06:54 PST 2016\n",
];
const hostVersion = "Linux version 6.12.118+deb13-amd64 (debian-kernel@lists.debian.org) #1 SMP PREEMPT_DYNAMIC Debian 6.12.118-1\n";

const sources = (procVersion: string, kernelLog = "") => ({ procVersion: async () => procVersion, kernelLog: async () => kernelLog });

test("runtime observation recognizes gVisor from the fixed kernel identity or its kernel log, and never guesses otherwise", async () => {
	expect(await observeRuntime("runsc", sources(gvisorVersion))).toBe("gvisor");
	expect(await observeRuntime("runsc", sources(futureGvisorVersion))).toBe("gvisor");
	expect(await observeRuntime("runsc", sources(gvisorVersion.trim()))).toBe("gvisor");
	for (const lookalike of lookalikeVersions) expect(await observeRuntime("runsc", sources(lookalike))).toBe("none");
	expect(await observeRuntime("runsc", sources(hostVersion, "[    0.000000] Starting gVisor...\n"))).toBe("gvisor");
	expect(await observeRuntime("runsc", sources(hostVersion))).toBe("none");
	expect(await observeRuntime("runc", sources(hostVersion))).toBe("none");
	expect(await observeRuntime("runsc", sources(""))).toBe("none");
	expect(await observeRuntime("kata", sources(hostVersion))).toBe("unverified");
});

test("a hosted executor configured for runsc refuses to start unless gVisor is observed", async () => {
	await expect(requireIsolation({ deploymentMode: "hosted", configured: "runsc", sources: sources(hostVersion) })).rejects.toThrow("not running under gVisor");
	expect(await requireIsolation({ deploymentMode: "hosted", configured: "runsc", sources: sources(gvisorVersion) })).toBe("gvisor");
	expect(await requireIsolation({ deploymentMode: "hosted", configured: "kata", sources: sources(hostVersion) })).toBe("unverified");
	// A self-hosted operator is told what was observed rather than refused.
	expect(await requireIsolation({ deploymentMode: "self-hosted", configured: "runsc", sources: sources(hostVersion) })).toBe("none");
	expect(await requireIsolation({ configured: "runc", sources: sources(hostVersion) })).toBe("none");
});

test("the executor health response and the installation probe carry the observed runtime", async () => {
	const reply = {
		protocolVersion: 1,
		sdkVersion: "1",
		compatibilityDate: "2026-07-01",
		ready: true,
		runtime: "workerd",
		configuredMode: "runsc",
		hostAttestation: false,
	};
	expect(executorHealthSchema.safeParse(reply).success).toBe(true);
	for (const observedRuntime of ["gvisor", "none", "unverified"]) expect(executorHealthSchema.safeParse({ ...reply, observedRuntime }).success).toBe(true);
	expect(executorHealthSchema.safeParse({ ...reply, observedRuntime: "runsc" }).success).toBe(false);
	const server = Bun.serve({ port: 0, fetch: () => Response.json({ ...reply, observedRuntime: "gvisor" }) });
	const legacy = Bun.serve({ port: 0, fetch: () => Response.json(reply) });
	try {
		expect(await probeExecutor({ executorUrl: `http://127.0.0.1:${server.port}`, deploymentMode: "hosted" })).toMatchObject({ state: "ready", isolation: "hardened", observedRuntime: "gvisor" });
		expect(await probeExecutor({ executorUrl: `http://127.0.0.1:${legacy.port}`, deploymentMode: "hosted" })).toMatchObject({ state: "ready", observedRuntime: null });
		expect(await probeExecutor({ executorUrl: "http://127.0.0.1:1", deploymentMode: "hosted" })).toMatchObject({ observedRuntime: null });
		expect(await probeExecutor({ executorUrl: "http://127.0.0.1:1", executorEnabled: false })).toMatchObject({ observedRuntime: null });
	} finally {
		await server.stop(true);
		await legacy.stop(true);
	}
});

test("the host verification script checks for the same gVisor signature as the executor", () => {
	const script = readFileSync("scripts/deploy/verify-gvisor-host.sh", "utf8");
	expect(script).toContain(`gvisor_version_pattern='${gvisorVersionSignature.source}'`);
	expect(gvisorVersionSignature.test(gvisorVersion.trim())).toBe(true);
	expect(gvisorVersionSignature.test(futureGvisorVersion.trim())).toBe(true);
	expect(gvisorVersionSignature.test(hostVersion)).toBe(false);
	// The shell check uses the same pattern as an extended regular expression; confirm it agrees on every sample.
	const pattern = /gvisor_version_pattern='([^']+)'/.exec(script)?.[1] ?? "";
	for (const [sample, expected] of [[gvisorVersion, true], [futureGvisorVersion, true], [hostVersion, false], ...lookalikeVersions.map((value) => [value, false] as const)] as const) {
		const matched = spawnSync("bash", ["-c", '[[ "$1" =~ $2 ]]', "bash", sample.trim(), pattern]).status === 0;
		expect(matched).toBe(expected);
	}

	expect(script.replace(/^\s*#.*$/gm, "")).not.toMatch(/\bsudo\b/);
});
