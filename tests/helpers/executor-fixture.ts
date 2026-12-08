import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { executorImageTag, labelArgs, processCleanup, removeRunResources, resolveRun } from "../../scripts/tests/docker-resources.ts";

const run = resolveRun();

/** Run docker; a call that outlives its limit fails naming the command instead of hanging the lane. */
function dockerCli(args: string[], timeout = 60_000) {
	try {
		return execFileSync("docker", args, {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout,
			killSignal: "SIGKILL",
		}).trim();
	} catch (error) {
		if ((error as { code?: string }).code === "ETIMEDOUT") throw Error(`Executor fixture step "docker ${args[0]}" did not finish within ${timeout / 1000} s`);
		throw error;
	}
}

const images = new Map<string, string>();
const running = new Set<string>();

// The process that invented the run id removes the run's images when it ends; otherwise the owning runner does.
if (run.owned) process.once("exit", () => removeRunResources(run.id));

/**
 * Build the executor image once per process for each Dockerfile and reuse it. The tag combines the
 * Dockerfile content hash with the run id, so processes in one run share the image and a changed
 * Dockerfile never reuses a stale one.
 */
export function executorImage(dockerfile = "deploy/Dockerfile.executor") {
	const known = images.get(dockerfile);
	if (known) return known;
	const tag = executorImageTag(run.id, readFileSync(dockerfile));
	let present = true;
	try {
		dockerCli(["image", "inspect", "--format", "{{.Id}}", tag]);
	} catch {
		present = false;
	}

	if (!present) dockerCli(["build", "--target", "runner", "-f", dockerfile, ...labelArgs(run.id), "-t", tag, "."], 480_000);
	images.set(dockerfile, tag);

	return tag;
}

// Killed runs must not leave executor containers behind.
processCleanup.register(() => {
	for (const name of running) {
		try {
			execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
		} catch {}
	}
});

export async function executorFixture(
	options: {
		network?: string;
		brokerUrl?: string;
		dockerfile?: string;
		notificationHosts?: string[];
		/** Label reported by the fixture executor; the fixture container itself runs under the default Docker runtime. */
		runtime?: string;
	} = {},
) {
	const docker = dockerCli;
	const image = executorImage(options.dockerfile);
	const name = "pab-executor-" + randomUUID().slice(0, 8);
	const token = "fixture-executor-token-32-characters";
	docker([
		"run",
		"--rm",
		"-d",
		"--name",
		name,
		...labelArgs(run.id),
		"--read-only",
		"--cap-drop",
		"ALL",
		"--security-opt",
		"no-new-privileges:true",
		"--pids-limit",
		"128",
		"--memory",
		"768m",
		"--cpus",
		"1",
		"--tmpfs",
		"/tmp:size=67108864,mode=1777",
		"--add-host",
		"host.docker.internal:host-gateway",
		...(options.network ? ["--network", options.network, "--network-alias", "executor"] : []),
		...(options.notificationHosts ? ["-e", "PAYLOADBAY_NOTIFICATION_ALLOWED_HOSTS=" + options.notificationHosts.join(",")] : []),
		...(options.runtime ? ["-e", "PAYLOADBAY_EXECUTOR_RUNTIME=" + options.runtime] : []),
		...(options.brokerUrl ? ["-e", "PAYLOADBAY_BROKER_URL=" + options.brokerUrl] : []),
		"-e",
		"PAYLOADBAY_EXECUTOR_TOKEN=" + token,
		"-p",
		"127.0.0.1::8080",
		image,
	]);
	running.add(name);
	try {
		const url = "http://127.0.0.1:" + Number(docker(["port", name, "8080/tcp"]).split(":").at(-1));
		let ready = false;
		for (let i = 0; i < 200; i++) {
			try {
				if ((await fetch(url + "/health", { signal: AbortSignal.timeout(2000) })).status === 200) {
					ready = true;
					break;
				}
			} catch {}

			await new Promise((r) => setTimeout(r, 50));
		}

		if (!ready) throw Error("Executor fixture did not become ready");

		return {
			url,
			name,
			async stop() {
				running.delete(name);
				docker(["rm", "-f", name]);
			},
		};
	} catch (error) {
		running.delete(name);
		docker(["rm", "-f", name]);
		throw error;
	}
}
