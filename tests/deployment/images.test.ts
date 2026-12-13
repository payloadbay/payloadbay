import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { labelArgs, resolveRun } from "../../scripts/tests/docker-resources.ts";

const labels = labelArgs(resolveRun().id);
const builtImages = ["payloadbay-bootstrap/executor:local", "payloadbay-bootstrap/app:local", "payloadbay-bootstrap/worker:local"];

// Remove the images this file built; layer cache keeps the next build fast.
test.after(() => {
	for (const image of builtImages) {
		try {
			docker(["image", "rm", image]);
		} catch {}
	}
});

const docker = (args: string[]) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test("non-root app standalone and executor runtime images start without host mounts", async () => {
	docker(["build", ...labels, "-f", "deploy/Dockerfile.executor", "-t", "payloadbay-bootstrap/executor:local", "."]);
	assert.match(docker(["run", "--rm", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "payloadbay-bootstrap/executor:local", "--version"]), /2026-10-13/);
	docker(["build", ...labels, "--target", "smoke", "-f", "deploy/Dockerfile.app", "-t", "payloadbay-bootstrap/app:local", "."]);
	const name = "pab-image-" + randomUUID().slice(0, 8);
	try {
		docker(["run", "-d", "--rm", "--name", name, "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--tmpfs", "/tmp:size=16777216", "-p", "127.0.0.1::3000", "payloadbay-bootstrap/app:local"]);
		const port = Number(docker(["port", name, "3000/tcp"]).split(":").at(-1));
		let response: Response | undefined;
		for (let i = 0; i < 100; i++) {
			try {
				response = await fetch(`http://127.0.0.1:${port}/`);
				if (response.ok) break;
			} catch {}

			await new Promise((r) => setTimeout(r, 100));
		}

		assert.equal(response?.status, 200);
		const html = await response!.text();
		assert.match(html, /Payload Bay/);
		const css = html.match(/href="([^"]+\.css[^\"]*)"/);
		assert.ok(css);
		assert.equal((await fetch(`http://127.0.0.1:${port}${css[1]}`)).status, 200);
		const container = JSON.parse(docker(["inspect", name]))[0];
		assert.equal(container.Config.User, "node");
		assert.deepEqual(container.Mounts, []);
	} finally {
		docker(["rm", "-f", name]);
	}
});

test("the app image stops promptly on SIGTERM instead of waiting for SIGKILL", () => {
	// The server runs as PID 1, where a process without its own SIGTERM handler ignores the signal and waits out the grace period.
	const name = "pab-image-stop-" + randomUUID().slice(0, 8);
	docker(["build", "--target", "smoke", "-f", "deploy/Dockerfile.app", "-t", "payloadbay-bootstrap/app:local", "."]);
	try {
		docker(["run", "-d", "--name", name, "payloadbay-bootstrap/app:local"]);
		for (let i = 0; i < 100 && !/Ready/.test(docker(["logs", name])); i++) execFileSync("sleep", ["0.1"]);
		const started = Date.now();
		docker(["stop", "--time", "20", name]);
		const seconds = (Date.now() - started) / 1000;
		assert.ok(seconds < 5, `docker stop took ${seconds}s, so the server did not handle SIGTERM`);
		assert.notEqual(docker(["inspect", "--format", "{{.State.ExitCode}}", name]), "137", "the container was killed instead of stopping");
	} finally {
		docker(["rm", "-f", name]);
	}
});

test("U253 restricted worker image delivers accepted bytes through isolated executor", async () => {
	const { withFixtures } = await import("../../scripts/tests/fixtures.ts");
	const { prepareDevelopmentDatabase: migrate } = await import("../../packages/domain/src/development.ts");
	const { database } = await import("../../packages/domain/src/db.ts");
	const { seedScope } = await import("../helpers/domain-fixtures.ts");
	const { executorFixture } = await import("../helpers/executor-fixture.ts");
	const { fixtureEnvironment } = await import("../helpers/fixture-environment.ts");
	const { compileSource, executeSource } = await import("../../packages/domain/src/executor-client.ts");
	const { receiveIngress } = await import("../../packages/domain/src/ingress.ts");
	docker(["build", ...labels, "-f", "deploy/Dockerfile.worker", "-t", "payloadbay-bootstrap/worker:local", "."]);
	await withFixtures(async (f) => {
		await migrate(f.databaseUrl);
		const pool = database(f.databaseUrl);
		const db = await pool.connect();
		const executor = await executorFixture({ network: f.network });
		const name = "pab-worker-" + randomUUID().slice(0, 8);
		let started = false;
		try {
			const scope = await seedScope(db);
			await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
			const config = { executorUrl: executor.url, executorToken: "fixture-executor-token-32-characters" };
			const ingress = await compileSource(config, { stage: "ingress", body: 'return ctx.accept({event:{body:ctx.request.body,contentType:ctx.request.contentType},response:{status:202,body:"stored"}});' });
			const processing = await compileSource(config, { stage: "processing", body: "return ctx.complete();" });

			const revision = async (value: typeof ingress) => (await db.query("INSERT INTO payloadbay.stage_revision(stage,body,body_digest,sdk_version,bundle,bundle_digest,source_map) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id", [value.stage, value.body, value.bodyDigest, value.sdkVersion, value.bundle, value.bundleDigest, JSON.stringify(value.sourceMap)])).rows[0].id;

			// Every route delivers through a target group: one healthy HTTP target on the fixture receiver.
			const group = (await db.query("INSERT INTO payloadbay.target_group(project_id,name) VALUES($1,'Receivers') RETURNING id", [scope.project])).rows[0].id;
			await db.query("INSERT INTO payloadbay.target(group_id,name,position,delivery_url,health_url,healthy) VALUES($1,'primary',1,'http://http:8080/delivery','http://http:8080/health',true)", [group]);
			await db.query("UPDATE payloadbay.endpoint SET forward_group_id=$1 WHERE id=$2", [group, scope.endpoint]);
			const publication = (await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,dependency_digest,created_by) VALUES($1,$2,$3,'fixture','fixture-owner') RETURNING id", [scope.endpoint, await revision(ingress), await revision(processing)])).rows[0].id;
			await db.query("UPDATE payloadbay.endpoint SET active_publication_id=$1 WHERE id=$2", [publication, scope.endpoint]);
			const key = (await db.query("SELECT ingress_key FROM payloadbay.endpoint")).rows[0].ingress_key;
			const response = await receiveIngress(
				pool,
				{
					key,
					body: new Uint8Array([0, 255, 42]),
					headers: {},
					method: "POST",
					url: "https://fixture.test",
				},
				{ encryptionKey: "fixture-encryption-key-32-characters", run: (input) => executeSource(config, input) },
			);
			assert.equal(response.status, 202);
			const env = fixtureEnvironment(f, "http://app:3000");
			env.DATABASE_URL = f.containerDatabaseUrl;
			env.SMTP_HOST = "smtp";
			env.SMTP_PORT = "1025";
			env.EXECUTOR_URL = "http://executor:8080";
			const keys = ["DATABASE_URL", "PUBLIC_URL", "SMTP_HOST", "SMTP_PORT", "SMTP_FROM", "SMTP_SECURE", "BETTER_AUTH_SECRET", "PAYLOADBAY_ENCRYPTION_KEY", "PAYLOADBAY_BOOTSTRAP_SECRET", "PAYLOADBAY_EXECUTOR_TOKEN", "PAYLOADBAY_BROKER_SECRET", "PAYLOADBAY_DEPLOYMENT_MODE", "PAYLOADBAY_ALLOW_PRIVATE_TARGETS", "EXECUTOR_URL"];
			docker(["run", "--rm", "-d", "--name", name, "--network", f.network, "--network-alias", "worker", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--pids-limit", "128", "--memory", "512m", "--tmpfs", "/tmp:size=16777216,mode=1777", ...keys.flatMap((key) => ["-e", key + "=" + env[key]]), "payloadbay-bootstrap/worker:local"]);
			started = true;
			let state = "";
			for (let i = 0; i < 100; i++) {
				state = (await db.query("SELECT state FROM payloadbay.execution")).rows[0].state;
				if (state === "succeeded") break;
				await new Promise((r) => setTimeout(r, 50));
			}

			assert.equal(state, "succeeded", "worker image must deliver to the route's target group");
			const receipts = await (await fetch(f.httpUrl + "/receipts")).json();
			assert.equal(receipts.length, 1);
			assert.equal(receipts[0].body, Buffer.from([0, 255, 42]).toString("base64"));
			assert.equal((await db.query("SELECT status_code FROM payloadbay.delivery_attempt")).rows[0].status_code, 200);
			const { identity } = await import("../helpers/auth-fixtures.ts");
			const { permissions } = await import("../../packages/contracts/src/permissions.ts");
			const { queueChannelTest } = await import("../../packages/domain/src/notification-testing.ts");
			const { readServerConfig } = await import("../../packages/domain/src/config.ts");
			await identity(db, "fixture-owner");
			await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','instance',$1,'owner',$2)", [scope.installation, permissions]);
			const testMessage = await queueChannelTest(pool, { userId: "fixture-owner" }, "smtp", readServerConfig(env));
			let mailState = "";
			for (let i = 0; i < 200; i++) {
				mailState = (await db.query("SELECT state FROM payloadbay.platform_job WHERE id=$1", [testMessage.jobId])).rows[0].state;
				if (mailState === "succeeded") break;
				await new Promise((resolve) => setTimeout(resolve, 50));
			}

			assert.equal(mailState, "succeeded", "The built worker image must render and deliver branded HTML email");
			const mailbox = await (await fetch(f.mailUrl + "/api/v1/messages")).json();
			assert.equal(mailbox.total, 1);
			const email = await (await fetch(f.mailUrl + "/api/v1/message/" + mailbox.messages[0].ID)).json();
			assert.match(email.HTML, /email-card/);
			assert.match(email.Text, /synthetic notification/);
			const container = JSON.parse(docker(["inspect", name]))[0];
			assert.equal(container.Config.User, "node");
			assert.deepEqual(container.Mounts, []);
		} finally {
			if (started) docker(["rm", "-f", name]);
			await executor.stop();
			db.release();
			await pool.end();
		}
	});
});
