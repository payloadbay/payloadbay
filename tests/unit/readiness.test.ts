import { expect, test } from "bun:test";
import { cachedReadiness, evaluateReadiness, readInstallationReadiness, readinessExecutorState } from "../../packages/domain/src/readiness.ts";
import { executorCompatibility } from "../../packages/contracts/src/compatibility.ts";
import { openApiDocument } from "../../packages/contracts/src/openapi.ts";
import type { InstallationReadiness } from "../../packages/contracts/src/installation.ts";

const now = () => new Date("2026-12-20T00:00:00.000Z");

test("readiness needs the database, a recent worker and a usable executor", async () => {
	const probe = (worker: "recent" | "not_seen", executor: InstallationReadiness["executor"]) => evaluateReadiness({ worker: async () => worker, executor: async () => executor, now });

	expect(await probe("recent", "ready")).toEqual({
		ready: true,
		checkedAt: "2026-12-20T00:00:00.000Z",
		database: "available",
		worker: "recent",
		executor: "ready",
	});
	expect((await probe("recent", "disabled")).ready).toBe(true);
	expect((await probe("recent", "degraded")).ready).toBe(false);
	expect((await probe("not_seen", "ready")).ready).toBe(false);
	for (const executor of ["not_ready", "unavailable"] as const) expect((await probe("recent", executor)).ready).toBe(false);
});

test("a failed database read reports the database unavailable and the worker unknown", async () => {
	const result = await evaluateReadiness({
		worker: () => Promise.reject(Error("connection refused at 10.0.0.5")),
		executor: () => Promise.reject(Error("boom")),
		now,
	});

	expect(result).toEqual({
		ready: false,
		checkedAt: "2026-12-20T00:00:00.000Z",
		database: "unavailable",
		worker: "unknown",
		executor: "unavailable",
	});
	expect(JSON.stringify(result)).not.toContain("10.0.0.5");
});

test("readiness answers are shared for the cache window and a failed read is not reused", async () => {
	let clock = 0;
	let calls = 0;
	let fail = false;
	const read = cachedReadiness(
		async () => {
			calls += 1;
			if (fail) throw Error("failed");

			return {
				ready: true,
				checkedAt: now().toISOString(),
				database: "available",
				worker: "recent",
				executor: "ready",
			};
		},
		5000,
		() => clock,
	);

	await Promise.all([read(), read(), read()]);
	expect(calls).toBe(1);
	clock = 4999;
	await read();
	expect(calls).toBe(1);
	clock = 5000;
	fail = true;
	await expect(read()).rejects.toThrow("failed");
	expect(calls).toBe(2);
	fail = false;
	await read();
	expect(calls).toBe(3);
});

test("the readiness operation is public and documents 200 and 503", () => {
	const operation = (openApiDocument().paths as Record<string, Record<string, { security: unknown[]; responses: Record<string, unknown> }>>)["/api/v1/health/ready"].get;

	expect(operation.security).toEqual([]);
	expect(Object.keys(operation.responses)).toEqual(expect.arrayContaining(["200", "503"]));
});

test("a hosted executor must be observed running under gVisor", () => {
	expect(readinessExecutorState({ state: "ready", observedRuntime: "gvisor" }, "hosted")).toBe("ready");
	for (const observedRuntime of ["none", "unverified", null] as const) expect(readinessExecutorState({ state: "ready", observedRuntime }, "hosted")).toBe("degraded");
	expect(readinessExecutorState({ state: "ready", observedRuntime: "none" }, "self-hosted")).toBe("ready");
	for (const state of ["not_ready", "unavailable", "disabled", "degraded"] as const) expect(readinessExecutorState({ state, observedRuntime: null }, "hosted")).toBe(state);
});

test("readiness follows the executor's own health answer", async () => {
	let answer: { status: number; body: Record<string, unknown> } = { status: 200, body: {} };
	const server = Bun.serve({ port: 0, fetch: () => Response.json(answer.body, { status: answer.status }) });

	const health = (ready: boolean, configuredMode: string, observedRuntime: string) => ({
		...executorCompatibility,
		ready,
		runtime: "workerd",
		configuredMode,
		observedRuntime,
		hostAttestation: false,
	});

	const pool = { query: async () => ({ rows: [{ recent: true }] }) } as never;

	const read = (deploymentMode: "hosted" | "self-hosted", executorUrl = server.url.href) => readInstallationReadiness(pool, { executorUrl, executorEnabled: true, deploymentMode });

	try {
		answer = { status: 200, body: health(true, "runsc", "gvisor") };
		expect(await read("hosted")).toMatchObject({ ready: true, executor: "ready" });
		answer = { status: 503, body: health(false, "runsc", "gvisor") };
		expect(await read("hosted")).toMatchObject({ ready: false, executor: "not_ready" });
		answer = { status: 200, body: health(true, "runsc", "none") };
		expect(await read("hosted")).toMatchObject({ ready: false, executor: "degraded" });
		answer = { status: 200, body: health(true, "runc", "none") };
		expect(await read("hosted")).toMatchObject({ ready: false, executor: "degraded" });
		expect(await read("self-hosted")).toMatchObject({ ready: true, executor: "ready" });
	} finally {
		server.stop(true);
	}

	expect(await read("hosted", "http://127.0.0.1:1")).toMatchObject({ ready: false, executor: "unavailable" });
	expect(await readInstallationReadiness(pool, { executorUrl: "http://127.0.0.1:1", executorEnabled: false, deploymentMode: "hosted" })).toMatchObject({ ready: true, executor: "disabled" });
});
