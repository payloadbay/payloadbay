import test from "node:test";
import assert from "node:assert/strict";
import { withFixtures } from "../../scripts/tests/fixtures.ts";
import { prepareDevelopmentDatabase as migrate } from "../../packages/domain/src/development.ts";
import { database } from "../../packages/domain/src/db.ts";
import { licenseByDefault } from "../helpers/auth-fixtures.ts";
import { seedScope, seedEvent } from "../helpers/domain-fixtures.ts";
import { claimExecution, type Authority } from "../../packages/domain/src/execution-lease.ts";
import type { Pool, PoolClient } from "pg";

// Execution history, replay and route deletion. Delivery to targets is covered by the forwarding and routing tests.

type DeliveryFixtureData = {
	pool: Pool;
	db: PoolClient;
	authority: Authority;
};

async function deliveryFixture(run: (f: DeliveryFixtureData) => Promise<void>) {
	await withFixtures(async (f) => {
		await migrate(f.databaseUrl);
		const pool = database(f.databaseUrl);
		await licenseByDefault(pool);
		const db = await pool.connect();
		try {
			const scope = await seedScope(db);
			await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
			const event = await seedEvent(db, scope);
			const execution = (await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id) VALUES($1,$2,$3) RETURNING id", [event, scope.endpoint, scope.publication])).rows[0].id;
			await claimExecution(pool, execution, 1, "fixture-worker");
			await run({
				pool,
				db,
				authority: {
					executionId: execution,
					endpointId: scope.endpoint,
					generation: 1,
					owner: "fixture-worker",
				},
			});
		} finally {
			db.release();
			await pool.end();
		}
	});
}

test("U143 failed event replay creates separate durable execution history", async () => {
	const { replayEvent } = await import("../../packages/domain/src/replay.ts");
	const { finishExecution } = await import("../../packages/domain/src/execution-lease.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		await finishExecution(pool, authority, { kind: "fail", reason: "application unavailable" });
		const previous = (await db.query("SELECT row_to_json(x) AS row FROM payloadbay.execution x WHERE id=$1", [authority.executionId])).rows[0].row;
		const event = (await db.query("SELECT e.id,e.publication_id,ep.project_id FROM payloadbay.event e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id")).rows[0];
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'custom',ARRAY['events.replay'])", [event.project_id]);
		const result = await replayEvent(pool, { userId: "fixture-owner" }, { eventId: event.id, key: "manual-replay" });
		assert.ok(result.id, "replay must create new execution identity");
		assert.notEqual(result.id, authority.executionId);
		const next = (await db.query("SELECT * FROM payloadbay.execution WHERE id=$1", [result.id])).rows[0];
		assert.equal(next.state, "queued");
		assert.equal(next.event_id, event.id);
		assert.equal(next.publication_id, event.publication_id);
		assert.equal(next.replay_of_id, authority.executionId);
		assert.deepEqual((await db.query("SELECT row_to_json(x) AS row FROM payloadbay.execution x WHERE id=$1", [authority.executionId])).rows[0].row, previous);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.event")).rows[0].n, 1);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM graphile_worker.jobs")).rows[0].n, 1);
	});
});

test("U145 replay idempotency rejects changed policy under the same key", async () => {
	const { replayEvent } = await import("../../packages/domain/src/replay.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const event = (await db.query("SELECT e.event_id,ep.project_id FROM payloadbay.execution e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id WHERE e.id=$1", [authority.executionId])).rows[0];
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'custom',ARRAY['events.replay'])", [event.project_id]);
		const actor = { userId: "fixture-owner" };
		const input = { eventId: event.event_id, key: "retry-request" };
		const first = await replayEvent(pool, actor, input);
		const again = await replayEvent(pool, actor, input);
		assert.equal(again.id, first.id);
		assert.equal(again.reused, true);
		await assert.rejects(replayEvent(pool, actor, { ...input, publicationPolicy: "current" }), { code: "replay_input_changed" });
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.execution")).rows[0].n, 2);
	});
});

test("U146 replay keeps original publication after active version changes", async () => {
	const { replayEvent } = await import("../../packages/domain/src/replay.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const event = (await db.query("SELECT e.event_id,e.publication_id,ep.project_id FROM payloadbay.execution e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id WHERE e.id=$1", [authority.executionId])).rows[0];
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'custom',ARRAY['events.replay'])", [event.project_id]);
		const current = (await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,dependency_digest,created_by) SELECT endpoint_id,ingress_revision_id,processing_revision_id,'new-fixture','fixture-owner' FROM payloadbay.publication WHERE id=$1 RETURNING id", [event.publication_id])).rows[0].id;
		await db.query("UPDATE payloadbay.endpoint SET active_publication_id=$1 WHERE id=$2", [current, authority.endpointId]);
		const replay = await replayEvent(pool, { userId: "fixture-owner" }, { eventId: event.event_id, key: "original-policy" });
		assert.equal((await db.query("SELECT publication_id FROM payloadbay.execution WHERE id=$1", [replay.id])).rows[0].publication_id, event.publication_id, "default replay must retain original publication");
	});
});

test("bulk replay freezes selected events, supports a chosen version and rolls back invalid batches", async () => {
	const { replayEvents } = await import("../../packages/domain/src/replay.ts");
	const { selectReplayEvents } = await import("../../packages/domain/src/events.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const event = (await db.query("SELECT e.event_id,e.publication_id,ep.project_id FROM payloadbay.execution e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id WHERE e.id=$1", [authority.executionId])).rows[0];
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'custom',ARRAY['events.replay','metadata.read'])", [event.project_id]);
		const second = (await db.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,accepted_body,headers,content_type) VALUES($1,$2,''::bytea,''::bytea,'{}','text/plain') RETURNING id", [authority.endpointId, event.publication_id])).rows[0].id;
		const input = {
			eventIds: [event.event_id, second],
			key: "bulk-fixture",
			publicationPolicy: "selected" as const,
			publicationId: event.publication_id,
		};
		const selected = await selectReplayEvents(pool, { userId: "fixture-owner" }, { projectId: event.project_id, publicationId: event.publication_id });
		assert.deepEqual([...selected.ids].sort(), [...input.eventIds].sort());
		assert.equal((await selectReplayEvents(pool, { userId: "fixture-owner" }, { projectId: event.project_id, publicationId: crypto.randomUUID() })).count, 0);
		const first = await replayEvents(pool, { userId: "fixture-owner" }, input);
		assert.equal(first.count, 2);
		const again = await replayEvents(pool, { userId: "fixture-owner" }, input);
		assert.deepEqual(
			again.executions.map((item) => item.id),
			first.executions.map((item) => item.id),
		);
		assert.ok(again.executions.every((item) => item.reused));
		const before = (await db.query("SELECT count(*)::int AS n FROM payloadbay.execution")).rows[0].n;
		const usageBefore = (await db.query("SELECT metric,quantity::text FROM payloadbay.usage_counter ORDER BY metric")).rows;
		await assert.rejects(replayEvents(pool, { userId: "fixture-owner" }, { ...input, key: "bad-batch", eventIds: [second, crypto.randomUUID()] }), { code: "not_found" });
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.execution")).rows[0].n, before);
		await assert.rejects(replayEvents(pool, { userId: "fixture-owner" }, { ...input, key: "bad-version", publicationId: crypto.randomUUID() }), { code: "publication_unavailable" });
		assert.deepEqual((await db.query("SELECT metric,quantity::text FROM payloadbay.usage_counter ORDER BY metric")).rows, usageBefore);
	});
});

test("UX66 unused routes delete without erasing history or crossing permissions", async () => {
	const { createEndpoint, deleteEndpoint } = await import("../../packages/domain/src/endpoints.ts");
	const { permissions } = await import("../../packages/contracts/src/permissions.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const projectId = (await db.query("SELECT project_id FROM payloadbay.endpoint WHERE id=$1", [authority.endpointId])).rows[0].project_id;
		await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','project',$1,'owner',$2)", [projectId, permissions]);
		const actor = { userId: "fixture-owner" };
		await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) SELECT a.installation_id,'uninvited' FROM payloadbay.admission a WHERE a.user_id='fixture-owner' LIMIT 1");
		const group = (await db.query("INSERT INTO payloadbay.target_group(project_id,name) VALUES($1,'Receivers') RETURNING id", [projectId])).rows[0];
		const route = await createEndpoint(pool, actor, {
			projectId,
			name: "Unused",
			slug: "unused-delete",
			groupId: group.id,
		});
		await assert.rejects(deleteEndpoint(pool, { userId: "uninvited" }, route.id, route.config_version), { code: "forbidden" });
		await assert.rejects(deleteEndpoint(pool, actor, route.id, route.config_version + 1), { code: "version_conflict" });
		await deleteEndpoint(pool, actor, route.id, route.config_version);
		assert.equal((await db.query("SELECT 1 FROM payloadbay.draft WHERE endpoint_id=$1", [route.id])).rowCount, 0);
		const { listAudit } = await import("../../packages/domain/src/audit.ts");
		const history = await listAudit(pool, actor, { type: "project", id: projectId }, {});
		assert.equal(history.items.find((entry) => entry.operation === "endpoint.deleted" && entry.resourceId === route.id)?.resourceName, "Unused");

		const current = (await db.query("SELECT config_version FROM payloadbay.endpoint WHERE id=$1", [authority.endpointId])).rows[0];
		await assert.rejects(deleteEndpoint(pool, actor, authority.endpointId, current.config_version), { code: "resource_in_use" });
		assert.equal((await db.query("SELECT 1 FROM payloadbay.execution WHERE id=$1", [authority.executionId])).rowCount, 1);
		const scripted = (await db.query("SELECT p.id FROM payloadbay.publication p JOIN payloadbay.stage_revision r ON r.id=p.processing_revision_id WHERE r.sdk_version<>'native' LIMIT 1")).rows[0];
		await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,dependency_digest,created_by) SELECT endpoint_id,ingress_revision_id,processing_revision_id,'unreferenced','fixture-owner' FROM payloadbay.publication WHERE id=$1", [scripted.id]);
		await assert.rejects(db.query("DELETE FROM payloadbay.publication WHERE dependency_digest='unreferenced'"), /immutable history/, "a publication with code stays immutable even when nothing refers to it");
	});
});

test("processing retries keep distinct inspection records and fenced completions", async () => {
	const { finishExecution } = await import("../../packages/domain/src/execution-lease.ts");
	await deliveryFixture(async ({ pool, db, authority }) => {
		const retried = await finishExecution(pool, authority, { kind: "retry", reason: "Receiver unavailable", delayMs: 0 });
		const next = await claimExecution(pool, authority.executionId, retried.dispatch_generation, "retry-worker");
		assert.equal(next.attempt_number, 2);
		await assert.rejects(finishExecution(pool, authority, { kind: "complete" }), { code: "stale_execution" });
		await finishExecution(pool, { ...authority, generation: next.dispatch_generation, owner: "retry-worker" }, { kind: "complete" });
		const history = (await db.query("SELECT attempt_number,state,result,ended_at IS NOT NULL AS ended FROM payloadbay.processing_attempt WHERE execution_id=$1 ORDER BY attempt_number", [authority.executionId])).rows;
		assert.deepEqual(history, [
			{
				attempt_number: 1,
				state: "retry_wait",
				result: { kind: "retry", reason: "Receiver unavailable", delayMs: 0 },
				ended: true,
			},
			{
				attempt_number: 2,
				state: "succeeded",
				result: { kind: "complete" },
				ended: true,
			},
		]);
	});
});
