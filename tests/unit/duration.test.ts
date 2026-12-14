import { expect, test } from "bun:test";
import { durationUnits, formatDuration, splitDuration } from "../../apps/web/src/app/lib/duration.ts";

test("a duration reads in the largest unit that divides it evenly", () => {
	expect(splitDuration(3600, Object.values(durationUnits))).toEqual({ unit: durationUnits.hours, value: 1 });
	expect(splitDuration(90, Object.values(durationUnits))).toEqual({ unit: durationUnits.seconds, value: 90 });
	expect(splitDuration(86400, [durationUnits.minutes, durationUnits.hours])).toEqual({ unit: durationUnits.hours, value: 24 });
	expect(splitDuration(45, [durationUnits.minutes, durationUnits.hours])).toEqual({ unit: durationUnits.minutes, value: 0.75 });
});

test("durations are described in plain language", () => {
	expect(formatDuration(15)).toBe("15 seconds");
	expect(formatDuration(60)).toBe("1 minute");
	expect(formatDuration(7200)).toBe("2 hours");
	expect(formatDuration(86400)).toBe("1 day");
	expect(formatDuration(5400)).toBe("90 minutes");
});

test("header lines become a header map and bad lines name the line", async () => {
	const { parseHeaderLines } = await import("../../apps/web/src/app/lib/header-lines.ts");
	expect(parseHeaderLines("Authorization: Bearer abc\n\nX-Env:  preview ")).toEqual({ headers: { Authorization: "Bearer abc", "X-Env": "preview" } });
	expect(parseHeaderLines("")).toEqual({ headers: {} });
	expect(parseHeaderLines("ok: 1\nno colon here").error).toContain("Line 2");
	expect(parseHeaderLines(": value").error).toContain("Line 1");
});

test("rule sentences use one wording for spans everywhere", async () => {
	const { formatSpan, ruleSentence } = await import("../../apps/web/src/app/lib/format.ts");
	expect(formatSpan(600)).toBe("10 minutes");
	expect(formatSpan(3600)).toBe("1 hour");
	expect(formatSpan(86400)).toBe("1 day");
	expect(formatSpan(45)).toBe("45 seconds");
	expect(ruleSentence({ count: 5, windowSeconds: 600 })).toBe("5 operations fail within 10 minutes");
	expect(ruleSentence({ count: 1, windowSeconds: 300 })).toBe("1 operation fails within 5 minutes");
});
