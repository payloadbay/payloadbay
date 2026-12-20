import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

interface Step {
	uses?: string;
	run?: string;
	if?: string;
	with?: Record<string, unknown>;
}

interface Job {
	if?: string;
	"runs-on"?: string;
	strategy?: { matrix: Record<string, unknown> };
	needs?: string | string[];
	environment?: string;
	permissions?: Record<string, string>;
	steps: Step[];
}

const yaml = (file: string) => JSON.parse(execFileSync("bun", ["-e", `console.log(JSON.stringify(Bun.YAML.parse(await Bun.file("${file}").text())))`], { encoding: "utf8" }));

const path = ".github/workflows/single-container-image.yml";
const source = readFileSync(path, "utf8");
const workflow = yaml(path) as {
	on: {
		pull_request: { paths: string[] };
		release: { types: string[] };
		workflow_dispatch: unknown;
		push?: unknown;
	};
	permissions: Record<string, string>;
	jobs: Record<string, Job>;
};
const publish = workflow.jobs.publish;
const validate = workflow.jobs.validate;
const build = workflow.jobs["build-test"];

const pushing = (step: Step) => step.with?.push === true || step.with?.push === "true";

test("SI01 the workflow builds on pull requests, publishes only on a published release and keeps manual runs as a dry run", () => {
	assert.deepEqual(workflow.on.release.types, ["published"]);
	assert.equal(workflow.on.push, undefined);
	assert.ok(workflow.on.pull_request.paths.includes("deploy/Dockerfile.single"));
	assert.ok(workflow.on.pull_request.paths.includes("deploy/compose.single.image.yml"));
	assert.ok(workflow.on.pull_request.paths.includes("scripts/release/resolve-release.sh"));
	for (const path of ["deploy/Dockerfile.executor", "deploy/compose.hosted.image.yml", "scripts/release/smoke-executor.sh", "apps/executor/**"]) assert.ok(workflow.on.pull_request.paths.includes(path), `${path} triggers the image workflow`);
	assert.ok("workflow_dispatch" in workflow.on);
	assert.equal(workflow.on.workflow_dispatch === null || workflow.on.workflow_dispatch === undefined, true, "a manual run takes no inputs and cannot ask to publish");
	assert.doesNotMatch(source, /inputs\./);
});

test("SI02 only the publish job pushes, and the build and test job never does", () => {
	assert.equal(build.steps.filter(pushing).length, 0);
	assert.ok(build.steps.some((step) => step.with?.load === true));
	assert.equal(publish.steps.filter(pushing).length, 2, "the application and the executor image");
	assert.equal(validate.steps.filter(pushing).length, 0);
	assert.equal(publish.steps.filter((step) => step.uses?.startsWith("docker/login-action@")).length, 1);
	assert.equal(build.steps.filter((step) => step.uses?.startsWith("docker/login-action@")).length, 0);
	assert.doesNotMatch(build.steps.map((step) => step.run ?? "").join("\n"), /docker (push|login)|--push/);
});

test("SI03 publishing requires a published release, a validated tag and commit, the build job and the protected environment", () => {
	assert.equal(publish.environment, "release");
	assert.deepEqual([publish.needs].flat().sort(), ["build-test", "validate"]);
	assert.equal(publish.if, "github.event_name == 'release'");
	assert.equal(validate.if, "github.event_name == 'release'");
	assert.equal(build.environment, undefined);
	assert.equal(validate.environment, undefined);
	assert.ok(!Object.keys(workflow.jobs).some((name) => name !== "publish" && workflow.jobs[name].environment === "release"));
	const runs = validate.steps.map((step) => step.run ?? "").join("\n");
	assert.match(runs, /resolve-release\.sh/);
	assert.match(runs, /merge-base --is-ancestor "\$tagged" origin\/master/);
	assert.match(runs, /"CI validation" and \.conclusion == "success"/);
	assert.match(runs, /GITHUB_SHA/);
	assert.ok(validate.steps.some((step) => (step as { env?: Record<string, string> }).env?.TAG === "${{ github.event.release.tag_name }}"));
	assert.ok(validate.steps.some((step) => (step as { env?: Record<string, string> }).env?.PRERELEASE === "${{ github.event.release.prerelease }}"));
});

test("SI04 every action is pinned to a full commit SHA with a version comment", () => {
	const uses = source.split("\n").filter((line) => /^\s*(-\s+)?uses:/.test(line));
	assert.ok(uses.length >= 8);
	for (const line of uses) assert.match(line, /uses: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
});

test("SI05 permissions are minimal and elevated scopes exist only where needed", () => {
	assert.deepEqual(workflow.permissions, { contents: "read" });
	assert.deepEqual(build.permissions, { contents: "read" });
	assert.deepEqual(validate.permissions, { contents: "read", checks: "read" });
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

test("SI06 the published image is multi-architecture with SBOM, provenance, attestation and OCI labels, and never an unconditional latest", () => {
	const pushes = publish.steps.filter(pushing);
	assert.deepEqual(pushes.map((step) => step.with?.file).sort(), ["deploy/Dockerfile.executor", "deploy/Dockerfile.single"]);
	assert.deepEqual(pushes.map((step) => step.with?.tags).sort(), ["${{ steps.tags.outputs.app }}", "${{ steps.tags.outputs.executor }}"]);
	for (const push of pushes) {
		assert.equal(push.with?.platforms, "linux/amd64,linux/arm64");
		assert.equal(push.with?.sbom, true);
		assert.equal(push.with?.provenance, "mode=max");
		for (const label of ["source", "version", "revision", "licenses"]) assert.match(String(push.with?.labels), new RegExp(`org\\.opencontainers\\.image\\.${label}=`));
		assert.match(String(push.with?.labels), /licenses=AGPL-3\.0-only/);
		assert.match(String(push.with?.labels), /version=\$\{\{ needs\.validate\.outputs\.version \}\}/);
	}

	assert.equal(publish.steps.filter((step) => step.uses?.startsWith("actions/attest-build-provenance@") && step.with?.["push-to-registry"] === true).length, 2, "one attestation per image digest");
	assert.match(source, /IMAGE: ghcr\.io\/payloadbay\/payloadbay\n/);
	assert.doesNotMatch(source, /latest/, "latest is decided only by resolve-release.sh");
	assert.match(publish.steps.map((step) => step.run ?? "").join("\n"), /imagetools inspect .* already exists/s);
});

test("SI19 the executor image is built, smoke-tested, tagged and published under the same gates as the application image", () => {
	assert.match(source, /EXECUTOR_IMAGE: ghcr\.io\/payloadbay\/payloadbay-executor\n/);
	const executorPush = publish.steps.find((step) => pushing(step) && step.with?.file === "deploy/Dockerfile.executor")!;
	assert.equal(executorPush.with?.target, "runner");
	assert.equal(executorPush.with?.platforms, "linux/amd64,linux/arm64");
	assert.equal(executorPush.with?.sbom, true);
	assert.equal(executorPush.with?.provenance, "mode=max");
	assert.match(String(executorPush.with?.labels), /licenses=AGPL-3\.0-only/);
	assert.match(String(executorPush.with?.labels), /version=\$\{\{ needs\.validate\.outputs\.version \}\}/);
	// The executor tags come from the same resolved suffix list as the application tags, so a prerelease never gets latest or a major tag.
	const tagsStep = publish.steps.find((step) => step.run?.includes("EOF_TAGS"))!;
	assert.match(tagsStep.run!, /\$\{IMAGE\}:\$\{suffix\}/);
	assert.match(tagsStep.run!, /\$\{EXECUTOR_IMAGE\}:\$\{suffix\}/);
	assert.equal([...source.matchAll(/\$SUFFIXES/g)].length, 2);
	// Both versions are checked before either is pushed, and pushing the executor never happens in the build job.
	const order = publish.steps.map((step) => (pushing(step) ? "push" : (step.run ?? "").includes("imagetools inspect") ? "check" : "other"));
	assert.ok(order.indexOf("check") < order.indexOf("push"));
	assert.match(publish.steps.find((step) => step.run?.includes("imagetools inspect"))!.run!, /EXECUTOR_IMAGE/);
	assert.equal(build.steps.filter((step) => step.with?.file === "deploy/Dockerfile.executor" && pushing(step)).length, 0);
	assert.ok(build.steps.some((step) => step.with?.file === "deploy/Dockerfile.executor" && step.with?.load === true));
	assert.ok(build.steps.some((step) => step.with?.file === "deploy/Dockerfile.executor" && step.with?.platforms === "linux/${{ matrix.arch }}" && !pushing(step)));
	assert.match(build.steps.map((step) => step.run ?? "").join("\n"), /scripts\/release\/smoke-executor\.sh/);
});

test("SI22 each architecture builds and smoke-tests on a native runner, and publishing reuses those layers", () => {
	// Pull requests build amd64 only; a release or a manual run also builds arm64, on an arm64 runner instead of QEMU.
	assert.equal(build.strategy?.matrix.arch, `\${{ fromJSON(github.event_name == 'pull_request' && '["amd64"]' || '["amd64","arm64"]') }}`);
	assert.equal(build["runs-on"], "${{ matrix.arch == 'arm64' && 'ubuntu-24.04-arm' || 'ubuntu-24.04' }}");
	assert.equal(build.steps.filter((step) => step.uses?.startsWith("docker/setup-qemu-action@")).length, 0);
	const builds = build.steps.filter((step) => step.uses?.startsWith("docker/build-push-action@"));
	assert.deepEqual(builds.map((step) => step.with?.file).sort(), ["deploy/Dockerfile.executor", "deploy/Dockerfile.single"]);
	for (const step of builds) {
		assert.equal(step.with?.platforms, "linux/${{ matrix.arch }}");
		assert.equal(step.with?.load, true, "every built image is loaded and smoke-tested");
		assert.match(String(step.with?.["cache-to"]), /^type=gha,scope=(single|executor)-\$\{\{ matrix\.arch \}\},mode=max$/);
	}

	for (const [file, scope] of [
		["deploy/Dockerfile.single", "single"],
		["deploy/Dockerfile.executor", "executor"],
	]) {
		const push = publish.steps.find((step) => pushing(step) && step.with?.file === file)!;
		assert.deepEqual(String(push.with?.["cache-from"]).trim().split("\n"), [`type=gha,scope=${scope}-amd64`, `type=gha,scope=${scope}-arm64`]);
		assert.equal(push.with?.["cache-to"], undefined, "the publish job reads the build cache and never writes it");
	}

	// The publish job keeps QEMU so a cache miss still produces both architectures.
	assert.equal(publish.steps.filter((step) => step.uses?.startsWith("docker/setup-qemu-action@")).length, 1);
});

test("SI20 the hosted compose file pins the isolation properties and reaches the executor over a network the database is not on", () => {
	type Service = {
		image?: string;
		runtime?: string;
		environment?: Record<string, string>;
		networks?: string[];
		ports?: unknown;
		volumes?: string[];
		privileged?: boolean;
		read_only?: boolean;
		cap_drop?: string[];
		security_opt?: string[];
		depends_on?: Record<string, { condition: string }>;
	};

	const compose = yaml("deploy/compose.hosted.image.yml") as { services: Record<string, Service>; networks: Record<string, unknown> };
	const text = readFileSync("deploy/compose.hosted.image.yml", "utf8");
	assert.deepEqual(Object.keys(compose.services).sort(), ["executor", "payload-bay", "postgres"]);
	const { executor, postgres } = compose.services;
	const app = compose.services["payload-bay"];
	assert.equal(executor.runtime, "runsc");
	assert.equal(executor.environment?.PAYLOADBAY_EXECUTOR_RUNTIME, "runsc");
	assert.equal(executor.environment?.PAYLOADBAY_DEPLOYMENT_MODE, "hosted");
	assert.equal(app.environment?.PAYLOADBAY_EXECUTOR_RUNTIME, "runsc");
	assert.equal(app.environment?.PAYLOADBAY_DEPLOYMENT_MODE, "hosted");
	assert.equal(app.environment?.PAYLOADBAY_EXECUTOR, "enabled");
	assert.equal(app.runtime, undefined, "only the executor uses the hardened runtime");
	assert.match(executor.image!, /^\$\{PAYLOADBAY_EXECUTOR_IMAGE:\?[^}]+\}$/, "the operator names the release; a default would go stale");
	assert.match(app.image!, /^\$\{PAYLOADBAY_IMAGE:\?[^}]+\}$/, "the operator names the release; a default would go stale");
	assert.match(postgres.image!, /@sha256:[0-9a-f]{64}$/);
	assert.doesNotMatch(text.replace(/^\s*#.*$/gm, ""), /latest|docker\.sock|privileged|network_mode|pid: host|\/var\/run/);
	for (const service of [executor, app]) {
		assert.equal(service.read_only, true);
		assert.deepEqual(service.cap_drop, ["ALL"]);
		assert.deepEqual(service.security_opt, ["no-new-privileges:true"]);
	}

	for (const service of Object.values(compose.services)) {
		assert.equal(service.ports, undefined, "nothing is published on a host port from the compose file");
		assert.equal(service.privileged, undefined);
	}

	assert.equal(executor.volumes, undefined, "the executor has no mounts");
	assert.deepEqual(executor.networks, ["scripts"]);
	assert.deepEqual(postgres.networks, ["data"]);
	assert.deepEqual(app.networks?.slice().sort(), ["data", "scripts"]);
	assert.deepEqual(Object.keys(compose.networks).sort(), ["data", "scripts"]);
	assert.equal(app.depends_on?.executor.condition, "service_healthy");
	for (const secret of ["DATABASE_URL", "BETTER_AUTH_SECRET", "PAYLOADBAY_ENCRYPTION_KEY", "PAYLOADBAY_BOOTSTRAP_SECRET", "SMTP_PASSWORD", "USESEND_API_KEY"]) assert.equal(executor.environment?.[secret], undefined, `the executor must not receive ${secret}`);
	assert.deepEqual(Object.keys(executor.environment ?? {}).sort(), ["PAYLOADBAY_DEPLOYMENT_MODE", "PAYLOADBAY_EXECUTOR_RUNTIME", "PAYLOADBAY_EXECUTOR_TOKEN"]);
	assert.match(JSON.stringify((executor as { healthcheck?: unknown }).healthcheck), /observedRuntime==='gvisor'/);
});

test("SI23 the self-hosted scripts file runs on ordinary Docker by default and otherwise matches the hosted stack", () => {
	type Service = { runtime?: string; environment?: Record<string, string>; healthcheck?: { test: string[] } };

	type Compose = { services: Record<string, Service>; networks: unknown; volumes: unknown };

	const scripts = yaml("deploy/compose.scripts.image.yml") as Compose;
	const hosted = yaml("deploy/compose.hosted.image.yml") as Compose;
	const runtime = "${PAYLOADBAY_EXECUTOR_RUNTIME:-runc}";
	assert.equal(scripts.services.executor.runtime, runtime);
	assert.equal(scripts.services["payload-bay"].runtime, undefined, "only the executor uses the selected runtime");
	for (const name of ["executor", "payload-bay"]) {
		assert.equal(scripts.services[name].environment?.PAYLOADBAY_EXECUTOR_RUNTIME, runtime);
		assert.equal(scripts.services[name].environment?.PAYLOADBAY_DEPLOYMENT_MODE, "self-hosted");
	}

	// Everything else, above all the container restrictions and the network split, must stay the same as in the hosted stack.
	const common = (compose: Compose) => {
		const copy = structuredClone(compose);
		delete copy.services.executor.runtime;
		for (const name of ["executor", "payload-bay"]) for (const key of ["PAYLOADBAY_EXECUTOR_RUNTIME", "PAYLOADBAY_DEPLOYMENT_MODE", "PAYLOADBAY_ALLOW_PRIVATE_TARGETS", "PAYLOADBAY_ALLOWED_TARGET_HOSTS"]) delete copy.services[name].environment?.[key];
		const probe = copy.services.executor.healthcheck!.test;
		probe[probe.length - 1] = probe.at(-1)!.replace("&&h.observedRuntime==='gvisor'", "");

		return { services: copy.services, networks: copy.networks, volumes: copy.volumes };
	};

	assert.deepEqual(common(scripts), common(hosted));
	assert.ok(workflow.on.pull_request.paths.includes("deploy/compose.scripts.image.yml"));
	assert.match(build.steps.map((step) => step.run ?? "").join("\n"), /deploy\/compose\.scripts\.image\.yml/);
});

test("SI21 the executor smoke script proves that hosted mode refuses runc and a runsc label without gVisor", () => {
	const script = readFileSync("scripts/release/smoke-executor.sh", "utf8");
	assert.match(script, /PAYLOADBAY_DEPLOYMENT_MODE=hosted/);
	assert.match(script, /requires PAYLOADBAY_EXECUTOR_RUNTIME=runsc or kata/);
	assert.match(script, /not running under gVisor/);
	assert.match(script, /--read-only --cap-drop ALL --security-opt no-new-privileges:true/);
	assert.match(script, /real gVisor isolation is not covered/);
	assert.doesNotMatch(script, /--privileged|docker\.sock/);
});

test("SI07 the build job smoke-tests the loaded image against a throwaway PostgreSQL", () => {
	const run = build.steps.map((step) => step.run ?? "").join("\n");
	assert.match(run, /deploy\/compose\.single\.yml/);
	assert.match(run, /--no-build/);
	assert.match(run, /scripts\/release\/smoke-single\.sh/);
	assert.match(run, /compose.*down --volumes/);
	assert.ok(build.steps.some((step) => step.with?.platforms === "linux/${{ matrix.arch }}" && step.with?.file === "deploy/Dockerfile.single" && step.with?.load === true && !pushing(step)));
});

interface Resolved {
	status: number | null;
	stderr: string;
	version: string;
	channel: string;
	suffixes: string[];
}

function resolve(tag: string, prerelease: boolean | string, existing: string[] = []): Resolved {
	const result = spawnSync("bash", ["scripts/release/resolve-release.sh"], {
		encoding: "utf8",
		env: {
			PATH: process.env.PATH ?? "",
			TAG: tag,
			PRERELEASE: String(prerelease),
			EXISTING_TAGS: existing.join("\n"),
		},
	});
	const text = result.stdout;

	return {
		status: result.status,
		stderr: result.stderr,
		version: text.match(/^version=(.*)$/m)?.[1] ?? "",
		channel: text.match(/^channel=(.*)$/m)?.[1] ?? "",
		suffixes: (text.match(/suffixes<<EOF_SUFFIXES\n([\s\S]*?)\nEOF_SUFFIXES/)?.[1] ?? "").split("\n").filter(Boolean),
	};
}

test("SI10 the first alpha is the exact version plus the alpha channel and never latest or a major tag", () => {
	const first = resolve("v0.1.0-alpha.1", true, ["v0.1.0-alpha.1"]);
	assert.equal(first.status, 0);
	assert.equal(first.version, "0.1.0-alpha.1");
	assert.equal(first.channel, "alpha");
	assert.deepEqual(first.suffixes, ["0.1.0-alpha.1", "alpha"]);
	assert.deepEqual(resolve("v1.0.0-beta.2", true).suffixes, ["1.0.0-beta.2", "beta"]);
	assert.deepEqual(resolve("v1.0.0-rc.1", true).suffixes, ["1.0.0-rc.1", "rc"]);
});

test("SI11 a stable release moves the minor, major and latest tags only when it is the newest in that line", () => {
	assert.deepEqual(resolve("v1.2.3", false, ["v1.2.3", "v1.2.2", "v1.1.9", "v0.9.0"]).suffixes, ["1.2.3", "1.2", "1", "latest"]);
	assert.deepEqual(resolve("v1.2.3", false, ["v1.2.3", "v1.2.4"]).suffixes, ["1.2.3"]);
	assert.deepEqual(resolve("v1.1.9", false, ["v1.1.9", "v1.2.0"]).suffixes, ["1.1.9", "1.1"]);
	assert.deepEqual(resolve("v1.9.9", false, ["v1.9.9", "v2.0.0"]).suffixes, ["1.9.9", "1.9", "1"]);
	assert.deepEqual(resolve("v2.0.0", false, ["v2.0.0", "v1.9.9", "v2.0.0-rc.1"]).suffixes, ["2.0.0", "2.0", "2", "latest"]);
	assert.deepEqual(resolve("v1.0.0", false).suffixes, ["1.0.0", "1.0", "1", "latest"]);
});

test("SI12 an older prerelease does not take over its channel tag, and no prerelease ever gets latest", () => {
	assert.deepEqual(resolve("v0.1.0-alpha.1", true, ["v0.1.0-alpha.1", "v0.1.0-alpha.2"]).suffixes, ["0.1.0-alpha.1"]);
	assert.deepEqual(resolve("v0.2.0-alpha.1", true, ["v0.1.0-alpha.9", "v0.2.0-alpha.1", "v1.0.0"]).suffixes, ["0.2.0-alpha.1", "alpha"]);
	for (const tag of ["v0.1.0-alpha.1", "v1.0.0-beta.1", "v1.0.0-rc.3"]) assert.ok(!resolve(tag, true, [tag, "v0.0.1"]).suffixes.some((suffix) => suffix === "latest" || /^\d+(\.\d+)?$/.test(suffix)));
});

test("SI13 malformed tags and a prerelease flag that disagrees with the suffix are refused", () => {
	for (const tag of ["0.1.0", "v0.1", "v1.2.3.4", "v1.2.3-alpha", "v1.2.3-alpha.1.2", "v1.2.3-Alpha.1", "v1.2.3-alpha-1", "v1.2.3+build", "v1.2.3-1", "vv1.2.3", "v1.2.3\nv1.2.4", "v1.2.3-nightly.1", "latest", ""]) {
		const result = resolve(tag, tag.includes("-"));
		assert.equal(result.status, 1, `${JSON.stringify(tag)} should be refused`);
		assert.deepEqual(result.suffixes, []);
	}

	assert.equal(resolve("v1.2.3", true).status, 1);
	assert.match(resolve("v1.2.3", true).stderr, /must not be marked as a prerelease/);
	assert.equal(resolve("v1.2.3-beta.1", false).status, 1);
	assert.match(resolve("v1.2.3-beta.1", false).stderr, /must be marked as a prerelease/);
	assert.equal(resolve("v1.2.3", "maybe").status, 1);
});

test("SI14 release notes categories exist and the policy names the release procedure", () => {
	const notes = yaml(".github/release.yml") as { changelog: { categories: { title: string; labels: string[] }[] } };
	assert.ok(notes.changelog.categories.length >= 4);
	assert.deepEqual(notes.changelog.categories.at(-1)?.labels, ["*"]);
	const doc = readFileSync("docs/releases/single-container-image.md", "utf8");
	for (const needle of ["v0.1.0-alpha.1", "release` environment", "ghcr.io/payloadbay/payloadbay", "@sha256:", "Rollback", "package public"]) assert.ok(doc.includes(needle), `docs/releases/single-container-image.md mentions ${needle}`);
});

test("SI21 the read-only web container gets a writable Next.js cache owned by node", () => {
	for (const file of ["deploy/compose.hosted.image.yml", "deploy/compose.scripts.image.yml", "deploy/compose.single.image.yml", "deploy/compose.single.yml", "deploy/compose.preview.yml"]) {
		const app = (yaml(file) as { services: Record<string, { read_only?: boolean; tmpfs?: string[] }> }).services["payload-bay"];
		assert.equal(app.read_only, true, `${file}: the root filesystem stays read-only`);
		const cache = app.tmpfs?.find((mount) => mount.startsWith("/app/apps/web/.next/cache:"));
		assert.ok(cache, `${file}: Next.js needs /app/apps/web/.next/cache to be writable`);
		assert.match(cache, /\buid=1000\b/, `${file}: the container runs as node (1000)`);
		assert.match(cache, /\bgid=1000\b/, `${file}: the container runs as node (1000)`);
		assert.ok(
			app.tmpfs?.some((mount) => mount.startsWith("/tmp:")),
			`${file}: /tmp stays writable`,
		);
	}
});

test("SI15 the published-image compose file mirrors compose.single.yml and pins a version, never latest", () => {
	type Service = {
		build?: unknown;
		image?: string;
		environment?: Record<string, string>;
		volumes?: string[];
		depends_on?: unknown;
		healthcheck?: unknown;
		read_only?: boolean;
		cap_drop?: string[];
		security_opt?: string[];
		tmpfs?: string[];
		pids_limit?: number;
		mem_limit?: string;
		restart?: string;
		expose?: string[];
	};
	type Compose = { services: Record<string, Service>; volumes: Record<string, unknown> };

	const source = yaml("deploy/compose.single.yml") as Compose;
	const image = yaml("deploy/compose.single.image.yml") as Compose;
	assert.deepEqual(Object.keys(image.services), Object.keys(source.services));
	assert.deepEqual(image.volumes, source.volumes);
	for (const [name, service] of Object.entries(source.services)) {
		const { build: _build, image: _image, ...rest } = service;
		const { build: imageBuild, image: imageRef, ...imageRest } = image.services[name];
		assert.deepEqual(imageRest, rest, `${name} differs apart from its image reference`);
		assert.equal(imageBuild, undefined, `${name} must not build from source`);
		assert.ok(imageRef, `${name} needs an image`);
	}

	const text = readFileSync("deploy/compose.single.image.yml", "utf8");
	assert.match(image.services["payload-bay"].image!, /^\$\{PAYLOADBAY_IMAGE:\?[^}]+\}$/, "the operator names the release; a default would go stale");
	assert.match(image.services.postgres.image!, /@sha256:[0-9a-f]{64}$/);
	assert.doesNotMatch(text.replace(/^#.*$/gm, ""), /:latest|latest/);
	assert.deepEqual(Object.keys(image.services), ["postgres", "payload-bay"]);
	assert.equal(image.services.postgres.image, source.services.postgres.image);
});

test("SI16 no migrator image is built, published, pinned or documented for the single container", () => {
	const files = [".github/workflows/single-container-image.yml", "deploy/Dockerfile.single", "deploy/compose.single.yml", "deploy/compose.single.image.yml", "deploy/single/run.mjs", "docs/releases/single-container-image.md", "docs/deployment/single-container.md"];
	for (const file of files) {
		const text = readFileSync(file, "utf8");
		assert.doesNotMatch(text, /PAYLOADBAY_MIGRATOR_IMAGE|payloadbay-migrator|Dockerfile\.migrator|MIGRATOR_IMAGE/, `${file} must not reference a migrator image`);
	}

	for (const file of ["deploy/compose.single.yml", "deploy/compose.single.image.yml"]) assert.deepEqual(Object.keys((yaml(file) as { services: object }).services), ["postgres", "payload-bay"], `${file} has only the database and the application`);
});

test("SI17 the application image bundles the committed migrations and its entrypoint applies them before serving", () => {
	const dockerfile = readFileSync("deploy/Dockerfile.single", "utf8");
	assert.match(dockerfile, /bun build \.\/scripts\/migrate\.ts .*--outfile=\/out\/migrate\.mjs/);
	assert.match(dockerfile, /COPY --from=build .* \/out\/migrate\.mjs \/opt\/payloadbay\/apps\/worker\/migrate\.mjs/);
	assert.match(dockerfile, /COPY .* packages\/domain\/drizzle\/ \/opt\/payloadbay\/migrations\//);
	assert.match(dockerfile, /CMD \["node", "\/opt\/payloadbay\/run\.mjs"\]/);
	const entry = readFileSync("deploy/single/run.mjs", "utf8");
	const migrate = entry.indexOf("/opt/payloadbay/apps/worker/migrate.mjs");
	const servers = entry.indexOf("const processes");
	assert.ok(migrate > 0 && servers > 0 && migrate < entry.indexOf("spawn(process.execPath, [entry.file]"), "migrations run before the servers are spawned");
	assert.match(entry, /--directory", "\/opt\/payloadbay\/migrations"/);
	assert.match(entry, /if \(migrated !== 0\) \{[\s\S]*process\.exit\(migrated\)/);
});

test("SI24 the image keeps exactly the packages the worker and migrator bundles leave external", () => {
	const dockerfile = readFileSync("deploy/Dockerfile.single", "utf8");
	const external = new Set([...dockerfile.matchAll(/--external=(\S+)/g)].map((match) => match[1]));
	const kept = dockerfile.match(/^RUN bun \/keep-runtime-modules\.mjs \/source apps\/worker (.+)$/m)?.[1].split(" ");
	assert.deepEqual(kept?.sort(), [...external].sort());
	assert.match(build.steps.map((step) => step.run ?? "").join("\n"), /Build tools must not be in the runtime image/);
});

test("SI25 trimming keeps transitive packages, removes the rest and fails on a missing runtime package", () => {
	const root = mkdtempSync(join(tmpdir(), "pab-modules-"));
	try {
		const store = join(root, "node_modules/.bun");
		const direct = join(root, "apps/worker/node_modules");
		mkdirSync(direct, { recursive: true });
		for (const name of ["pg", "@scope/types", "pg-pool", "esbuild"]) mkdirSync(join(store, name.replace("/", "+"), "node_modules", name), { recursive: true });

		const link = (from: string, name: string, at: string) => {
			mkdirSync(dirname(join(at, from)), { recursive: true });
			symlinkSync(join(store, name.replace("/", "+"), "node_modules", name), join(at, from));
		};

		link("pg", "pg", direct);
		link("esbuild", "esbuild", direct);
		link("pg-pool", "pg-pool", join(store, "pg/node_modules"));
		link("@scope/types", "@scope/types", join(store, "pg-pool/node_modules"));
		// A cycle, as pg-pool and pg have in reality, must not loop forever.
		link("pg", "pg", join(store, "pg-pool/node_modules"));

		const run = (...packages: string[]) => spawnSync("bun", ["deploy/single/keep-runtime-modules.mjs", root, "apps/worker", ...packages], { encoding: "utf8" });

		const missing = run("pg", "nodemailer");
		assert.notEqual(missing.status, 0);
		assert.match(missing.stderr, /not installed/);
		assert.equal(readdirSync(store).length, 4, "a failed run removes nothing");
		const trimmed = run("pg");
		assert.equal(trimmed.status, 0, trimmed.stderr);
		assert.deepEqual(readdirSync(store).sort(), ["@scope+types", "pg", "pg-pool"]);
		assert.deepEqual(readdirSync(direct), ["pg"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("SI18 the entrypoint exits non-zero without starting a server when the migrations cannot run", () => {
	// The migration bundle does not exist on the host, which stands in for any migration failure.
	const result = spawnSync(process.execPath, ["deploy/single/run.mjs"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", DATABASE_URL: "postgres://unused@127.0.0.1:1/unused" }, timeout: 20000 });
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /not starting the server/);
	assert.doesNotMatch(result.stderr, /web stopped|worker stopped/);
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
