import test, { after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { authFixture, fixtureConfig } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { stopFixtures } from "../../scripts/tests/fixtures.ts";

after(stopFixtures);

test("readiness follows the worker heartbeat in the database", async () => {
	const { readInstallationReadiness } = await import("../../packages/domain/src/readiness.ts");
	await authFixture(async (fixture) => {
		await seedScope(fixture.db);
		const config = { ...fixtureConfig(fixture), executorEnabled: false };
		await fixture.db.query("UPDATE payloadbay.installation SET worker_seen_at=NULL");
		const initial = await readInstallationReadiness(fixture.pool, config);
		assert.deepEqual(
			{ ...initial, checkedAt: undefined },
			{
				ready: false,
				checkedAt: undefined,
				database: "available",
				worker: "not_seen",
				executor: "disabled",
			},
		);

		await fixture.db.query("UPDATE payloadbay.installation SET worker_seen_at=clock_timestamp()");
		assert.equal((await readInstallationReadiness(fixture.pool, config)).ready, true);

		await fixture.db.query("UPDATE payloadbay.installation SET worker_seen_at=clock_timestamp()-interval '2 minutes'");
		assert.equal((await readInstallationReadiness(fixture.pool, config)).worker, "not_seen");
	});
});

test("readiness reports an unreachable database without its error", async () => {
	const { readInstallationReadiness } = await import("../../packages/domain/src/readiness.ts");
	const pool = new pg.Pool({ connectionString: "postgres://fixture:fixture@127.0.0.1:1/fixture", connectionTimeoutMillis: 500 });
	try {
		const result = await readInstallationReadiness(pool as never, { executorUrl: "http://127.0.0.1:1", executorEnabled: false, deploymentMode: "self-hosted" });
		assert.deepEqual(
			{ ...result, checkedAt: undefined },
			{
				ready: false,
				checkedAt: undefined,
				database: "unavailable",
				worker: "unknown",
				executor: "disabled",
			},
		);
	} finally {
		await pool.end();
	}
});
