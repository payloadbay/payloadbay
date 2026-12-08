import { spawn } from "node:child_process";

export interface BoundedResult {
	status: number | null;
	stdout: string;
	stderr: string;
	error?: Error;
}

interface BoundedOptions {
	env: NodeJS.ProcessEnv;
	/** Names the step in the failure message, for example "node lane". */
	label: string;
	/** The whole command may not run longer than this. */
	totalMs: number;
	/** The command may not stay silent longer than this. */
	idleMs: number;
}

const minutes = (ms: number) => (ms >= 120_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);

/** Limits a lane gets, overridable for slow machines. The CI job limit is 30 minutes. */
export function laneLimits(lane: string, environment: NodeJS.ProcessEnv = process.env) {
	const slow = ["browser", "executor", "deployment"].includes(lane);

	const number = (name: string, fallback: number) => (Number(environment[name]) > 0 ? Number(environment[name]) : fallback);

	return {
		totalMs: number("PAB_TEST_LANE_TIMEOUT_MS", slow ? 40 * 60_000 : 25 * 60_000),
		idleMs: number("PAB_TEST_IDLE_TIMEOUT_MS", slow ? 10 * 60_000 : 3 * 60_000),
	};
}

/**
 * Run a test command, echo its output as it arrives and kill it when it stalls or overruns.
 * A killed run reports which step it was in and which tests had started but not finished.
 */
export async function runBounded(command: string, args: string[], options: BoundedOptions): Promise<BoundedResult> {
	const child = spawn(command, args, { env: options.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
	let stdout = "";
	let stderr = "";
	let tail = "";
	const open = new Map<string, number>();
	let lastOutput = Date.now();

	const track = (chunk: string) => {
		tail += chunk;
		const lines = tail.split("\n");
		tail = lines.pop() ?? "";
		for (const line of lines) {
			const match = /^\[test\] (start|pass |FAIL ) (.+?)(?: \(\d+\.\ds\))?$/.exec(line);
			if (!match) continue;
			if (match[1] === "start") open.set(match[2], Date.now());
			else open.delete(match[2]);
		}
	};

	child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
		stdout += chunk;
		lastOutput = Date.now();
		process.stdout.write(chunk);
	});
	child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
		stderr += chunk;
		lastOutput = Date.now();
		track(chunk);
		process.stderr.write(chunk);
	});

	// The child leads its own process group so a kill reaches everything it started; relay Ctrl-C and termination to it.
	const relay = (name: NodeJS.Signals) => () => {
		try {
			process.kill(-child.pid!, name);
		} catch {}
	};

	const interrupt = relay("SIGINT");
	const terminate = relay("SIGTERM");
	process.on("SIGINT", interrupt);
	process.on("SIGTERM", terminate);

	let failure: string | undefined;

	const stop = (reason: string) => {
		if (failure || child.exitCode !== null) return;
		const waiting = [...open].map(([name, since]) => `  ${name} (running ${Math.round((Date.now() - since) / 1000)} s)`);
		failure = `${options.label} ${reason}${waiting.length ? "\nStarted but not finished:\n" + waiting.join("\n") : "\nNo test had started: the stall is in setup (fixtures, build or file loading)."}`;
		console.error(`\n[test] TIMEOUT ${failure}`);

		const signal = (name: NodeJS.Signals) => {
			try {
				process.kill(-child.pid!, name);
			} catch {}
		};

		// Test processes remove their own containers on SIGTERM; SIGKILL covers one that ignores it.
		signal("SIGTERM");
		setTimeout(() => signal("SIGKILL"), 10_000).unref();
	};

	const watchdog = setInterval(
		() => {
			if (Date.now() - lastOutput > options.idleMs) stop(`printed nothing for ${minutes(options.idleMs)}`);
		},
		Math.min(5000, Math.max(50, options.idleMs / 4)),
	);
	const deadline = setTimeout(() => stop(`exceeded ${minutes(options.totalMs)}`), options.totalMs);

	return await new Promise<BoundedResult>((resolve) => {
		const finish = (result: BoundedResult) => {
			clearInterval(watchdog);
			clearTimeout(deadline);
			process.off("SIGINT", interrupt);
			process.off("SIGTERM", terminate);
			// A child that survived its group leader would otherwise keep the pipes and the lane open.
			try {
				process.kill(-child.pid!, "SIGKILL");
			} catch {}

			resolve(failure ? { ...result, status: result.status || 1, stderr: result.stderr + "\n" + failure + "\n" } : result);
		};

		child.once("error", (error) =>
			finish({
				status: null,
				stdout,
				stderr,
				error,
			}),
		);
		child.once("close", (status) => finish({ status, stdout, stderr }));
	});
}
