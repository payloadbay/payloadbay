import test from "node:test";
import assert from "node:assert/strict";
import { cpuTimeMs } from "../../apps/executor/src/measure.ts";
import { computeMeter } from "../../packages/domain/src/compute-usage.ts";
import { formatMemoryTime } from "../../apps/web/src/app/lib/format.ts";

test("CPU time adds user and system ticks even when the command name contains spaces and brackets", () => {
	const counters = ["S", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 3, 99, 99].join(" ");
	assert.equal(cpuTimeMs(`42 (workerd) ${counters}`), 150);
	assert.equal(cpuTimeMs(`42 (odd ) name (x)) ${counters}`), 150);
	assert.equal(cpuTimeMs("unreadable"), 0);
});

test("the meter adds every measured run, failed ones included, and ignores unmeasured runs", async () => {
	const usage = { cpuMs: 20, wallMs: 50, memoryMibMs: 3000 };
	const meter = computeMeter(async (kind: string) => {
		if (kind === "failed") throw Object.assign(Error("deadline_exceeded"), { usage });
		if (kind === "unreachable") throw Error("executor_unavailable");

		return kind === "unmeasured" ? {} : { usage };
	});
	await meter.run("ok");
	await meter.run("unmeasured");
	await assert.rejects(meter.run("failed"), /deadline_exceeded/);
	await assert.rejects(meter.run("unreachable"), /executor_unavailable/);
	assert.deepEqual(meter.total(), {
		runs: 2,
		cpuMs: 40,
		wallMs: 100,
		memoryMibMs: 6000,
	});
});

test("memory time reads as GB-seconds first and GB-hours from one hour on", () => {
	assert.equal(formatMemoryTime(0), "0 GB-s");
	assert.equal(formatMemoryTime(6400), "0.0063 GB-s");
	assert.equal(formatMemoryTime(1024 * 1000 * 90), "90 GB-s");
	assert.equal(formatMemoryTime(1024 * 1000 * 5400), "1.5 GB-h");
});
