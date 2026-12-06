import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { composeOverride, contentHash, createCleanupRegistry, executorImageTag, KEEP_LABEL, labelArgs, removeRunResources, RUN_LABEL, resolveRun, selectStale, sweep, teardownArgs, TEST_LABEL, type Docker } from "../../scripts/tests/docker-resources.ts";

const hour = 3600_000;

test("teardown removes volumes, orphans and locally built images", () => {
	expect(teardownArgs()).toEqual(["down", "--volumes", "--remove-orphans", "--rmi", "local", "--timeout", "5"]);
});

test("the fixture module tears down with those arguments and registers signal cleanup", () => {
	const source = readFileSync("scripts/tests/fixtures.ts", "utf8");
	expect(source).toContain("docker(teardownArgs())");
	expect(source).toContain("processCleanup.register(removeInfrastructure)");
});

test("labels carry the test marker and run id, and keep stacks are marked", () => {
	expect(labelArgs("r1")).toEqual(["--label", `${TEST_LABEL}=1`, "--label", `${RUN_LABEL}=r1`]);
	expect(labelArgs("r1", "--label", true)).toContain(`${KEEP_LABEL}=1`);
});

test("compose override labels every fixture service, the built image and the network", () => {
	const text = composeOverride(["postgres", "http"], ["http"], "run-9", false);
	expect(text.match(/"com.payloadbay.test": "1"/g)).toHaveLength(4);
	expect(text).toContain('"com.payloadbay.test.run": "run-9"');
	expect(text).toContain("build:\n      labels:");
	expect(text).not.toContain(KEEP_LABEL);
	expect(composeOverride(["http"], [], "keep", true)).toContain(`"${KEEP_LABEL}": "1"`);
});

test("executor image tag is stable per content and run, and changes with either", () => {
	const tag = executorImageTag("run-1", "FROM node");
	expect(tag).toBe(executorImageTag("run-1", "FROM node"));
	expect(tag).toContain(contentHash("FROM node"));
	expect(tag).not.toBe(executorImageTag("run-1", "FROM bun"));
	expect(tag).not.toBe(executorImageTag("run-2", "FROM node"));
	expect(executorImageTag("a/b:c", "x")).toMatch(/^[a-z-]+\/executor:[0-9a-f]{12}-a-b-c$/);
});

test("the process that invents the run id owns it and shares it with children", () => {
	const env: NodeJS.ProcessEnv = {};
	const first = resolveRun(env);
	expect(first.owned).toBe(true);
	expect(env.PAB_TEST_RUN_ID).toBe(first.id);
	expect(resolveRun(env)).toEqual({ id: first.id, owned: false });
});

test("SIGINT and SIGTERM run every cleanup once, then exit with the signal status", () => {
	const proc = Object.assign(new EventEmitter(), { exit: (code: number) => void exits.push(code) }) as unknown as NodeJS.Process;
	const exits: number[] = [];
	const registry = createCleanupRegistry(proc);
	const calls: string[] = [];
	registry.register(() => calls.push("a"));
	registry.register(() => {
		throw Error("boom");
	});
	registry.register(() => calls.push("c"));
	const quiet = console.error;
	console.error = () => {};

	try {
		proc.emit("SIGTERM");
		proc.emit("SIGINT");
	} finally {
		console.error = quiet;
	}

	expect(calls).toEqual(["a", "c", "a", "c"]);
	expect(exits).toEqual([143, 130]);
});

test("handlers are attached lazily and removed with the last cleanup", () => {
	const proc = Object.assign(new EventEmitter(), { exit() {} }) as unknown as NodeJS.Process;
	const registry = createCleanupRegistry(proc);
	expect(proc.listenerCount("SIGTERM")).toBe(0);
	const first = registry.register(() => {});
	const second = registry.register(() => {});
	expect(proc.listenerCount("SIGTERM")).toBe(1);
	first();
	expect(proc.listenerCount("SIGINT")).toBe(1);
	second();
	expect(proc.listenerCount("SIGINT")).toBe(0);
	expect(registry.size()).toBe(0);
});

test("run cleanup removes only containers and images carrying that run label", () => {
	const calls: string[][] = [];

	const docker: Docker = (args) => {
		calls.push(args);
		if (args[0] === "container" && args[1] === "ls") return "c1\nc2\n";
		if (args[0] === "image" && args[1] === "ls") return "i1\ni1\n";

		return "";
	};

	removeRunResources("r1", docker);
	expect(calls).toEqual([
		["container", "ls", "-aq", "--filter", `label=${RUN_LABEL}=r1`],
		["container", "rm", "-fv", "c1", "c2"],
		["image", "ls", "-q", "--filter", `label=${RUN_LABEL}=r1`],
		["image", "rm", "i1"],
	]);
	expect(() =>
		removeRunResources("r1", () => {
			throw Error("no daemon");
		}),
	).not.toThrow();
});

test("stale selection honors the age cutoff and skips unparsable timestamps", () => {
	const now = Date.parse("2026-12-06T12:00:00Z");
	const items = [
		{ id: "old", name: "old", created: "2026-12-06T08:00:00Z" },
		{ id: "new", name: "new", created: "2026-12-06T11:30:00Z" },
		{ id: "bad", name: "bad", created: "" },
	];
	expect(selectStale(items, now, 2 * hour).map((i) => i.id)).toEqual(["old"]);
});

function fakeDocker(
	resources: Record<
		string,
		{
			id: string;
			name: string;
			created: string;
			labels: Record<string, string>;
		}[]
	>,
) {
	const calls: string[][] = [];

	const docker: Docker = (args) => {
		calls.push(args);
		const kind = args[0];
		const items = resources[kind] ?? [];
		if (args[1] === "ls") {
			const filter = args[args.indexOf("--filter") + 1];
			const [key, value] = filter.replace(/^(label|reference)=/, "").split("=");
			if (filter.startsWith("reference="))
				return items
					.filter((i) => i.name.startsWith(key.replace("*", "")))
					.map((i) => i.id)
					.join("\n");

			return items
				.filter((i) => (value === undefined ? key in i.labels : i.labels[key] === value))
				.map((i) => i.id)
				.join("\n");
		}

		if (args[1] === "inspect") {
			return args
				.slice(4)
				.map((id) => items.find((i) => i.id === id)!)
				.map((i) =>
					JSON.stringify({
						Id: i.id,
						Name: i.name,
						Created: i.created,
						Labels: i.labels,
					}),
				)
				.join("\n");
		}

		return "";
	};

	return { docker, calls };
}

test("sweep removes only stale labeled or legacy fixture resources", () => {
	const now = Date.parse("2026-12-06T12:00:00Z");
	const old = "2026-12-06T01:00:00Z";
	const fresh = "2026-12-06T11:50:00Z";
	const { docker, calls } = fakeDocker({
		container: [
			{
				id: "stale",
				name: "/pab-executor-1",
				created: old,
				labels: { [TEST_LABEL]: "1" },
			},
			{
				id: "fresh",
				name: "/pab-executor-2",
				created: fresh,
				labels: { [TEST_LABEL]: "1" },
			},
			{
				id: "legacy",
				name: "/pab-test-0123abcd-postgres-1",
				created: old,
				labels: { "com.docker.compose.project": "pab-test-0123abcd" },
			},
			{
				id: "keep",
				name: "/pab-test-keep-postgres-1",
				created: old,
				labels: { "com.docker.compose.project": "pab-test-keep" },
			},
			{
				id: "keepl",
				name: "/kept",
				created: old,
				labels: { [TEST_LABEL]: "1", [KEEP_LABEL]: "1" },
			},
			{
				id: "coolify",
				name: "/coolify-db",
				created: old,
				labels: { "com.docker.compose.project": "coolify" },
			},
			{
				id: "other",
				name: "/postgres",
				created: old,
				labels: {},
			},
		],
	});
	const removed = sweep({
		docker,
		now,
		maxAgeMs: 2 * hour,
		log: () => {},
	});
	expect(removed).toEqual(["container:/pab-executor-1", "container:/pab-test-0123abcd-postgres-1"]);
	const removals = calls.filter((c) => c[1] === "rm").map((c) => c.at(-1));
	expect(removals).toEqual(["stale", "legacy"]);
});

test("sweep dry run and include-keep options", () => {
	const now = Date.parse("2026-12-06T12:00:00Z");
	const { docker, calls } = fakeDocker({
		container: [
			{
				id: "keepl",
				name: "/kept",
				created: "2026-12-01T00:00:00Z",
				labels: { [TEST_LABEL]: "1", [KEEP_LABEL]: "1" },
			},
		],
	});
	expect(
		sweep({
			docker,
			now,
			dryRun: true,
			log: () => {},
		}),
	).toEqual([]);
	expect(
		sweep({
			docker,
			now,
			dryRun: true,
			includeKeep: true,
			log: () => {},
		}),
	).toEqual(["container:/kept"]);
	expect(calls.some((c) => c[1] === "rm")).toBe(false);
});

test("sweep leaves a resource that is still in use", () => {
	const { docker } = fakeDocker({
		container: [
			{
				id: "busy",
				name: "/busy",
				created: "2020-01-01T00:00:00Z",
				labels: { [TEST_LABEL]: "1" },
			},
		],
	});

	const wrapped: Docker = (args) => {
		if (args[1] === "rm") throw Error("in use");

		return docker(args);
	};

	expect(sweep({ docker: wrapped, log: () => {} })).toEqual([]);
});
