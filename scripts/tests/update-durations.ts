import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { durationsFile, junitDurations, loadDurations } from "./shards.ts";

/**
 * Refresh tests/config/durations.json from the artifacts of a CI run:
 *   gh run download <run> -p 'ci-browser-*' -p 'ci-node-*' -D <dir> && bun scripts/tests/update-durations.ts <dir>
 * Browser shards contribute per-test seconds (junit.xml), node shards per-file seconds (durations.json).
 */
const folder = process.argv[2];
if (!folder) throw Error("Provide the directory of downloaded CI artifacts");
const durations = loadDurations();
const next: typeof durations = { browser: { ...durations.browser }, node: { ...durations.node } };
for (const name of readdirSync(resolve(folder), { recursive: true }) as string[]) {
	const path = resolve(folder, name);
	if (name.endsWith("/browser/junit.xml")) Object.assign(next.browser, junitDurations(readFileSync(path, "utf8")));
	else if (name.endsWith("/node/durations.json")) Object.assign(next.node, JSON.parse(readFileSync(path, "utf8")));
}

const sorted = Object.fromEntries(Object.entries(next).map(([lane, entries]) => [lane, Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)))]));
writeFileSync(durationsFile, JSON.stringify(sorted, null, "\t") + "\n");
console.log(`Recorded ${Object.keys(sorted.browser).length} browser tests and ${Object.keys(sorted.node).length} node files in ${durationsFile}`);
