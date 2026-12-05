import { execFileSync } from "node:child_process";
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
	// The development diff is not idempotent against a database that holds data. initialize-only mode is therefore
	// valid for a fresh database only; an initialized one must go through the release migrator, so it fails loudly.
	const initialized = (await client.query("SELECT to_regclass('payloadbay.installation') IS NOT NULL AS present")).rows[0].present;
	if (process.env.PAYLOADBAY_SCHEMA_MODE === "initialize-only" && initialized) throw Error("Schema already initialized; initialize-only will not change it. Upgrade with the release migrator (docs/deployment/upgrades.md).");
	execFileSync(process.execPath, [fileURLToPath(new URL("../../packages/domain/node_modules/drizzle-kit/bin.cjs", import.meta.url)), "push", "--config", "drizzle.config.ts"], { cwd: fileURLToPath(new URL("../../packages/domain/", import.meta.url)), env: process.env, stdio: "inherit" });
	await client.query("CREATE TABLE IF NOT EXISTS payloadbay.schema_migration(name text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())");
	await client.query(await readFile(new URL("../../packages/domain/sql/runtime.sql", import.meta.url), "utf8"));
} finally {
	await client.query("SELECT pg_advisory_unlock(hashtext('payloadbay:migrations:v1'))").catch(() => {});
	await client.end();
}
