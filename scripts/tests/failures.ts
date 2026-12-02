export type Failure = { lane: string; file: string; name?: string };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Regular expression matching exactly the named tests, for a runner's name filter. */
export function namePattern(names: string[]) {
	return names.length === 1 ? escape(names[0]) : `(${names.map(escape).join("|")})`;
}

/**
 * Extract failed tests from a lane's output so they can be rerun alone. Browser and
 * Bun output identifies the test; Node's runner is recorded by file because its
 * top-level entries are files. A failing lane whose output cannot be read records
 * every selected file, so a rerun is never silently empty.
 */
export function parseFailures(lane: string, report: string, selected: string[]): Failure[] {
	const found: Failure[] = [];
	if (lane === "browser") {
		for (const match of report.matchAll(/^\s*✘\s+\d+\s+(\S+?\.spec\.ts):\d+:\d+ › (.*?) \(\d[\d.]*m?s\)\s*$/gm)) found.push({ lane, file: match[1], name: match[2] });
	} else if (lane === "unit") {
		let file: string | undefined;
		for (const line of report.split("\n")) {
			const heading = line.match(/^(tests\/\S+\.ts):\s*$/);
			if (heading) file = heading[1];
			const failed = line.match(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?\s*$/);
			if (failed && file) found.push({ lane, file, name: failed[1] });
		}
	} else {
		for (const match of report.matchAll(/^not ok \d+ - (.+?)\s*$/gm)) {
			const file = selected.find((candidate) => match[1] === candidate || match[1].endsWith("/" + candidate));
			if (file) found.push({ lane, file });
		}
	}

	const unique = new Map(found.map((failure) => [failure.file + "\0" + (failure.name ?? ""), failure]));
	if (!unique.size) return selected.map((file) => ({ lane, file }));

	return [...unique.values()];
}

/** Group failures by file into runner invocations. A file with any unnamed failure reruns whole. */
export function rerunPlan(failures: Failure[]) {
	const byFile = new Map<string, { names: string[]; whole: boolean }>();
	for (const failure of failures) {
		const entry = byFile.get(failure.file) ?? { names: [], whole: false };
		if (failure.name) entry.names.push(failure.name);
		else entry.whole = true;
		byFile.set(failure.file, entry);
	}

	return [...byFile].map(([file, entry]) => ({ file, pattern: entry.whole || !entry.names.length ? undefined : namePattern([...new Set(entry.names)]) }));
}
