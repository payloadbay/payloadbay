import { readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { resolve, relative, isAbsolute, sep } from "node:path";
import { execFileSync } from "node:child_process";
import ts from "typescript";
import type { CoverageMapData } from "istanbul-lib-coverage";
import { mergeNodeCoverage } from "./coverage.ts";
import { checkCoverage } from "./policy.ts";
import { registry } from "./inventory.ts";

type Threshold = number | { lines: number; functions: number };

export interface CoverageProvenance {
	owner: string;
	sourceSha: string;
	sourceRoot: string;
	dirty: boolean;
	complete: boolean;
	testCount: number;
	testFiles: string[];
	/** Present when the owner ran as one of several parallel jobs that each ran a part of the same test files. */
	shard?: {
		index: number;
		total: number;
		/** Tests or files in the whole plan. */ planned?: number;
		/** The tests or files this shard ran. */ ran?: string[];
	};
}

/** A sharded owner is complete only when every shard 1..total reported exactly once; an unsharded owner reports once. */
export function validateShards(owner: string, provenance: CoverageProvenance[]) {
	if (!provenance.length) throw Error("Expected one complete coverage owner: " + owner);
	if (provenance.every((value) => !value.shard)) {
		if (provenance.length !== 1) throw Error("Expected one complete coverage owner: " + owner);

		return;
	}

	const total = provenance[0].shard?.total;
	if (!Number.isInteger(total) || !total || total < 2 || provenance.some((value) => value.shard?.total !== total)) throw Error("Coverage shards of " + owner + " disagree about the shard count");
	const indexes = provenance.map((value) => value.shard?.index).sort((a, b) => (a ?? 0) - (b ?? 0));
	if (indexes.length !== total || indexes.some((index, position) => index !== position + 1)) throw Error("Coverage requires every shard of " + owner + " exactly once");
	// Shards that report what they ran must together run the whole plan, each test or file once.
	const ran = provenance.flatMap((value) => value.shard?.ran ?? []);
	const planned = provenance[0].shard?.planned;
	if (provenance.some((value) => value.shard?.planned !== planned || !value.shard?.ran?.length)) throw Error("Coverage shards of " + owner + " must report their plan");
	if (new Set(ran).size !== ran.length || ran.length !== planned) throw Error("Coverage shards of " + owner + " must run every test exactly once");
}

/** Include untested executable source; declaration-only modules have no runtime. */
export function runtimeCoverageSources(root = process.cwd()) {
	const files: string[] = [];
	for (const parent of ["apps", "packages"]) {
		for (const workspace of readdirSync(resolve(root, parent), { withFileTypes: true })) {
			if (!workspace.isDirectory()) continue;
			const source = resolve(root, parent, workspace.name, "src");
			if (!existsSync(source)) continue;
			for (const file of readdirSync(source, { recursive: true }) as string[]) {
				if (!/\.[cm]?[jt]sx?$/.test(file) || /\.d\.[cm]?ts$/.test(file)) continue;
				const path = resolve(source, file);
				const emitted = ts.transpileModule(readFileSync(path, "utf8"), {
					fileName: path,
					compilerOptions: {
						target: ts.ScriptTarget.ES2022,
						module: ts.ModuleKind.ESNext,
						jsx: ts.JsxEmit.ReactJSX,
						removeComments: true,
					},
				}).outputText;
				const parsed = ts.createSourceFile("runtime.js", emitted, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
				const executable = parsed.statements.some((statement) => {
					if (ts.isEmptyStatement(statement)) return false;
					if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) return false;
					if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause) && !statement.exportClause.elements.length) return false;

					return true;
				});

				if (executable) files.push(path);
			}
		}
	}

	const migrator = resolve(root, "scripts/migrate.ts");
	if (!existsSync(migrator)) throw Error("Missing shipped migration entrypoint");
	files.push(migrator);

	return files.sort();
}

export function validateCoverageProvenance(value: CoverageProvenance, sourceSha: string, owner: string, testFiles: string[]) {
	if (value.sourceSha !== sourceSha || !/^[0-9a-f]{40}$/.test(sourceSha)) throw Error("Coverage source revision differs from the checkout");
	if (value.owner !== owner || !value.complete || value.dirty || !(value.testCount > 0)) throw Error("Coverage requires a clean complete passing owner");
	if (!isAbsolute(value.sourceRoot)) throw Error("Coverage checkout root is unavailable");
	if (JSON.stringify([...value.testFiles].sort()) !== JSON.stringify([...testFiles].sort())) throw Error("Coverage test inventory differs from the checkout");
}

/** Merge runtime locations; explicitly unit-owned test tooling keeps its complete Bun report. */
export function evaluateCoverage(reports: CoverageMapData[], unitLcov: string, required: string[], threshold: Threshold, root = process.cwd(), sourceOwners: Record<string, "unit"> = {}) {
	const mapped = mergeNodeCoverage(reports);
	const units = new Map<string, string>();
	for (const record of unitLcov.split("end_of_record")) {
		const source = record.match(/(?:^|\n)SF:(.+)/)?.[1];
		if (!source) continue;
		const file = source.startsWith("data:") ? source : resolve(root, source);
		if (units.has(file)) throw Error("Duplicate unit source record");
		units.set(file, record + "end_of_record\n");
	}

	const mappedFiles = new Map(mapped.files().map((file) => [resolve(file), file]));
	const sources = [...new Set([...required.map((file) => resolve(root, file)), ...units.keys()])].sort();
	const files = sources.map((file) => {
		const mappedFile = sourceOwners[relative(root, file).replaceAll("\\", "/")] === "unit" ? undefined : mappedFiles.get(file);
		let record = units.get(file) ?? "";
		if (mappedFile) {
			const summary = mapped.fileCoverageFor(mappedFile).toSummary();
			record = ["SF:" + file, "LF:" + summary.lines.total, "LH:" + summary.lines.covered, "FNF:" + summary.functions.total, "FNH:" + summary.functions.covered, "end_of_record", ""].join("\n");
		}

		try {
			const measured = checkCoverage(record, [file], threshold);

			return {
				path: relative(root, file),
				passed: true,
				origin: mappedFile ? "mapped" : "unit",
				...measured,
			};
		} catch (error) {
			return {
				path: relative(root, file),
				passed: false,
				origin: mappedFile ? "mapped" : units.has(file) ? "unit" : "missing",
				error: (error as Error).message,
			};
		}
	});

	return { passed: files.every((file) => file.passed), files };
}

function relocate(file: string, sourceRoot: string, root: string) {
	if (!isAbsolute(file)) return resolve(root, file);
	const path = relative(sourceRoot, file);
	if (path === ".." || path.startsWith(".." + sep) || isAbsolute(path)) throw Error("Coverage source escapes its checkout");

	return resolve(root, path);
}

export function coveredRevision(root = process.cwd()) {
	const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
	if (execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim()) throw Error("Coverage merge requires a clean checkout of the covered revision");

	return sha;
}

export function mergeCoverageArtifacts(folder: string, threshold: Threshold, root = process.cwd()) {
	const sourceSha = coveredRevision(root);
	const names = (readdirSync(folder, { recursive: true }) as string[]).map((file) => file.replaceAll("\\", "/"));
	const reports: CoverageMapData[] = [];
	let unitLcov = "";
	for (const owner of ["unit", "component", "node", "executor", "browser", "deployment"]) {
		const matches = names.filter((name) => ("/" + name).endsWith("/" + owner + "/coverage/provenance.json"));
		if (!matches.length || (owner !== "browser" && owner !== "node" && matches.length !== 1)) throw Error("Expected one complete coverage owner: " + owner);
		const loaded = matches.map((match) => {
			const metadataPath = resolve(folder, match);
			const metadata = JSON.parse(readFileSync(metadataPath, "utf8")) as CoverageProvenance;
			validateCoverageProvenance(
				metadata,
				sourceSha,
				owner,
				Object.entries(registry.owners)
					.filter(([, lane]) => lane === owner)
					.map(([file]) => file),
			);

			return { metadata, directory: metadataPath.slice(0, -"provenance.json".length) };
		});
		validateShards(
			owner,
			loaded.map((entry) => entry.metadata),
		);
		for (const { metadata, directory } of loaded) {
			if (owner === "unit") {
				unitLcov = readFileSync(resolve(directory, "lcov.info"), "utf8").replace(/^SF:(.+)$/gm, (_line, file: string) => "SF:" + (file.startsWith("data:") ? file : relocate(file, metadata.sourceRoot, root)));
				continue;
			}

			const paths = [resolve(directory, "coverage-final.json")];
			if (owner === "browser") {
				const browser = resolve(directory, "browser");
				const client = readdirSync(browser).filter((file) => file.endsWith(".json"));
				if (!client.length) throw Error("Browser source coverage is empty");
				paths.push(...client.map((file) => resolve(browser, file)));
			}

			for (const path of paths) {
				const original = JSON.parse(readFileSync(path, "utf8")) as CoverageMapData;
				const moved: CoverageMapData = {};
				for (const entry of Object.values(original)) {
					const filename = relocate(entry.path, metadata.sourceRoot, root);
					moved[filename] = { ...entry, path: filename };
				}

				reports.push(moved);
			}
		}
	}

	const sourceOwners = registry.coverageSourceOwners ?? {};
	for (const [file, owner] of Object.entries(sourceOwners)) if (owner !== "unit" || !file.startsWith("scripts/tests/")) throw Error("Unit coverage source ownership is limited to test tooling");

	return evaluateCoverage(reports, unitLcov, [...runtimeCoverageSources(root), ...registry.coverageSources.map((file: string) => resolve(root, file))], threshold, root, sourceOwners);
}

if (import.meta.main) {
	const folder = process.argv[2];
	if (!folder) throw Error("Provide the complete current-run coverage artifact directory");
	const config = Bun.TOML.parse(readFileSync("bunfig.toml", "utf8")) as { test: { coverageThreshold: Threshold } };
	const result = mergeCoverageArtifacts(resolve(folder), config.test.coverageThreshold);
	writeFileSync(resolve(folder, "coverage-summary.json"), JSON.stringify(result, null, 2));
	for (const file of result.files.filter((file) => !file.passed)) console.error(file.path + ": " + file.error);
	console.log("Coverage: " + result.files.filter((file) => file.passed).length + "/" + result.files.length + " source files meet the configured line/function minima");
	process.exitCode = result.passed ? 0 : 1;
}
