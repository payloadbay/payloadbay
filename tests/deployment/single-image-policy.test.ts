import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

interface Step {
	uses?: string;
	run?: string;
	if?: string;
	with?: Record<string, unknown>;
}

interface Job {
	if?: string;
	needs?: string | string[];
	environment?: string;
	permissions?: Record<string, string>;
	steps: Step[];
}

const path = ".github/workflows/single-container-image.yml";
const source = readFileSync(path, "utf8");
const workflow = JSON.parse(execFileSync("bun", ["-e", `console.log(JSON.stringify(Bun.YAML.parse(await Bun.file("${path}").text())))`], { encoding: "utf8" })) as {
	on: { pull_request: { paths: string[] }; push: { tags: string[] }; workflow_dispatch: { inputs: Record<string, { type: string; default: boolean; required: boolean }> } };
	permissions: Record<string, string>;
	jobs: Record<string, Job>;
};
const publish = workflow.jobs.publish;
const build = workflow.jobs["build-test"];

const pushing = (step: Step) => step.with?.push === true || step.with?.push === "true";

test("SI01 the workflow builds on pull requests and version tags and offers a manual boolean publish input", () => {
	assert.deepEqual(workflow.on.push.tags, ["v*"]);
	assert.ok(workflow.on.pull_request.paths.includes("deploy/Dockerfile.single"));
	assert.equal(workflow.on.workflow_dispatch.inputs.publish.type, "boolean");
	assert.equal(workflow.on.workflow_dispatch.inputs.publish.default, false);
	assert.deepEqual(Object.keys(workflow.on.workflow_dispatch.inputs), ["publish"]);
});

test("SI02 only the publish job pushes, and the build and test job never does", () => {
	assert.equal(build.steps.filter(pushing).length, 0);
	assert.ok(build.steps.some((step) => step.with?.load === true));
	assert.equal(publish.steps.filter(pushing).length, 1);
	assert.equal(publish.steps.filter((step) => step.uses?.startsWith("docker/login-action@")).length, 1);
	assert.equal(build.steps.filter((step) => step.uses?.startsWith("docker/login-action@")).length, 0);
	assert.doesNotMatch(build.steps.map((step) => step.run ?? "").join("\n"), /docker (push|login)|--push/);
});

test("SI03 publishing requires manual dispatch, the explicit input, a version tag, the build job and the protected environment", () => {
	assert.equal(publish.environment, "release");
	assert.deepEqual([publish.needs].flat(), ["build-test"]);
	assert.equal(publish.if, "github.event_name == 'workflow_dispatch' && inputs.publish == true && startsWith(github.ref, 'refs/tags/v')");
	assert.equal(build.environment, undefined);
	assert.ok(!Object.keys(workflow.jobs).some((name) => name !== "publish" && workflow.jobs[name].environment === "release"));
	const guard = publish.steps.find((step) => step.run?.includes("merge-base --is-ancestor"));
	assert.ok(guard);
	assert.match(guard.run!, /\^v\[0-9\]\+/);
});

test("SI04 every action is pinned to a full commit SHA with a version comment", () => {
	const uses = source.split("\n").filter((line) => /^\s*(-\s+)?uses:/.test(line));
	assert.ok(uses.length >= 8);
	for (const line of uses) assert.match(line, /uses: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
});

test("SI05 permissions are minimal and elevated scopes exist only in the publish job", () => {
	assert.deepEqual(workflow.permissions, { contents: "read" });
	assert.deepEqual(build.permissions, { contents: "read" });
	assert.deepEqual(publish.permissions, {
		contents: "read",
		packages: "write",
		"id-token": "write",
		attestations: "write",
	});
	assert.equal([...source.matchAll(/packages: write/g)].length, 1);
	assert.equal([...source.matchAll(/id-token: write/g)].length, 1);
	assert.equal([...source.matchAll(/attestations: write/g)].length, 1);
	assert.doesNotMatch(source, /pull_request_target|secrets\./);
	for (const job of Object.values(workflow.jobs)) for (const step of job.steps) if (step.uses?.startsWith("actions/checkout@")) assert.equal(step.with?.["persist-credentials"], false);
});

test("SI06 the published image is multi-architecture with SBOM, provenance, attestation and OCI labels", () => {
	const push = publish.steps.find(pushing)!;
	assert.equal(push.with?.platforms, "linux/amd64,linux/arm64");
	assert.equal(push.with?.sbom, true);
	assert.equal(push.with?.provenance, "mode=max");
	assert.equal(push.with?.file, "deploy/Dockerfile.single");
	assert.match(String(push.with?.tags), /^\$\{\{ env\.IMAGE \}\}:\$\{\{ steps\.version\.outputs\.version \}\}$/);
	for (const label of ["source", "version", "revision", "licenses"]) assert.match(String(push.with?.labels), new RegExp(`org\\.opencontainers\\.image\\.${label}=`));
	assert.match(String(push.with?.labels), /licenses=AGPL-3\.0-only/);
	assert.ok(publish.steps.some((step) => step.uses?.startsWith("actions/attest-build-provenance@") && step.with?.["push-to-registry"] === true));
	assert.match(source, /IMAGE: ghcr\.io\/payloadbay\/payloadbay\n/);
	assert.doesNotMatch(source, /:latest|latest/);
});

test("SI07 the build job smoke-tests the loaded image against a throwaway PostgreSQL", () => {
	const run = build.steps.map((step) => step.run ?? "").join("\n");
	assert.match(run, /deploy\/compose\.single\.yml/);
	assert.match(run, /--no-build/);
	assert.match(run, /scripts\/release\/smoke-single\.sh/);
	assert.match(run, /compose.*down --volumes/);
	assert.ok(build.steps.some((step) => step.if === "github.event_name != 'pull_request'" && step.with?.platforms === "linux/amd64,linux/arm64" && !pushing(step)));
});

interface Run {
	status: number | null;
	stderr: string;
}

async function smoke(routes: Record<string, [number, string]>, timeout = "4"): Promise<Run> {
	const server = createServer((request, response) => {
		const [status, body] = routes[request.url ?? ""] ?? [404, "{}"];
		response.writeHead(status);
		response.end(body);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	try {
		return await new Promise<Run>((resolve) => {
			let stderr = "";
			const child = spawn("bash", ["scripts/release/smoke-single.sh", base, timeout]);
			child.stderr.on("data", (chunk) => (stderr += chunk));
			child.on("close", (status) => resolve({ status, stderr }));
		});
	} finally {
		server.close();
	}
}

test("SI08 smoke script accepts a served setup page and a JSON API refusal or success", async () => {
	assert.equal((await smoke({ "/setup": [200, "<html></html>"], "/api/v1/health": [401, '{"error":"unauthorized"}'] })).status, 0);
	assert.equal((await smoke({ "/setup": [200, "<html></html>"], "/api/v1/health": [200, '{"ok":true}'] })).status, 0);
});

test("SI09 smoke script fails on a missing setup page, a server error or a non-JSON health body", async () => {
	assert.equal((await smoke({ "/api/v1/health": [401, "{}"] }, "1")).status, 1);
	assert.equal((await smoke({ "/setup": [200, ""], "/api/v1/health": [500, "{}"] })).status, 1);
	assert.equal((await smoke({ "/setup": [200, ""], "/api/v1/health": [200, "<html>"] })).status, 1);
});
