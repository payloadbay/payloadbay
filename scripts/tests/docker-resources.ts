import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";

/** Every Docker resource created by the test tooling carries these labels so a sweep can find strays. */
export const TEST_LABEL = "com.payloadbay.test";

export const RUN_LABEL = "com.payloadbay.test.run";

export const KEEP_LABEL = "com.payloadbay.test.keep";

export const KEEP_PROJECT = "pab-test-keep";

export type Run = { id: string; owned: boolean };

/** Resolve the run id shared with child processes; the process that invents it owns the run. */
export function resolveRun(env: NodeJS.ProcessEnv = process.env): Run {
	const existing = env.PAB_TEST_RUN_ID;
	if (existing) return { id: existing, owned: false };
	const id = randomUUID();
	env.PAB_TEST_RUN_ID = id;

	return { id, owned: true };
}

const dockerSafe = (value: string) => value.replace(/[^A-Za-z0-9_.-]/g, "-");

export const runTag = (runId: string) => dockerSafe(runId).slice(0, 40);

export function testLabels(runId: string, keep = false): Record<string, string> {
	return { [TEST_LABEL]: "1", [RUN_LABEL]: runId, ...(keep ? { [KEEP_LABEL]: "1" } : {}) };
}

/** `--label k=v` arguments for `docker run` and `docker build` (or any other flag name). */
export function labelArgs(runId: string, flag = "--label", keep = false) {
	return Object.entries(testLabels(runId, keep)).flatMap(([key, value]) => [flag, `${key}=${value}`]);
}

/** Compose arguments that remove the stack, its volumes and its locally built images. */
export function teardownArgs() {
	return ["down", "--volumes", "--remove-orphans", "--rmi", "local", "--timeout", "5"];
}

/** Compose override that labels the containers, networks and locally built images of the fixture stack. */
export function composeOverride(services: string[], buildServices: string[], runId: string, keep: boolean) {
	const labels = (indent: string) =>
		Object.entries(testLabels(runId, keep))
			.map(([key, value]) => `${indent}${JSON.stringify(key)}: ${JSON.stringify(value)}`)
			.join("\n");

	const entries = services.map((service) => `  ${service}:\n    labels:\n${labels("      ")}` + (buildServices.includes(service) ? `\n    build:\n      labels:\n${labels("        ")}` : ""));

	return `services:\n${entries.join("\n")}\nnetworks:\n  default:\n    labels:\n${labels("      ")}\n`;
}

/** Content hash of a Dockerfile, used to tag the shared executor image. */
export const contentHash = (content: string | Buffer) => createHash("sha256").update(content).digest("hex").slice(0, 12);

export const executorImageTag = (runId: string, dockerfileContent: string | Buffer) => `payloadbay-tests/executor:${contentHash(dockerfileContent)}-${runTag(runId)}`;

type Signalable = Pick<NodeJS.Process, "on" | "off" | "exit">;

/**
 * One shared SIGINT/SIGTERM handler runs every registered cleanup before exiting,
 * so no module's handler can end the process before another module has cleaned up.
 */
export function createCleanupRegistry(proc: Signalable = process, signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM"]) {
	const cleanups = new Set<() => void>();
	const numbers: Record<string, number> = { SIGINT: 2, SIGTERM: 15 };
	const handlers = new Map<NodeJS.Signals, () => void>();

	const run = () => {
		for (const cleanup of [...cleanups]) {
			try {
				cleanup();
			} catch {
				console.error("Disposable test infrastructure cleanup failed");
			}
		}
	};

	const attach = () => {
		for (const signal of signals) {
			const handler = () => {
				run();
				proc.exit(128 + (numbers[signal] ?? 0));
			};

			handlers.set(signal, handler);
			proc.on(signal, handler);
		}
	};

	const detach = () => {
		for (const [signal, handler] of handlers) proc.off(signal, handler);
		handlers.clear();
	};

	return {
		register(cleanup: () => void) {
			if (!cleanups.size) attach();
			cleanups.add(cleanup);

			return () => {
				cleanups.delete(cleanup);
				if (!cleanups.size) detach();
			};
		},
		size: () => cleanups.size,
	};
}

export const processCleanup = createCleanupRegistry();

export type Docker = (args: string[]) => string;

export const defaultDocker: Docker = (args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Best-effort removal of everything a run left behind; images shared across the run go last. */
export function removeRunResources(runId: string, docker: Docker = defaultDocker) {
	const filter = `label=${RUN_LABEL}=${runId}`;

	const attempt = (args: string[]) => {
		try {
			return docker(args).split("\n").filter(Boolean);
		} catch {
			return [];
		}
	};

	const containers = attempt(["container", "ls", "-aq", "--filter", filter]);
	if (containers.length) attempt(["container", "rm", "-fv", ...containers]);
	const images = attempt(["image", "ls", "-q", "--filter", filter]);
	if (images.length) attempt(["image", "rm", ...new Set(images)]);
}

export type Item = { id: string; created: string; name: string };

export type Kind = "container" | "network" | "volume" | "image";

/** Items older than the cutoff; unparsable timestamps are never swept. */
export function selectStale(items: Item[], now: number, maxAgeMs: number) {
	return items.filter((item) => {
		const created = Date.parse(item.created);

		return Number.isFinite(created) && now - created >= maxAgeMs;
	});
}

const legacyImage = /^(pab-test-[a-f0-9]{8}-|payloadbay-bootstrap\/)/;
const legacyProject = /^pab-test-(?!keep$)[a-f0-9]{8}$/;

type Found = { kind: Kind; items: Item[] };

function inspect(docker: Docker, kind: Kind, ids: string[]): Item[] {
	if (!ids.length) return [];
	const rows = docker([kind, "inspect", "--format", "{{json .}}", ...ids])
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));

	return rows.map((row) => ({
		id: String(row.Id ?? row.Name),
		name: String(row.Name ?? row.RepoTags?.[0] ?? row.Id),
		created: String(row.Created ?? row.CreatedAt ?? ""),
		labels: row.Config?.Labels ?? row.Labels ?? {},
	})) as (Item & { labels: Record<string, string> })[];
}

/** Find labeled resources, plus unlabeled fixture stacks leaked before labels existed (random 8-hex project ids). */
export function findFixtureResources(docker: Docker, includeKeep = false): Found[] {
	const list = (kind: Kind, extra: string[]) =>
		docker([kind === "container" ? "container" : kind, "ls", ...(kind === "container" ? ["-a"] : []), "-q", ...extra])
			.split("\n")
			.filter(Boolean);

	const found: Found[] = [];
	for (const kind of ["container", "network", "volume", "image"] as Kind[]) {
		const ids = new Set(list(kind, ["--filter", `label=${TEST_LABEL}=1`]));
		for (const id of list(kind, ["--filter", kind === "image" ? "reference=pab-test-*" : "label=com.docker.compose.project"])) ids.add(id);
		if (kind === "image") for (const id of list(kind, ["--filter", "reference=payloadbay-bootstrap/*"])) ids.add(id);
		const items = (inspect(docker, kind, [...ids]) as (Item & { labels: Record<string, string> })[]).filter((item) => {
			const labels = item.labels;
			if (labels[KEEP_LABEL] === "1" && !includeKeep) return false;
			if (labels[TEST_LABEL] === "1") return true;
			if (kind === "image") return legacyImage.test(item.name);
			const project = labels["com.docker.compose.project"];

			return typeof project === "string" && legacyProject.test(project);
		});
		found.push({ kind, items });
	}

	return found;
}

export type SweepOptions = {
	docker?: Docker;
	now?: number;
	maxAgeMs?: number;
	dryRun?: boolean;
	includeKeep?: boolean;
	log?: (line: string) => void;
};

/** Remove stale fixture-created Docker resources. Only labeled or legacy `pab-test-<8 hex>` resources are considered. */
export function sweep({ docker = defaultDocker, now = Date.now(), maxAgeMs = 2 * 3600_000, dryRun = false, includeKeep = false, log = console.log }: SweepOptions = {}) {
	const removed: string[] = [];
	const remove: Record<Kind, (id: string) => string[]> = {
		container: (id) => ["container", "rm", "-fv", id],
		network: (id) => ["network", "rm", id],
		volume: (id) => ["volume", "rm", "-f", id],
		image: (id) => ["image", "rm", id],
	};
	for (const { kind, items } of findFixtureResources(docker, includeKeep)) {
		for (const item of selectStale(items, now, maxAgeMs)) {
			log(`${dryRun ? "would remove" : "removing"} ${kind} ${item.name} (${item.id.slice(0, 19)})`);
			if (!dryRun) {
				try {
					docker(remove[kind](item.id));
				} catch {
					log(`  skipped: still in use`);
					continue;
				}
			}

			removed.push(`${kind}:${item.name}`);
		}
	}

	return removed;
}
