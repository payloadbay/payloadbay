import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { initializeLibrarySchemas } from "../../packages/domain/src/library-schema.ts";

const url = process.env.DATABASE_URL;
if (!url) throw Error("DATABASE_URL is required");
if (process.env.NODE_ENV === "production") throw Error("db:push is for development; production applies CI-generated migrations");
const client = new Client({ connectionString: url });
await client.connect();
try {
	await client.query("SELECT pg_advisory_lock(hashtext('payloadbay:migrations:v1'))");
	await client.query("CREATE SCHEMA IF NOT EXISTS payloadbay");
	await client.query("CREATE SCHEMA IF NOT EXISTS auth");
	await initializeLibrarySchemas(url);
	// drizzle-kit plans changes against its own view of the database and does not converge on one that already holds the
	// schema (it plans constraint drops that PostgreSQL rejects). The structural diff therefore runs for a fresh database only;
	// an initialized one keeps its structure and goes through the release migrator when it must change (docs/deployment/upgrades.md).
	const initialized = (await client.query("SELECT to_regclass('payloadbay.installation') IS NOT NULL AS present")).rows[0].present;
	if (process.env.PAYLOADBAY_SCHEMA_MODE === "initialize-only" && initialized) throw Error("Schema already initialized; initialize-only will not change it. Upgrade with the release migrator (docs/deployment/upgrades.md).");
	if (initialized) console.log("Schema already initialized; keeping its structure and refreshing runtime objects only. Recreate the disposable database to apply schema source changes.");
	else pushStructure();
	await client.query("CREATE TABLE IF NOT EXISTS payloadbay.schema_migration(name text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())");
	await client.query(await readFile(new URL("../../packages/domain/sql/runtime.sql", import.meta.url), "utf8"));
} finally {
	await client.query("SELECT pg_advisory_unlock(hashtext('payloadbay:migrations:v1'))").catch(() => {});
	await client.end();
}

/** drizzle-kit prints its failures and aborted prompts but still exits 0, so success is read from its own completion message. */
function pushStructure() {
	const result = spawnSync(process.execPath, [fileURLToPath(new URL("../../packages/domain/node_modules/drizzle-kit/bin.cjs", import.meta.url)), "push", "--config", "drizzle.push.config.ts"], {
		cwd: fileURLToPath(new URL("../../packages/domain/", import.meta.url)),
		env: process.env,
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
		stdio: ["ignore", "pipe", "pipe"],
	});
	process.stdout.write(result.stdout);
	process.stderr.write(result.stderr);
	if (result.error) throw result.error;
	if (result.status !== 0 || !/Changes applied|No changes detected/.test(result.stdout)) throw Error("drizzle-kit push did not complete; the schema is not initialized");
}
