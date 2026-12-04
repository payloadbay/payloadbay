// Runs the web server and the worker in one container. Either process ending stops the other, so the
// container restarts as a unit and never serves requests without a worker behind them.
import { spawn } from "node:child_process";

const database = process.env.DATABASE_URL;
const processes = [
	{ name: "web", file: "/app/apps/web/server.js", env: { PORT: "3000", DATABASE_URL: database } },
	// An optional second role keeps the worker's database privileges separate when the operator provisions one.
	{ name: "worker", file: "/opt/payloadbay/apps/worker/worker.mjs", env: { PORT: "8081", DATABASE_URL: process.env.WORKER_DATABASE_URL || database } },
];

let stopping = false;
let exitCode = 0;
const children = processes.map((entry) => {
	const child = spawn(process.execPath, [entry.file], { stdio: "inherit", env: { ...process.env, ...entry.env } });
	child.on("exit", (code, signal) => {
		if (!stopping) {
			console.error(`${entry.name} stopped (${signal ?? code}); stopping the container`);
			exitCode = code || 1;
		}

		stop();
	});

	return child;
});

function stop() {
	if (stopping && children.every((child) => child.exitCode !== null || child.signalCode !== null)) process.exit(exitCode);
	if (stopping) return;
	stopping = true;
	for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
	setTimeout(() => process.exit(exitCode || 1), 10000).unref();
	const check = setInterval(() => {
		if (children.every((child) => child.exitCode !== null || child.signalCode !== null)) process.exit(exitCode);
	}, 100);
	check.unref();
}

process.on("SIGTERM", stop);
process.on("SIGINT", stop);
