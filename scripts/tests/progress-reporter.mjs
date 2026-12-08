import { relative } from "node:path";

const label = (data) => `${relative(process.cwd(), data.file ?? "").replaceAll("\\", "/")} :: ${data.name}`;

/**
 * node:test reporter that names every top-level test as it starts and finishes, so a run that goes
 * quiet shows which file and test it is waiting in. Lines start with "[test]" for the runner to parse.
 */
export default async function* reporter(source) {
	const files = new Set();
	for await (const event of source) {
		const { data } = event;
		if (!data?.file || data.nesting !== 0) continue;
		if (event.type === "test:start") {
			const file = relative(process.cwd(), data.file).replaceAll("\\", "/");
			if (!files.has(file)) {
				files.add(file);
				yield `[test] file ${file}\n`;
			}

			yield `[test] start ${label(data)}\n`;
		} else if (event.type === "test:pass" || event.type === "test:fail") {
			yield `[test] ${event.type === "test:pass" ? "pass " : "FAIL "} ${label(data)} (${(data.details.duration_ms / 1000).toFixed(1)}s)\n`;
		}
	}
}
