import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

interface Workflow {
	on: { push: { branches: string[]; paths: string[] } };
	permissions: Record<string, string>;
	jobs: Record<string, { steps: { uses?: string; run?: string }[] }>;
}

const workflow: Workflow = JSON.parse(execFileSync("bun", ["-e", 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.file(".github/workflows/docs-updated.yml").text())))'], { encoding: "utf8" }));
const step = workflow.jobs.notify.steps.find((candidate) => candidate.run);
assert.ok(step?.run);

async function dispatch(token: string) {
	const directory = await mkdtemp(join(tmpdir(), "payloadbay-docs-updated-"));

	try {
		const record = join(directory, "curl-arguments");
		await writeFile(join(directory, "curl"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$CURL_RECORD"\n', { mode: 0o700 });
		const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", step!.run!], {
			encoding: "utf8",
			timeout: 3000,
			env: {
				PATH: directory + ":" + process.env.PATH,
				DOCS_DISPATCH_TOKEN: token,
				SOURCE_REPOSITORY: "payloadbay/payloadbay",
				SOURCE_SHA: "a".repeat(40),
				CURL_RECORD: record,
			},
		});
		assert.equal(result.error, undefined);

		return {
			status: result.status,
			stdout: result.stdout,
			curl: await readFile(record, "utf8").catch(() => ""),
		};
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

test("docs-updated runs only for pushes to master that change docs", () => {
	assert.deepEqual(workflow.on.push.branches, ["master"]);
	assert.deepEqual(workflow.on.push.paths, ["docs/**"]);
});

test("docs-updated grants no repository permissions and pins every action", () => {
	assert.deepEqual(workflow.permissions, {});

	for (const candidate of workflow.jobs.notify.steps.filter((entry) => entry.uses)) {
		assert.match(candidate.uses!, /@[0-9a-f]{40}$/);
	}
});

test("docs-updated skips with a notice when the dispatch secret is absent", async () => {
	const result = await dispatch("");

	assert.equal(result.status, 0);
	assert.match(result.stdout, /::notice::DOCS_DISPATCH_TOKEN is not configured/);
	assert.equal(result.curl, "");
});

test("docs-updated sends the docs-updated event to the documentation repository", async () => {
	const result = await dispatch("synthetic-dispatch-credential");

	assert.equal(result.status, 0);
	assert.match(result.curl, /https:\/\/api\.github\.com\/repos\/payloadbay\/docs\/dispatches/);
	assert.match(result.curl, /Authorization: Bearer synthetic-dispatch-credential/);
	assert.match(result.curl, /"event_type":"docs-updated"/);
});
