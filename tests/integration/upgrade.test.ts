import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { withFixtures } from "../../scripts/tests/fixtures.ts";
import { migrate, type MigrationOptions } from "../../packages/domain/src/migrate.ts";
import { database } from "../../packages/domain/src/db.ts";
import { listEvents, eventDetails, eventPayload, deliveryAttemptDetails } from "../../packages/domain/src/events.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";

const releases = new URL("../../packages/domain/drizzle/", import.meta.url);
const shipped = (await readdir(releases)).filter((name) => /^[0-9]+_.*\.sql$/.test(name)).sort();
const [previous] = shipped;
const head = shipped.at(-1)!;

const applyRelease = (url: string, options: MigrationOptions = {}) => migrate(url, { directory: releases, ...options });

async function connect(url: string) {
	const db = new Client({ connectionString: url });
	await db.connect();

	return db;
}

const recorded = async (db: Client) => (await db.query("SELECT name FROM payloadbay.schema_migration ORDER BY name")).rows.map((row) => row.name as string);

/** A copy of the shipped release set that tests can damage without touching the repository. */
async function releaseCopy() {
	const folder = await mkdtemp(join(tmpdir(), "pab-upgrade-"));
	await cp(releases, folder, { recursive: true });

	return { folder, url: pathToFileURL(folder + "/"), cleanup: () => rm(folder, { recursive: true, force: true }) };
}

/**
 * Schema source that has not merged into a release migration yet. Feature branches never commit generated migrations
 * (master CI generates one after the merge), so the shipped history can trail the source. Generate the same incremental
 * SQL drizzle-kit would for that difference, against a copy of the shipped snapshots, and apply it, so the application's own
 * services are exercised against the head the merge will produce. Nothing is applied when the source matches the history.
 */
async function applyPendingSourceSchema(db: Client) {
	const copy = await releaseCopy();
	try {
		const before = new Set(await readdir(copy.folder));
		const domain = new URL("../../packages/domain/", import.meta.url);
		const config = join(copy.folder, "pending.config.mjs");
		await writeFile(
			config,
			`export default ${JSON.stringify({
				dialect: "postgresql",
				schema: new URL("src/schema.ts", domain).pathname,
				out: relative(domain.pathname, copy.folder),
				schemaFilter: ["payloadbay"],
				tablesFilter: ["!schema_migration"],
			})};\n`,
		);
		const generated = spawnSync(process.execPath, [new URL("node_modules/drizzle-kit/bin.cjs", domain).pathname, "generate", "--config", config], { cwd: domain.pathname, encoding: "utf8", env: { ...process.env, DATABASE_URL: "" } });
		assert.equal(generated.status, 0, generated.stdout + generated.stderr);
		const created = (await readdir(copy.folder)).filter((name) => !before.has(name) && /^[0-9]+_.*\.sql$/.test(name));
		assert.ok(created.length <= 1, "one pending delta at most");
		for (const name of created) for (const statement of (await readFile(join(copy.folder, name), "utf8")).split("--> statement-breakpoint")) if (statement.trim()) await db.query(statement);

		return created.length;
	} finally {
		await copy.cleanup();
	}
}

/** An operator's installation as the earliest released schema left it: two projects, binary events, executions and attempts. */
async function seedPreviousRelease(db: Client) {
	const one = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows[0].id as string;

	const installation = await one("INSERT INTO payloadbay.installation(bootstrap_state) VALUES('complete') RETURNING id");
	await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'fixture-owner'),($1,'fixture-member')", [installation]);
	const organization = await one("INSERT INTO payloadbay.organization(installation_id,name,slug,owner_user_id) VALUES($1,'Acme','acme','fixture-owner') RETURNING id", [installation]);
	await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [organization, permissions]);
	const workspace = await one("INSERT INTO payloadbay.workspace(installation_id,organization_id,name,slug,owner_user_id) VALUES($1,$2,'Production','production','fixture-owner') RETURNING id", [installation, organization]);

	const revision = (stage: string) => one("INSERT INTO payloadbay.stage_revision(stage,body,body_digest,sdk_version,bundle,bundle_digest,source_map) VALUES($1,'return ctx.complete();','digest','1','bundle','digest','{}') RETURNING id", [stage]);

	const projects: { project: string; endpoint: string; publication: string }[] = [];
	for (const slug of ["billing", "shipping"]) {
		const project = await one("INSERT INTO payloadbay.project(workspace_id,name,slug,owner_user_id) VALUES($1,$2,$3,'fixture-owner') RETURNING id", [workspace, slug, slug]);
		const endpoint = await one("INSERT INTO payloadbay.endpoint(project_id,name,slug,ingress_key) VALUES($1,$2,$3,gen_random_uuid()::text) RETURNING id", [project, slug + " webhook", slug]);
		const publication = await one("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,dependency_digest,created_by) VALUES($1,$2,$3,'digest','fixture-owner') RETURNING id", [endpoint, await revision("ingress"), await revision("processing")]);
		await db.query("UPDATE payloadbay.endpoint SET active_publication_id=$1 WHERE id=$2", [publication, endpoint]);
		projects.push({ project, endpoint, publication });
	}

	const events: string[] = [];
	const attempts: string[] = [];
	for (const [index, scope] of projects.entries()) {
		for (let n = 0; n < 3; n++) {
			const body = Buffer.from([0, 255, 42, index, n]);
			const event = await one("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,headers,content_type,accepted_body) VALUES($1,$2,$3,$4,'application/octet-stream',$3) RETURNING id", [scope.endpoint, scope.publication, body, JSON.stringify({ "x-sequence": String(n) })]);
			events.push(event);
			const state = n === 0 ? "succeeded" : n === 1 ? "retry_wait" : "queued";
			const execution = await one("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id,state,attempt_number) VALUES($1,$2,$3,$4,$5) RETURNING id", [event, scope.endpoint, scope.publication, state, n]);
			if (n < 2) {
				await db.query("INSERT INTO payloadbay.managed_operation(execution_id,operation_id,input_digest,destination_snapshot,generation,state) VALUES($1,'send','digest','{}',1,$2)", [execution, n === 0 ? "succeeded" : "failed"]);
				attempts.push(await one("INSERT INTO payloadbay.delivery_attempt(execution_id,operation_id,execution_attempt,generation,ended_at,status_code,response_body,duration_ms) VALUES($1,'send',$2,1,now(),$3,$4,12) RETURNING id", [execution, n, n === 0 ? 204 : 503, Buffer.from("receiver says " + n)]));
			}

			if (n === 2) await db.query("INSERT INTO payloadbay.dispatch(execution_id,endpoint_id,generation,job_key,claim_deadline_at) VALUES($1,$2,1,$3,now()+interval '1 minute')", [execution, scope.endpoint, "job-" + index]);
		}
	}

	return {
		installation,
		organization,
		workspace,
		projects,
		events,
		attempts,
	};
}

const counted = ["installation", "admission", "organization", "workspace", "project", "endpoint", "stage_revision", "publication", "grant_record", "event", "execution", "managed_operation", "delivery_attempt", "dispatch"];

async function counts(db: Client) {
	const result: Record<string, number> = {};
	for (const table of counted) result[table] = (await db.query(`SELECT count(*)::int AS n FROM payloadbay.${table}`)).rows[0].n;

	return result;
}

test("UP1 an existing database at the earliest release upgrades to head with its data intact", async () => {
	assert.ok(shipped.length > 1, "an upgrade needs more than one shipped migration");
	await withFixtures(async (fixture) => {
		const first = await applyRelease(fixture.databaseUrl, { through: previous });
		assert.deepEqual(first, { applied: [previous], head: previous });
		const db = await connect(fixture.databaseUrl);
		const pool = database(fixture.databaseUrl);
		try {
			const seeded = await seedPreviousRelease(db);
			const before = await counts(db);
			assert.equal(before.event, 6);
			assert.equal(before.delivery_attempt, 4);
			assert.deepEqual(await recorded(db), [previous]);

			const upgraded = await applyRelease(fixture.databaseUrl);
			assert.deepEqual(upgraded, { applied: shipped.slice(1), head });
			assert.deepEqual(await recorded(db), shipped);
			assert.deepEqual(await counts(db), before);

			// Upgrade really changed the schema: the delivery attempt gained target columns the first release lacked.
			assert.equal((await db.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='payloadbay' AND table_name='delivery_attempt' AND column_name='target_name'")).rows[0].n, 1);
			assert.ok((await db.query("SELECT to_regclass('payloadbay.target') AS name")).rows[0].name);

			// Key rows survive byte for byte.
			const events = (await db.query("SELECT id,original_body,accepted_body,headers,endpoint_id,publication_id FROM payloadbay.event ORDER BY original_body")).rows;
			assert.deepEqual(
				events.map((row) => [...row.original_body]),
				[0, 1].flatMap((index) => [0, 1, 2].map((n) => [0, 255, 42, index, n])),
			);
			assert.deepEqual(events[1].headers, { "x-sequence": "1" });
			assert.equal(events[0].publication_id, seeded.projects[0].publication);
			assert.equal((await db.query("SELECT role_preset,permissions FROM payloadbay.grant_record WHERE scope_id=$1", [seeded.organization])).rows[0].role_preset, "owner");
			assert.deepEqual((await db.query("SELECT state,count(*)::int AS n FROM payloadbay.execution GROUP BY state ORDER BY state")).rows, [
				{ state: "queued", n: 2 },
				{ state: "retry_wait", n: 2 },
				{ state: "succeeded", n: 2 },
			]);
			assert.equal((await db.query("SELECT convert_from(response_body,'UTF8') AS body FROM payloadbay.delivery_attempt WHERE id=$1", [seeded.attempts[0]])).rows[0].body, "receiver says 0");

			// Foreign keys are all validated, none were dropped for the upgrade, and no row lost its parent.
			assert.deepEqual((await db.query("SELECT conname FROM pg_constraint WHERE connamespace='payloadbay'::regnamespace AND contype='f' AND NOT convalidated")).rows, []);
			assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_constraint WHERE connamespace='payloadbay'::regnamespace AND conname IN ('execution_event_endpoint','dispatch_execution_endpoint','delivery_operation')")).rows[0].n, 3);
			const orphans = await db.query(
				`SELECT (SELECT count(*) FROM payloadbay.event e WHERE NOT EXISTS (SELECT 1 FROM payloadbay.endpoint p WHERE p.id=e.endpoint_id)) AS events,
				        (SELECT count(*) FROM payloadbay.execution x WHERE NOT EXISTS (SELECT 1 FROM payloadbay.event e WHERE e.id=x.event_id AND e.endpoint_id=x.endpoint_id)) AS executions,
				        (SELECT count(*) FROM payloadbay.delivery_attempt a WHERE NOT EXISTS (SELECT 1 FROM payloadbay.managed_operation m WHERE m.execution_id=a.execution_id AND m.operation_id=a.operation_id)) AS attempts,
				        (SELECT count(*) FROM payloadbay.workspace w WHERE NOT EXISTS (SELECT 1 FROM payloadbay.organization o WHERE o.id=w.organization_id)) AS workspaces`,
			);
			assert.deepEqual(orphans.rows[0], {
				events: "0",
				executions: "0",
				attempts: "0",
				workspaces: "0",
			});

			// The application reads upgraded data through its own services, on the head the merge will produce.
			await applyPendingSourceSchema(db);
			const actor = { userId: "fixture-owner" };
			const requests = await listEvents(pool, actor, { projectId: seeded.projects[0].project });
			assert.equal(requests.items.length, 3);
			const attemptsView = await listEvents(pool, actor, { view: "attempts", projectId: seeded.projects[1].project });
			assert.equal(attemptsView.items.length, 2);
			const details = await eventDetails(pool, actor, seeded.events[0]);
			assert.equal(details.endpointId, seeded.projects[0].endpoint);
			assert.equal(details.executions.length, 1);
			assert.equal(details.attempts.length, 1);
			assert.equal((await eventPayload(pool, actor, seeded.events[0])).originalBody, Buffer.from([0, 255, 42, 0, 0]).toString("base64"));
			assert.equal((await deliveryAttemptDetails(pool, actor, seeded.attempts[0])).status, 204);

			// A second run is a no-op that leaves the recorded history untouched.
			const history = (await db.query("SELECT name,digest,applied_at FROM payloadbay.schema_migration ORDER BY name")).rows;
			assert.deepEqual(await applyRelease(fixture.databaseUrl), { applied: [], head });
			assert.deepEqual((await db.query("SELECT name,digest,applied_at FROM payloadbay.schema_migration ORDER BY name")).rows, history);
			assert.deepEqual(await counts(db), before);
		} finally {
			await pool.end();
			await db.end();
		}
	});
});

test("UP2 an empty database migrates to head, then re-running is a no-op", async () => {
	await withFixtures(async (fixture) => {
		assert.deepEqual(await applyRelease(fixture.databaseUrl), { applied: shipped, head });
		assert.deepEqual(await applyRelease(fixture.databaseUrl), { applied: [], head });
		const db = await connect(fixture.databaseUrl);
		try {
			assert.deepEqual(await recorded(db), shipped);
		} finally {
			await db.end();
		}
	});
});

test("UP3 a database newer than the image is refused before any change", async () => {
	await withFixtures(async (fixture) => {
		await applyRelease(fixture.databaseUrl);
		const db = await connect(fixture.databaseUrl);
		try {
			await db.query("INSERT INTO payloadbay.schema_migration(name,digest) VALUES('9999_from_a_newer_release.sql','digest')");
			await db.query("CREATE TABLE payloadbay.marker(id integer)");
			await assert.rejects(applyRelease(fixture.databaseUrl), (error: any) => error.code === "migration_database_newer" && /9999_from_a_newer_release\.sql/.test(error.publicMessage));
			// An image that ships fewer migrations than the database holds is equally refused.
			await db.query("DELETE FROM payloadbay.schema_migration WHERE name='9999_from_a_newer_release.sql'");
			await assert.rejects(applyRelease(fixture.databaseUrl, { directory: new URL("../fixtures/schema-history/", import.meta.url) }), { code: "migration_database_newer" });
			assert.deepEqual(await recorded(db), shipped);
		} finally {
			await db.end();
		}
	});
});

test("UP4 a missing, unlisted or partially applied migration history is refused with a specific error", async () => {
	await withFixtures(async (fixture) => {
		const copy = await releaseCopy();
		const db = await connect(fixture.databaseUrl);
		try {
			// The image lost a migration that its own journal lists.
			await rm(join(copy.folder, shipped[2]));
			await assert.rejects(migrate(fixture.databaseUrl, { directory: copy.url }), (error: any) => error.code === "migration_missing" && error.publicMessage.includes(shipped[2]));
			await assert.rejects(db.query("SELECT 1 FROM payloadbay.schema_migration"), /does not exist/);
			// A file no journal entry accounts for.
			await cp(new URL(shipped[2], releases), join(copy.folder, shipped[2]));
			await writeFile(join(copy.folder, "9998_unreviewed.sql"), "SELECT 1;");
			await assert.rejects(migrate(fixture.databaseUrl, { directory: copy.url }), { code: "migration_unlisted" });
			await rm(join(copy.folder, "9998_unreviewed.sql"));

			// The database skipped a migration that an image applies before one it already recorded.
			await applyRelease(fixture.databaseUrl);
			await db.query("DELETE FROM payloadbay.schema_migration WHERE name=$1", [shipped[1]]);
			await assert.rejects(applyRelease(fixture.databaseUrl), (error: any) => error.code === "migration_history_gap" && error.publicMessage.includes(shipped[1]));
			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.schema_migration")).rows[0].n, shipped.length - 1);

			// A recorded migration whose SQL no longer matches what was applied.
			await db.query("INSERT INTO payloadbay.schema_migration(name,digest) VALUES($1,(SELECT digest FROM payloadbay.schema_migration WHERE name=$2))", [shipped[1], shipped[0]]);
			await assert.rejects(applyRelease(fixture.databaseUrl), { code: "migration_digest_mismatch" });
			await assert.rejects(applyRelease(fixture.databaseUrl, { through: "0000_not_shipped.sql" }), { code: "migration_unknown" });
		} finally {
			await db.end();
			await copy.cleanup();
		}
	});
});

test("UP5 a failing migration rolls back completely and can be retried after the fix", async () => {
	await withFixtures(async (fixture) => {
		const copy = await releaseCopy();
		const db = await connect(fixture.databaseUrl);
		try {
			await migrate(fixture.databaseUrl, { directory: copy.url, through: shipped[1] });
			const source = await readFile(join(copy.folder, shipped[2]), "utf8");
			await writeFile(join(copy.folder, shipped[2]), source + "\n--> statement-breakpoint\nCREATE TABLE payloadbay.upgrade_probe(id integer);\nSELECT 1/0;\n");
			await assert.rejects(migrate(fixture.databaseUrl, { directory: copy.url }), /division by zero/);
			assert.deepEqual(await recorded(db), shipped.slice(0, 2));
			assert.equal((await db.query("SELECT to_regclass('payloadbay.upgrade_probe') AS name")).rows[0].name, null);
			await writeFile(join(copy.folder, shipped[2]), source);
			assert.deepEqual((await migrate(fixture.databaseUrl, { directory: copy.url })).applied, shipped.slice(2));
		} finally {
			await db.end();
			await copy.cleanup();
		}
	});
});

test("UP6 a schema created before migrations were tracked needs an explicit baseline", async () => {
	await withFixtures(async (fixture) => {
		await applyRelease(fixture.databaseUrl, { through: previous });
		const db = await connect(fixture.databaseUrl);
		try {
			await seedPreviousRelease(db);
			// Simulate a database initialized by the development push: schema and data, no migration history.
			await db.query("DELETE FROM payloadbay.schema_migration");
			await assert.rejects(applyRelease(fixture.databaseUrl), (error: any) => error.code === "migration_untracked_database" && /--baseline-through/.test(error.publicMessage));
			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.schema_migration")).rows[0].n, 0);
			await assert.rejects(applyRelease(fixture.databaseUrl, { baselineThrough: "0000_not_shipped.sql" }), { code: "migration_unknown" });
			const result = await applyRelease(fixture.databaseUrl, { baselineThrough: previous });
			assert.deepEqual(result, { applied: shipped.slice(1), head });
			assert.deepEqual(await recorded(db), shipped);
			assert.equal((await counts(db)).event, 6);
			// Baselines are only for untracked databases.
			await assert.rejects(applyRelease(fixture.databaseUrl, { baselineThrough: head }), { code: "migration_baseline_rejected" });
		} finally {
			await db.end();
		}
	});
	await withFixtures(async (fixture) => {
		await assert.rejects(applyRelease(fixture.databaseUrl, { baselineThrough: previous }), { code: "migration_baseline_rejected" });
	});
});

test("UP7 the migration CLI reports refusals plainly and exits non-zero without leaking connection details", async () => {
	await withFixtures(async (fixture) => {
		const run = (args: string[] = []) => spawnSync(process.execPath, ["--import", "tsx", "scripts/migrate.ts", ...args], { env: { PATH: process.env.PATH, MIGRATION_DATABASE_URL: fixture.databaseUrl }, encoding: "utf8", timeout: 60000 });

		const upgraded = run();
		assert.equal(upgraded.status, 0, upgraded.stderr);
		assert.match(upgraded.stdout, new RegExp(`Payload Bay migrations complete: ${shipped.length} applied, database at ${head}`));
		const again = run();
		assert.equal(again.status, 0, again.stderr);
		assert.match(again.stdout, new RegExp(`0 applied, database at ${head}`));
		const db = await connect(fixture.databaseUrl);
		try {
			await db.query("INSERT INTO payloadbay.schema_migration(name,digest) VALUES('9999_newer.sql','digest')");
			const refused = run();
			assert.equal(refused.status, 1);
			assert.match(refused.stderr, /Payload Bay migration failed; migration_database_newer: .*9999_newer\.sql/);
			assert.doesNotMatch(refused.stderr, /fixture-only|postgres:\/\//);
			await db.query("DELETE FROM payloadbay.schema_migration");
			const untracked = run();
			assert.equal(untracked.status, 1);
			assert.match(untracked.stderr, /migration_untracked_database/);
			const baselined = run(["--baseline-through", head]);
			assert.equal(baselined.status, 0, baselined.stderr);
			assert.match(baselined.stdout, new RegExp(`0 applied, database at ${head}`));
			assert.deepEqual(await recorded(db), shipped);
		} finally {
			await db.end();
		}
	});
});
