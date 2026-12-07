import { relative } from "node:path";

/** node:test reporter that writes seconds per test file (top-level tests only), for balancing CI shards. */
export default async function* reporter(source) {
	const files = {};
	for await (const event of source) {
		if ((event.type !== "test:pass" && event.type !== "test:fail") || event.data.nesting !== 0 || !event.data.file) continue;
		const file = relative(process.cwd(), event.data.file).replaceAll("\\", "/");
		files[file] = (files[file] ?? 0) + event.data.details.duration_ms / 1000;
	}

	yield JSON.stringify(Object.fromEntries(Object.entries(files).map(([file, seconds]) => [file, Math.round(seconds * 10) / 10])));
}
