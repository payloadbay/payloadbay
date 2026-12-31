import { randomUUID } from "node:crypto";
import { removeRunResources } from "./docker-resources.ts";
import { resolve } from "node:path";
import { createServer } from "node:net";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { build } from "esbuild";
import { beginNodeCoverage, finishNodeCoverage } from "./coverage.ts";
import { laneLimits, runBounded } from "./bounded.ts";
import { ensureNextBuild } from "./next-build.ts";
import { inventory, registry } from "./inventory.ts";
import { selectAffected, assertNonemptyRun, checkCoverage, testLanes } from "./policy.ts";
import { changedPaths } from "./changes.ts";
import { createImpactResolver, currentUiImpact } from "./impact.ts";
import { parseFailures, rerunPlan, type Failure } from "./failures.ts";
import { listedTests, loadDurations, planNodeShards, planShards } from "./shards.ts";

const args = process.argv.slice(2);
const mode = args.shift() ?? "suite";
const coverageAt = args.indexOf("--collect-coverage");
const collectCoverage = coverageAt >= 0;
if (collectCoverage) args.splice(coverageAt, 1);
const sourceSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

const sourceStatus = () => execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" });

const initiallyDirty = Boolean(sourceStatus().trim());
const all = inventory();
const failureRecord = "test-results/.last-failed.json";
if (mode === "failed") {
	// Rerun only what failed last time, then keep whatever still fails.
	if (!existsSync(failureRecord)) {
		console.log("No recorded test failures. Run tests first; failures are recorded automatically.");
		process.exit(0);
	}

	const recorded = JSON.parse(readFileSync(failureRecord, "utf8")) as Failure[];
	const remaining: Failure[] = [];
	for (const { file, pattern } of rerunPlan(recorded)) {
		console.log(`Rerunning ${file}${pattern ? " (" + pattern + ")" : ""}`);
		const result = spawnSync("bun", ["scripts/tests/run.ts", "file", file, ...(pattern ? ["--name", pattern] : [])], { stdio: "inherit", env: { ...process.env, PAB_NO_FAILURE_RECORD: "1" } });
		if (result.status !== 0) remaining.push(...recorded.filter((failure) => failure.file === file));
	}

	if (remaining.length) writeFileSync(failureRecord, JSON.stringify(remaining, null, 2));
	else rmSync(failureRecord, { force: true });
	process.exit(remaining.length ? 1 : 0);
}

let files = all;
if (mode === "file") {
	const file = args.shift();
	if (!file || !all.includes(file)) throw Error("Unknown registered test file");
	files = [file];
} else if (mode === "affected") {
	const list = args.includes("--list");
	const sinceAt = args.indexOf("--since");
	const since = sinceAt >= 0 ? args[sinceAt + 1] : undefined;
	const explicit = args.filter((arg, index) => arg !== "--list" && arg !== "--since" && !(sinceAt >= 0 && index === sinceAt + 1));
	const changed = explicit.length ? explicit : changedPaths(since);
	if (!changed.length) {
		console.log("No changed files; nothing to select.");
		process.exit(0);
	}

	const dependencies: Record<string, string[]> = {};
	try {
		for (const file of all) {
			const r = await build({
				entryPoints: [file],
				bundle: true,
				format: "esm",
				platform: "node",
				packages: "external",
				external: ["bun:test"],
				write: false,
				metafile: true,
				tsconfig: "tests/config/tsconfig.json",
			});
			dependencies[file] = Object.keys(r.metafile!.inputs);
		}
	} catch {
		console.error("Dependency analysis incomplete; selecting full inventory");
	}

	const browserSpecs = all.filter((file) => registry.owners[file] === "browser");
	files = selectAffected(changed, all, dependencies, createImpactResolver(currentUiImpact(browserSpecs), browserSpecs));
	console.log(`${changed.length} changed path(s) select ${files.length} of ${all.length} registered test files.`);
	if (list || !files.length) {
		for (const file of files) console.log(`  ${registry.owners[file]}\t${file}`);
		if (!files.length) console.log("No registered test depends on these changes.");
		process.exit(0);
	}
} else if (mode !== "suite" && mode !== "coverage" && !testLanes.some((lane) => lane === mode)) throw Error("Unknown test mode");
if (testLanes.some((lane) => lane === mode)) files = all.filter((f) => registry.owners[f] === mode);
if (!files.length) throw Error("Empty test selection");
const grep = mode === "file" && args[0] === "--name" ? args[1] : undefined;
if (mode === "file" && args.length && (!grep || args.length !== 2)) throw Error("Expected --name followed by test name");
const runId = process.env.PAB_TEST_RUN_ID ?? randomUUID();
// A browser or node job may run one slice of its lane (`PAB_TEST_SHARD=2/4`). Slices are balanced by recorded durations
// (tests/config/durations.json); tests without a recorded duration count as the average, so an empty file splits evenly by count.
const shardMatch = process.env.PAB_TEST_SHARD?.match(/^([1-9]\d*)\/([2-9]|[1-9]\d+)$/);
if (process.env.PAB_TEST_SHARD && (!shardMatch || Number(shardMatch[1]) > Number(shardMatch[2]))) throw Error("PAB_TEST_SHARD must look like 2/4");
const shard = shardMatch ? { index: Number(shardMatch[1]), total: Number(shardMatch[2]) } : undefined;
if (shard && mode !== "browser" && mode !== "node") throw Error("PAB_TEST_SHARD applies to the browser and node lanes only");
// Child test processes inherit the run id, label their Docker resources with it and share one executor image.
// This runner removes whatever the run still holds when it ends. Lanes run under runBounded, which relays
// SIGINT/SIGTERM to the test process group; each test process cleans up after itself and `bun run test:clean` sweeps the rest.
process.env.PAB_TEST_RUN_ID = runId;
process.on("exit", () => removeRunResources(runId));
const reports = `test-results/${runId}`;
const coverageFile = resolve(`${reports}/unit/coverage/lcov.info`);
const lanes = testLanes;
let passed = 0;
for (const lane of lanes) {
	const selected = files.filter((f) => registry.owners[f] === lane);
	// Keep latency measurements outside profiler instrumentation.
	const laneCoverage = collectCoverage && lane !== "performance";
	if (!selected.length) continue;
	if (mode === "coverage" && lane !== "unit") continue;
	const env: NodeJS.ProcessEnv & { PAB_TEST_ARTIFACT_DIR: string } = {
		...process.env,
		TZ: "UTC",
		// Test receivers listen on loopback.
		PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "true",
		PAYLOADBAY_DEVELOPMENT_LICENSES: "true",
		TSX_TSCONFIG_PATH: resolve(lane === "component" ? "tests/config/tsconfig.component.json" : "tests/config/tsconfig.json"),
		PAB_TEST_ARTIFACT_DIR: `${reports}/${lane}`,
	};
	if (collectCoverage && ["browser", "node", "deployment"].includes(lane)) env.PAB_TEST_SOURCE_COVERAGE = "true";
	mkdirSync(env.PAB_TEST_ARTIFACT_DIR, { recursive: true });
	// The part of this lane this job runs when it is one of several shards.
	let shardPlan: { planned: number; ran: string[] } | undefined;
	let testList = "";
	let laneFiles = selected;
	if (shard && lane === mode && lane === "node") {
		laneFiles = planNodeShards(selected, registry.nextBuildConsumers, shard.total, loadDurations().node ?? {})[shard.index - 1];
		if (!laneFiles.length) throw Error("This node shard has no test files");
		shardPlan = { planned: selected.length, ran: laneFiles };
	} else if (shard && lane === mode && lane === "browser") {
		const listing = spawnSync("bun", ["x", "--no-install", "playwright", "test", "--config=tests/config/playwright.config.ts", "--list"], { encoding: "utf8", env, maxBuffer: 16 * 1024 * 1024 });
		const tests = listedTests(listing.stdout ?? "");
		if (listing.status !== 0 || !tests.length) throw Error("Could not list the browser tests to shard");
		const ran = planShards(
			tests.map((entry) => entry.key),
			shard.total,
			loadDurations().browser ?? {},
		)[shard.index - 1].items;
		if (!ran.length) throw Error("This browser shard has no tests");
		testList = `${env.PAB_TEST_ARTIFACT_DIR}/shard-tests.txt`;
		writeFileSync(
			testList,
			tests
				.filter((entry) => ran.includes(entry.key))
				.map((entry) => entry.line)
				.join("\n") + "\n",
		);
		shardPlan = { planned: tests.length, ran };
	}

	if (lane === "browser") {
		const listener = createServer();
		await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
		env.PAB_TEST_PORT = String((listener.address() as { port: number }).port);
		await new Promise<void>((r) => listener.close(() => r()));
	}

	// Prepare shared app artifacts before launching owning test processes.
	if (lane === "browser" || laneFiles.some((file) => registry.nextBuildConsumers.includes(file))) ensureNextBuild(env.PAB_TEST_SOURCE_COVERAGE === "true");

	let command = "bun";
	let options: string[] = [];
	if (lane === "unit") {
		options = ["test", ...selected, ...(grep ? ["--test-name-pattern", grep] : [])];
		if (mode === "coverage" || laneCoverage) {
			// Pinned Bun favors bunfig reporting settings over CLI overrides. Collect
			// fresh LCOV alone, then enforce our existing explicit line/function gate.
			let configuration = readFileSync("bunfig.toml", "utf8");
			for (const [key, value] of [
				["root", JSON.stringify(resolve("tests/unit"))],
				["coverageReporter", '["lcov"]'],
				["coverageDir", JSON.stringify(resolve(`${reports}/unit/coverage`))],
			]) {
				const field = new RegExp(`^${key}\\s*=.*$`, "m");
				if (!field.test(configuration)) throw Error(`Missing coverage configuration: ${key}`);
				configuration = configuration.replace(field, `${key} = ${value}`);
			}

			const configurationFile = resolve(`${reports}/unit/bunfig.coverage.toml`);
			writeFileSync(configurationFile, configuration);
			rmSync(coverageFile, { force: true });
			options.push(`--config=${configurationFile}`, "--coverage");
		}
	} else if (lane === "browser") {
		command = "node";
		options = ["--import", "tsx", "scripts/tests/browser.ts", ...selected, ...(grep ? ["--grep", grep] : []), ...(testList ? [`--test-list=${testList}`] : [])];
	} else {
		command = "node";
		options = [
			"--import",
			"tsx",
			"--test",
			lane === "performance" ? "--test-concurrency=1" : "--test-concurrency=2",
			// The performance test builds images and then measures for a minute, which takes a slow runner more than 150 s.
			"--test-timeout=" + (lane === "node" ? 150_000 : 300_000),
			"--test-reporter=tap",
			"--test-reporter-destination=stdout",
			"--test-reporter=./scripts/tests/progress-reporter.mjs",
			"--test-reporter-destination=stderr",
			"--test-reporter=./scripts/tests/duration-reporter.mjs",
			`--test-reporter-destination=${env.PAB_TEST_ARTIFACT_DIR}/durations.json`,
			...(grep ? ["--test-name-pattern", grep] : []),
			...laneFiles,
		];
	}

	// A stuck fixture or test must fail the lane with a message, not sit silent until the CI job limit.
	const limits = laneLimits(lane);
	const bounded = { label: `${lane} lane${shard ? ` (shard ${shard.index}/${shard.total})` : ""}`, ...limits };
	console.log(`[test] ${lane} lane: ${laneFiles.length} file(s), silent limit ${limits.idleMs / 1000} s, total limit ${limits.totalMs / 60_000} min`);
	let result: Awaited<ReturnType<typeof runBounded>>;
	if (laneCoverage && lane !== "unit") {
		const coverageOptions = { directory: `${env.PAB_TEST_ARTIFACT_DIR}/coverage`, env, include: ["apps/**/src/**/*.ts", "apps/**/src/**/*.tsx", "packages/**/src/**/*.ts", "packages/**/src/**/*.tsx", "scripts/**/*.ts"] };
		const coverageRun = beginNodeCoverage(coverageOptions);
		try {
			result = finishNodeCoverage(await runBounded("node", options, { ...bounded, env: coverageRun.env }), coverageOptions, coverageRun.raw);
		} finally {
			coverageRun.dispose();
		}
	} else result = await runBounded(command, options, { ...bounded, env });
	writeFileSync(`${env.PAB_TEST_ARTIFACT_DIR}/console.txt`, (result.stdout ?? "") + (result.stderr ?? ""));
	if (result.error) throw result.error;
	const report = (result.stdout ?? "") + (result.stderr ?? "");
	if (result.status !== 0) {
		if (!process.env.PAB_NO_FAILURE_RECORD) {
			mkdirSync("test-results", { recursive: true });
			writeFileSync(failureRecord, JSON.stringify(parseFailures(lane, report, selected), null, 2));
		}

		process.exit(result.status ?? 1);
	}

	let lanePassed: number;
	if (lane === "browser") {
		const match = report.match(/(\d+) passed/);
		if (!match || Number(match[1]) === 0) throw Error("No passing browser tests");
		lanePassed = Number(match[1]);
	} else lanePassed = assertNonemptyRun(lane === "unit" ? "bun" : "node", report);
	passed += lanePassed;
	if (laneCoverage) {
		const currentSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
		if (currentSha !== sourceSha) throw Error("Source revision changed during coverage collection");
		const ownerFiles = all.filter((file) => registry.owners[file] === lane);
		writeFileSync(
			`${env.PAB_TEST_ARTIFACT_DIR}/coverage/provenance.json`,
			JSON.stringify(
				{
					owner: lane,
					sourceSha,
					sourceRoot: process.cwd(),
					dirty: initiallyDirty || Boolean(sourceStatus().trim()),
					complete: !grep && JSON.stringify([...selected].sort()) === JSON.stringify([...ownerFiles].sort()),
					testCount: lanePassed,
					testFiles: selected,
					...(shardPlan ? { shard: { ...shard, ...shardPlan } } : {}),
				},
				null,
				2,
			),
		);
	}
}

if (!passed) throw Error("No passing tests");
if (mode === "coverage") {
	const configuration = Bun.TOML.parse(readFileSync("bunfig.toml", "utf8")) as { test: { coverageThreshold: number | { lines: number; functions: number } } };
	console.log("Unit-loaded coverage gate:", checkCoverage(readFileSync(coverageFile, "utf8"), registry.coverageSources, configuration.test.coverageThreshold));
}

writeFileSync(
	`${reports}/summary.json`,
	JSON.stringify(
		{
			runId,
			mode,
			files,
			passed,
			scope: "selected tests; release completion tracked in SpecKit acceptance gates",
		},
		null,
		2,
	),
);
console.log(`Verified test selection: ${passed} passed. Release completion is tracked in the acceptance gates.`);
