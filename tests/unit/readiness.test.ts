import { expect, test } from "bun:test";
import { cachedReadiness, evaluateReadiness } from "../../packages/domain/src/readiness.ts";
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
	expect((await probe("recent", "degraded")).ready).toBe(true);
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
