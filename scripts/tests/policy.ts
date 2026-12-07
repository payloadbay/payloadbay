import { resolve } from "node:path";

export const testLanes = ["unit", "component", "node", "executor", "browser", "performance", "deployment"] as const;

export function validateInventory(files: string[], owners: Record<string, string>) {
	for (const file of files) if (!owners[file]) throw new Error(`Unowned test: ${file}`);
	for (const [file, lane] of Object.entries(owners)) {
		if (!files.includes(file)) throw new Error(`Missing test: ${file}`);
		if (!testLanes.some((known) => known === lane)) throw new Error(`Unknown test lane: ${lane} (${file})`);
	}

	return files;
}

/**
 * Select the registered tests affected by changed paths. A path matches tests that
 * are, or import, it. The optional resolver adds tests the import graph cannot see
 * (for example browser specs for interface sources) or marks a path as affecting no
 * test. A path nothing can place selects every test: unknown impact is never skipped.
 * Without a resolver an empty change list or unplaced path selects the full inventory.
 */
export function selectAffected(changed: string[], files: string[], dependencies: Record<string, string[]>, resolve?: (path: string) => string[] | "none" | undefined) {
	const selected = new Set<string>();
	if (!changed.length) return files;
	for (const path of changed) {
		const matches = files.filter((file) => file === path || dependencies[file]?.includes(path));
		const resolved = resolve?.(path);
		if (resolved === "none" && !matches.length) continue;
		const extra = Array.isArray(resolved) ? resolved.filter((file) => files.includes(file)) : [];
		if (!matches.length && !extra.length) return files;
		for (const file of [...matches, ...extra]) selected.add(file);
	}

	return files.filter((file) => selected.has(file));
}

export function assertNonemptyRun(runner: string, output: string) {
	const pass = runner === "bun" ? output.match(/(?:^|\n)\s*(\d+) pass(?:\n|\s)/) : output.match(/# pass (\d+)/);
	const fail = runner === "bun" ? output.match(/(?:^|\n)\s*(\d+) fail(?:\n|\s)/) : output.match(/# fail (\d+)/);
	if (!pass || Number(pass[1]) === 0) throw new Error("No passing tests; empty selection is not success");
	if (!fail || Number(fail[1]) !== 0) throw new Error("Failures in test report");

	return Number(pass[1]);
}

export function checkCoverage(lcov: string, required: string[], threshold: number | { lines: number; functions: number }) {
	const minimum = typeof threshold === "number" ? { lines: threshold, functions: threshold } : threshold;
	if (!minimum || [minimum.lines, minimum.functions].some((value) => !Number.isFinite(value) || value < 0 || value > 1)) throw new Error("Invalid coverage threshold");
	const records = lcov.split("end_of_record").filter((record) => record.includes("SF:"));
	const paths = records.map((record) => resolve(record.match(/SF:(.+)/)![1]));
	for (const file of required) if (!paths.includes(resolve(file))) throw new Error(`Missing coverage: ${file}`);
	let lf = 0;
	let lh = 0;
	let fnf = 0;
	let fnh = 0;
	for (const record of records) {
		const value = (key: string) => Number(record.match(new RegExp(`(?:^|\\n)${key}:(\\d+)`))?.[1] ?? 0);

		const path = record.match(/SF:(.+)/)![1];
		const label = path.startsWith("data:") ? "compiled test module" : path;
		if (value("LF") && value("LH") / value("LF") < minimum.lines) throw new Error(`${label}: Line coverage below ${minimum.lines}`);
		if (value("FNF") && value("FNH") / value("FNF") < minimum.functions) throw new Error(`${label}: Function coverage below ${minimum.functions}`);

		lf += value("LF");
		lh += value("LH");
		fnf += value("FNF");
		fnh += value("FNH");
	}

	if (!lf) throw new Error("No line coverage");
	const lines = lh / lf;
	const functions = fnf ? fnh / fnf : 1;
	if (lines < minimum.lines) throw new Error(`Line coverage ${lines} below ${minimum.lines}`);
	if (functions < minimum.functions) throw new Error(`Function coverage ${functions} below ${minimum.functions}`);

	return { lines, functions };
}
