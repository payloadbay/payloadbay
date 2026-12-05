import { Client } from "pg";
import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { initializeLibrarySchemas } from "./library-schema.ts";
import { AppError } from "../../contracts/src/errors.ts";

const migrationFile = /^[0-9]+_.*\.sql$/;

export type MigrationOptions = {
	/** Stop after this migration file (inclusive). Used by tests and staged rollouts. */
	through?: string;
	directory?: URL;
	/**
	 * Operator assertion for a database created by the development push before release migrations existed:
	 * record every migration up to and including this one as already applied, without running it.
	 */
	baselineThrough?: string;
};

export type MigrationResult = { applied: string[]; head: string };

const refuse = (code: string, message: string) => new AppError(code, 409, message);

/** Names of the release migrations that ship with this image, in application order. */
async function shippedMigrations(directory: URL) {
	let names: string[];
	try {
		names = (await readdir(directory)).filter((name) => migrationFile.test(name)).sort();
	} catch {
		throw new AppError("release_migrations_unavailable", 503, "CI-generated release migrations are unavailable");
	}

	if (!names.length) throw new AppError("release_migrations_unavailable", 503, "CI-generated release migrations are unavailable");
	// The Drizzle journal is the release manifest. A listed migration without a file means a damaged image.
	let journal: string[] | undefined;
	try {
		journal = (JSON.parse(await readFile(new URL("meta/_journal.json", directory), "utf8")) as { entries: { tag: string }[] }).entries.map((entry) => entry.tag + ".sql");
	} catch {
		journal = undefined;
	}

	if (journal) {
		const missing = journal.filter((name) => !names.includes(name));
		if (missing.length) throw refuse("migration_missing", "Release migration " + missing[0] + " is listed in the journal but absent from this image");
		const unlisted = names.filter((name) => !journal.includes(name));
		if (unlisted.length) throw refuse("migration_unlisted", "Release migration " + unlisted[0] + " is not listed in the journal");
	}

	return names;
}

const digestOf = (source: string) => createHash("sha256").update(source).digest("hex");

/**
 * Apply the reviewed release migrations to an empty or existing database.
 *
 * Every refusal happens before any schema change: a database that is newer than this image, one whose history has a
 * hole, one whose applied SQL differs from the release, and one that predates migration tracking all stop with a
 * specific error. Migrations are forward-only and each runs in its own transaction.
 */
export async function migrate(url: string, options: MigrationOptions = {}): Promise<MigrationResult> {
	const directory = options.directory ?? new URL("../drizzle/", import.meta.url);
	const names = await shippedMigrations(directory);
	for (const bound of [options.through, options.baselineThrough]) if (bound !== undefined && !names.includes(bound)) throw refuse("migration_unknown", "Migration " + bound + " is not shipped with this image");
	const target = names.filter((name) => !options.through || name <= options.through);
	const sources = new Map<string, string>();
	for (const name of names) sources.set(name, await readFile(new URL(name, directory), "utf8"));

	const client = new Client({ connectionString: url });
	await client.connect();
	try {
		await client.query("SELECT pg_advisory_lock(hashtext('payloadbay:migrations:v1'))");
		const tracked = (await client.query("SELECT to_regclass('payloadbay.schema_migration') IS NOT NULL AS present")).rows[0].present;
		const applied: { name: string; digest: string }[] = tracked ? (await client.query("SELECT name,digest FROM payloadbay.schema_migration ORDER BY name")).rows : [];
		const appliedNames = new Set(applied.map((row) => row.name));

		const newer = applied.find((row) => !sources.has(row.name));
		if (newer) throw refuse("migration_database_newer", "The database has applied migration " + newer.name + " which this image does not ship; deploy the matching or a newer image, or restore a backup");
		for (const row of applied) if (row.digest !== digestOf(sources.get(row.name)!)) throw refuse("migration_digest_mismatch", "Applied migration " + row.name + " differs from the release");
		const last = applied.length ? names.indexOf(applied[applied.length - 1].name) : 0;
		const hole = names.slice(0, last).find((name) => !appliedNames.has(name));
		if (hole) throw refuse("migration_history_gap", "Migration " + hole + " is missing from the database history before " + names[last] + "; restore a backup instead of applying out of order");

		const populated = (await client.query("SELECT to_regclass('payloadbay.installation') IS NOT NULL AS present")).rows[0].present;
		const baseline = options.baselineThrough;
		if (baseline && applied.length) throw refuse("migration_baseline_rejected", "A baseline can only be set on a database with no recorded migrations");
		if (baseline && !populated) throw refuse("migration_baseline_rejected", "A baseline requires an existing Payload Bay schema; this database is empty");
		if (!baseline && !applied.length && populated) throw refuse("migration_untracked_database", "The database holds a Payload Bay schema but records no migrations; back it up, then set a baseline with --baseline-through <migration> if it matches a shipped release");

		await client.query("CREATE SCHEMA IF NOT EXISTS payloadbay");
		await client.query("CREATE SCHEMA IF NOT EXISTS auth");
		await initializeLibrarySchemas(url);
		await client.query("CREATE TABLE IF NOT EXISTS payloadbay.schema_migration (name text PRIMARY KEY, digest text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
		const done: string[] = [];
		for (const name of target) {
			if (appliedNames.has(name)) continue;
			const source = sources.get(name)!;
			await client.query("BEGIN");
			try {
				if (!baseline || name > baseline) {
					await client.query(source);
					done.push(name);
				}

				await client.query("INSERT INTO payloadbay.schema_migration(name,digest) VALUES($1,$2)", [name, digestOf(source)]);
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			}
		}

		return { applied: done, head: target[target.length - 1] };
	} finally {
		await client.query("SELECT pg_advisory_unlock(hashtext('payloadbay:migrations:v1'))").catch(() => {});
		await client.end();
	}
}
