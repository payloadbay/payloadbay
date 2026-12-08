import { expect, test } from "bun:test";
import { laneLimits, runBounded } from "../../scripts/tests/bounded.ts";

const node = (script: string, limits: { totalMs?: number; idleMs?: number } = {}) =>
	runBounded("node", ["-e", script], {
		env: process.env,
		label: "node lane",
		totalMs: limits.totalMs ?? 30_000,
		idleMs: limits.idleMs ?? 30_000,
	});

test("a command that finishes reports its status and output", async () => {
	const result = await node("console.log('hello'); console.error('warn'); process.exit(3)");
	expect(result.status).toBe(3);
	expect(result.stdout).toContain("hello");
	expect(result.stderr).toContain("warn");
});

test("a command that goes quiet is killed and the test it was in is named", async () => {
	const started = Date.now();
	const result = await node("console.error('[test] file tests/integration/x.test.ts'); console.error('[test] start tests/integration/x.test.ts :: stuck test'); setInterval(() => {}, 1000)", { idleMs: 500 });
	expect(Date.now() - started).toBeLessThan(10_000);
	expect(result.status).not.toBe(0);
	expect(result.stderr).toContain("node lane printed nothing for");
	expect(result.stderr).toContain("tests/integration/x.test.ts :: stuck test");
});

test("a stall before any test starts is reported as a setup stall", async () => {
	const result = await node("setInterval(() => {}, 1000)", { idleMs: 300 });
	expect(result.status).not.toBe(0);
	expect(result.stderr).toContain("No test had started");
});

test("a command that keeps printing is still stopped at the total limit", async () => {
	const result = await node("setInterval(() => console.log('tick'), 50)", { totalMs: 600 });
	expect(result.status).not.toBe(0);
	expect(result.stderr).toContain("node lane exceeded");
});

test("finished tests are no longer reported as waiting", async () => {
	const result = await node("console.error('[test] start a.test.ts :: one'); console.error('[test] pass  a.test.ts :: one (0.1s)'); setInterval(() => {}, 1000)", { idleMs: 300 });
	expect(result.stderr).toContain("No test had started");
});

test("slow lanes get longer limits and the environment can override them", () => {
	expect(laneLimits("node", {}).idleMs).toBeLessThan(laneLimits("browser", {}).idleMs);
	expect(laneLimits("node", { PAB_TEST_IDLE_TIMEOUT_MS: "1000", PAB_TEST_LANE_TIMEOUT_MS: "2000" })).toEqual({ idleMs: 1000, totalMs: 2000 });
});
