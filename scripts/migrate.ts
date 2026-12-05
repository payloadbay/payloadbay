import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { migrate } from "../packages/domain/src/migrate.ts";
import { provisionRuntimeLogins } from "../packages/domain/src/runtime-logins.ts";
import { AppError } from "../packages/contracts/src/errors.ts";

const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) throw Error("MIGRATION_DATABASE_URL is required");

const option = (name: string) => {
	const at = process.argv.indexOf(name);

	return at < 0 ? undefined : process.argv[at + 1];
};

try {
	const directory = option("--directory");
	const result = await migrate(url, { directory: directory ? pathToFileURL(resolve(directory) + "/") : undefined, baselineThrough: option("--baseline-through") ?? (process.env.PAYLOADBAY_MIGRATION_BASELINE || undefined) });
	const app = process.env.PAYLOADBAY_APP_DATABASE_PASSWORD;
	const worker = process.env.PAYLOADBAY_WORKER_DATABASE_PASSWORD;
	if (app !== undefined || worker !== undefined) await provisionRuntimeLogins(url, { app: app ?? "", worker: worker ?? "" });
	console.log(`Payload Bay migrations complete: ${result.applied.length} applied, database at ${result.head}`);
} catch (error) {
	// Only migration refusals carry operator-safe text (migration file names); anything else may hold credentials.
	console.error("Payload Bay migration failed; " + (error instanceof AppError && /^(migration_|release_migrations_)/.test(error.code) ? `${error.code}: ${error.publicMessage}` : "inspect configuration and migration compatibility"));
	process.exitCode = 1;
}
