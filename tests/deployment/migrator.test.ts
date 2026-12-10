import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { withFixtures } from "../../scripts/tests/fixtures.ts";

const restricted = ["--rm", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--tmpfs", "/tmp:size=16777216"];

test("RI02 PostgreSQL archive restores binary events, pinned code, encrypted secrets and pending jobs", async () => {
	const { prepareDevelopmentDatabase } = await import("../../packages/domain/src/development.ts");
	const { seedScope, seedEvent } = await import("../helpers/domain-fixtures.ts");
	const { encryptPrivate, decryptPrivate } = await import("../../packages/domain/src/private-crypto.ts");
	await withFixtures(async (fixture) => {
		await prepareDevelopmentDatabase(fixture.databaseUrl);
		const db = new Client({ connectionString: fixture.databaseUrl });
		await db.connect();
		const restoredName = "restore_" + randomUUID().replaceAll("-", "");
		let restored: Client | undefined;
		try {
			const scope = await seedScope(db);
			const event = await seedEvent(db, scope);
			const execution = (await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id) VALUES($1,$2,$3) RETURNING id", [event, scope.endpoint, scope.publication])).rows[0].id;
			const key = "fixture-restore-encryption-key-32-characters";
			const encrypted = encryptPrivate({ value: "synthetic-restored-secret" }, key);
			const secret = (await db.query("INSERT INTO payloadbay.secret_version(scope_type,scope_id,name,version,encrypted_value,key_id) VALUES('project',$1,'restore-test',1,$2,'v1') RETURNING id", [scope.project, encrypted])).rows[0].id;
			await db.query("SELECT payloadbay.enqueue('process_event',$1::json,now(),'restore-pending',0::smallint)", [JSON.stringify({ executionId: execution })]);
			const clientImage = "postgres:17.12-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7";

			const pg = (database: string) => ["run", ...restricted, "--network", fixture.network, "--env", "PGHOST=postgres", "--env", "PGUSER=fixture", "--env", "PGPASSWORD=fixture-only", "--env", "PGDATABASE=" + database, clientImage];

			const archive = execFileSync("docker", [...pg(new URL(fixture.containerDatabaseUrl).pathname.slice(1)), "pg_dump", "--format=custom"], { stdio: ["ignore", "pipe", "pipe"] });
			assert.equal(archive.subarray(0, 5).toString(), "PGDMP");
			await db.query(`CREATE DATABASE "${restoredName}"`);
			execFileSync("docker", ["run", "--interactive", ...pg(restoredName).slice(1), "pg_restore", "--dbname", restoredName, "--exit-on-error", "--single-transaction"], { input: archive, stdio: ["pipe", "pipe", "pipe"] });
			const restoredUrl = new URL(fixture.databaseUrl);
			restoredUrl.pathname = "/" + restoredName;
			restored = new Client({ connectionString: restoredUrl.toString() });
			await restored.connect();
			assert.deepEqual((await restored.query("SELECT original_body FROM payloadbay.event WHERE id=$1", [event])).rows[0].original_body, Buffer.from([0, 255, 42]));
			const pinned = (await restored.query("SELECT publication_id,state FROM payloadbay.execution WHERE id=$1", [execution])).rows[0];
			assert.deepEqual(pinned, { publication_id: scope.publication, state: "queued" });
			assert.equal((await restored.query("SELECT count(*)::int AS n FROM graphile_worker._private_jobs WHERE key='restore-pending'")).rows[0].n, 1);
			const ciphertext = (await restored.query("SELECT encrypted_value FROM payloadbay.secret_version WHERE id=$1", [secret])).rows[0].encrypted_value;
			assert.deepEqual(decryptPrivate(ciphertext, key), { value: "synthetic-restored-secret" });
			assert.throws(() => decryptPrivate(ciphertext, "different-fixture-encryption-key"));
			await assert.rejects(restored.query("UPDATE payloadbay.stage_revision SET body='changed' WHERE id=(SELECT processing_revision_id FROM payloadbay.publication WHERE id=$1)", [scope.publication]));
			assert.equal((await restored.query("SELECT pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE oid='payloadbay.prune_expired_events(timestamptz,integer)'::regprocedure")).rows[0].owner, "payloadbay_retention");
			assert.equal((await restored.query("SELECT has_function_privilege('public','payloadbay.prune_expired_events(timestamptz,integer)','EXECUTE') AS allowed")).rows[0].allowed, false);
		} finally {
			await restored?.end();
			await db.query(`DROP DATABASE IF EXISTS "${restoredName}" WITH (FORCE)`);
			await db.end();
		}
	});
});

test("RI03 fresh PostgreSQL cluster restores original roles before owned database objects", async () => {
	const { prepareDevelopmentDatabase } = await import("../../packages/domain/src/development.ts");
	const { seedScope, seedEvent } = await import("../helpers/domain-fixtures.ts");
	await withFixtures(async (fixture) => {
		await prepareDevelopmentDatabase(fixture.databaseUrl);
		const db = new Client({ connectionString: fixture.databaseUrl });
		await db.connect();
		const target = "pab-restore-" + randomUUID().slice(0, 8);
		let started = false;
		try {
			const scope = await seedScope(db);
			const event = await seedEvent(db, scope);
			const clientImage = "postgres:17.12-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7";
			const source = ["run", ...restricted, "--network", fixture.network, "--env", "PGHOST=postgres", "--env", "PGUSER=fixture", "--env", "PGPASSWORD=fixture-only", "--env", "PGDATABASE=" + new URL(fixture.containerDatabaseUrl).pathname.slice(1), clientImage];
			const roles = execFileSync("docker", [...source, "pg_dumpall", "--globals-only", "--no-role-passwords", "--no-tablespaces"], { stdio: ["ignore", "pipe", "pipe"] });
			const archive = execFileSync("docker", [...source, "pg_dump", "--format=custom"], { stdio: ["ignore", "pipe", "pipe"] });
			execFileSync("docker", ["run", "--detach", "--rm", "--name", target, "--env", "POSTGRES_USER=fixture", "--env", "POSTGRES_PASSWORD=fixture-restore-only", "--env", "POSTGRES_DB=restore_target", "--tmpfs", "/var/lib/postgresql/data", clientImage], { stdio: ["ignore", "pipe", "pipe"] });
			started = true;
			const command = ["exec", "--env", "PGPASSWORD=fixture-restore-only", target, "psql", "--host=127.0.0.1", "--username=fixture", "--dbname=restore_target", "--no-psqlrc", "--tuples-only", "--no-align", "--set=ON_ERROR_STOP=1"];
			let ready = false;
			for (let attempt = 0; attempt < 100; attempt++) {
				if (spawnSync("docker", [...command, "--command=SELECT 1"], { stdio: "ignore" }).status === 0) {
					ready = true;
					break;
				}

				await new Promise((resolve) => setTimeout(resolve, 100));
			}

			assert.equal(ready, true, "A new cluster must finish initialization");
			// Preserve the original bootstrap role identity. PostgreSQL documents its
			// duplicate CREATE ROLE as the one expected globals-restore error.
			const restoreRoles = spawnSync("docker", ["exec", "--interactive", "--env", "PGPASSWORD=fixture-restore-only", target, ...command.slice(4).filter((value) => value !== "--set=ON_ERROR_STOP=1")], { input: roles, encoding: "utf8" });
			assert.equal(restoreRoles.status, 0);
			assert.deepEqual(restoreRoles.stderr.trim().split("\n").filter(Boolean), ['ERROR:  role "fixture" already exists']);
			execFileSync("docker", ["exec", "--interactive", "--env", "PGPASSWORD=fixture-restore-only", target, "pg_restore", "--host=127.0.0.1", "--username=fixture", "--dbname=restore_target", "--exit-on-error", "--single-transaction"], { input: archive, stdio: ["pipe", "pipe", "pipe"] });

			const query = (sql: string) => execFileSync("docker", [...command, "--command", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

			assert.equal(query(`SELECT encode(original_body,'hex') FROM payloadbay.event WHERE id='${event}'`), "00ff2a");
			assert.equal(query("SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='payloadbay.prune_expired_events(timestamptz,integer)'::regprocedure"), "payloadbay_retention");
			assert.equal(query("SELECT has_function_privilege('public','payloadbay.prune_expired_events(timestamptz,integer)','EXECUTE')"), "f");
			assert.equal(query("SELECT rolcanlogin FROM pg_roles WHERE rolname='payloadbay_retention'"), "f");
		} finally {
			if (started) execFileSync("docker", ["rm", "--force", target], { stdio: ["ignore", "pipe", "pipe"] });
			await db.end();
		}
	});
});
