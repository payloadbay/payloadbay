import { readFileSync, existsSync } from "node:fs";

/** Seconds per test (browser, keyed `file › title`) or per file (node, keyed by path), recorded from CI runs. */
export type Durations = Record<string, Record<string, number>>;

export const durationsFile = "tests/config/durations.json";

export function loadDurations(path = durationsFile): Durations {
	return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Durations) : {};
}

/** Seconds an item without a recorded duration is assumed to take: the mean of the recorded ones, or one second when none is known. */
export function fallbackSeconds(items: string[], known: Record<string, number>) {
	const recorded = items.map((item) => known[item]).filter((value): value is number => Number.isFinite(value));

	return recorded.length ? recorded.reduce((sum, value) => sum + value, 0) / recorded.length : 1;
}

/**
 * Split items into `total` groups of roughly equal duration: longest first, each into the lightest group.
 * Ties break by name, so every job in a run computes the same plan from the same inputs. Items without a
 * recorded duration weigh the mean of the recorded ones, which degrades to an even split by count.
 */
export function planShards(items: string[], total: number, known: Record<string, number> = {}, extra: Record<string, number> = {}) {
	const fallback = fallbackSeconds(items, known);

	const weight = (item: string) => (known[item] ?? fallback) + (extra[item] ?? 0);

	const groups = Array.from({ length: total }, () => ({ load: 0, items: [] as string[] }));
	for (const item of [...items].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b))) {
		const lightest = groups.reduce((best, group) => (group.load < best.load ? group : best));
		lightest.items.push(item);
		lightest.load += weight(item);
	}

	return groups.map((group) => ({ load: group.load, items: group.items.sort((a, b) => a.localeCompare(b)) }));
}

/**
 * Node files that build the web app first are kept together, so only one shard pays for the build; the group is
 * weighed with the build time. Returns the files each shard runs.
 */
export function planNodeShards(files: string[], buildConsumers: string[], total: number, known: Record<string, number>, buildSeconds = 190) {
	const consumers = files.filter((file) => buildConsumers.includes(file));
	const others = files.filter((file) => !buildConsumers.includes(file));
	const group = "build consumers";
	const weights = { ...known, [group]: consumers.reduce((sum, file) => sum + (known[file] ?? fallbackSeconds(others, known)), 0) };
	const plan = planShards(consumers.length ? [...others, group] : others, total, weights, consumers.length ? { [group]: buildSeconds } : {});

	return plan.map((entry) => files.filter((file) => entry.items.includes(file) || (entry.items.includes(group) && consumers.includes(file))));
}

/** Test titles from `playwright test --list`: `file:line:column › describe › title` becomes `file › describe › title`. */
export function listedTests(output: string) {
	return output
		.split("\n")
		.filter((line) => line.startsWith("  ") && / › /.test(line))
		.map((line) => ({ line: line.trim(), key: line.trim().replace(/:\d+:\d+ › /, " › ") }));
}

const entities: Record<string, string> = {
	"&amp;": "&",
	"&lt;": "<",
	"&gt;": ">",
	"&quot;": '"',
	"&apos;": "'",
};

/** Seconds per `file › title` from a Playwright JUnit report. */
export function junitDurations(xml: string) {
	const result: Record<string, number> = {};
	for (const match of xml.matchAll(/<testcase name="([^"]*)" classname="([^"]*)" time="([\d.]+)"/g)) {
		const decode = (value: string) => value.replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => entities[entity]);

		result[decode(match[2]) + " › " + decode(match[1])] = Math.round(Number(match[3]) * 10) / 10;
	}

	return result;
}
