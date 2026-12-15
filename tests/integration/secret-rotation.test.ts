import test from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import type { ExecuteOptions, ExecutionResult } from "../../apps/executor/src/supervisor.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { receiveIngress } from "../../packages/domain/src/ingress.ts";
import { activatePublication, publish } from "../../packages/domain/src/publication.ts";
import { endSecretOverlap, listSecretRoutes, rotateSecret, switchSecretRoutes } from "../../packages/domain/src/secret-rotation.ts";
import { createSecret, listSecrets, revokeSecret, type SecretUse } from "../../packages/domain/src/secrets.ts";
import { authFixture, identity } from "../helpers/auth-fixtures.ts";
import { seedReceiver, seedScope } from "../helpers/domain-fixtures.ts";

const key = "fixture-encryption-key-32-characters";
const owner = { userId: "fixture-owner" };
const hour = 3600;

type Scope = Awaited<ReturnType<typeof seedScope>>;

type Fixture = Parameters<Parameters<typeof authFixture>[0]>[0] & { scope: Scope };

async function fixture(run: (f: Fixture) => Promise<void>) {
	await authFixture(async (f) => {
		const scope = await seedScope(f.db);
		await identity(f.db, "fixture-owner");
		await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
		const receiver = await seedReceiver(f.db, scope);
		try {
			await run({ ...f, scope });
		} finally {
			await receiver.close();
		}
	});
}

/** Publishes a version whose stages and middleware pin the given secrets, makes it current and gives the route matching drafts. */
async function pin(db: PoolClient, endpoint: string, pins: { ingress?: Record<string, string>; processing?: Record<string, string>; middleware?: Record<string, string> }) {
	const shared = { ingress: { sdkVersion: "1", secrets: pins.ingress ?? {} }, processing: { sdkVersion: "1", secrets: pins.processing ?? {} } };
	const effective = pins.middleware
		? [
				{
					id: "00000000-0000-4000-8000-000000000001",
					scopeType: "project",
					scopeId: "00000000-0000-4000-8000-000000000002",
					stage: "ingress",
					position: 1,
					bundle: "middleware",
					failurePolicy: "required",
					version: 1,
					secretBindings: pins.middleware,
					manifest: { sdkVersion: "1", secrets: pins.middleware },
				},
			]
		: [];
	const id = (await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,shared_versions,dependency_digest,created_by,effective_bindings,created_at) SELECT $1,ingress_revision_id,processing_revision_id,$2,'fixture','fixture-owner',$3,clock_timestamp() FROM payloadbay.publication WHERE endpoint_id=$1 LIMIT 1 RETURNING id", [endpoint, JSON.stringify(shared), JSON.stringify(effective)])).rows[0].id as string;
	await db.query("UPDATE payloadbay.endpoint SET active_publication_id=$1 WHERE id=$2", [id, endpoint]);
	for (const stage of ["ingress", "processing"] as const) await db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body,secret_bindings) VALUES($1,$2,'return ctx.complete();',$3) ON CONFLICT(endpoint_id,stage) DO UPDATE SET secret_bindings=EXCLUDED.secret_bindings", [endpoint, stage, JSON.stringify(pins[stage] ?? {})]);

	return id;
}

async function route(db: PoolClient, project: string, name: string) {
	const id = (await db.query("INSERT INTO payloadbay.endpoint(project_id,name,slug,ingress_key) VALUES($1,$2,$3,gen_random_uuid()::text) RETURNING id", [project, name, name.toLowerCase()])).rows[0].id as string;
	await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,dependency_digest,created_by) SELECT $1,ingress_revision_id,processing_revision_id,'fixture','fixture-owner' FROM payloadbay.publication LIMIT 1", [id]);

	return id;
}

type Behaviour = "reject" | "respond" | "throw";

/** A script that checks the request body against its secrets, the way a signature check does, without needing the executor. */
function verifier(names: string[], behaviour: Behaviour = "reject") {
	const runs: Record<string, string>[] = [];

	const run = async (options: ExecuteOptions): Promise<ExecutionResult> => {
		const input = options.input as { secrets: Record<string, string>; request: { body: Uint8Array } };

		const finish = (decision: unknown) =>
			({
				decision,
				logs: [],
				peakRssBytes: 0,
				durationMs: 1,
			}) as unknown as ExecutionResult;

		if (options.bundle === "middleware" && !Object.keys(input.secrets).length) return finish({ kind: "continue" });
		runs.push(input.secrets);
		const valid = new TextDecoder().decode(input.request.body) === names.map((name) => input.secrets[name]).join(" ");
		if (valid) return finish(options.stage === "ingress_middleware" ? { kind: "continue" } : { kind: "accept", event: { body: input.request.body, contentType: "text/plain" }, response: { status: 202, body: "stored" } });
		if (behaviour === "throw") throw Error("signature mismatch");

		return finish(behaviour === "respond" ? { kind: "respondOnly", response: { status: 401, body: "bad signature" } } : { kind: "reject", response: { status: 401, body: "bad signature" } });
	};

	return { run, runs };
}

async function send(f: Fixture, body: string, run: (options: ExecuteOptions) => Promise<ExecutionResult>, endpoint = f.scope.endpoint) {
	const ingress = (await f.db.query("SELECT ingress_key FROM payloadbay.endpoint WHERE id=$1", [endpoint])).rows[0].ingress_key as string;

	return (
		await receiveIngress(
			f.pool,
			{
				key: ingress,
				body: new TextEncoder().encode(body),
				headers: { "content-type": "text/plain" },
				method: "POST",
				url: "https://fixture.test",
			},
			{ encryptionKey: key, run },
		)
	).status;
}

const project = (f: Fixture) => ({ type: "project" as const, id: f.scope.project });

const secret = (f: Fixture, name: string, value: string) => createSecret(f.pool, owner, { scope: project(f), name, value }, key);

const rotate = (f: Fixture, secretId: string, input: Partial<Parameters<typeof rotateSecret>[2]> = {}) =>
	rotateSecret(
		f.pool,
		owner,
		{
			secretId,
			value: "new",
			expectedVersion: 1,
			endpointIds: [f.scope.endpoint],
			overlapSeconds: hour,
			...input,
		},
		key,
	);

const active = async (f: Fixture, endpoint = f.scope.endpoint) => (await f.db.query("SELECT p.*,e.config_version FROM payloadbay.endpoint e JOIN payloadbay.publication p ON p.id=e.active_publication_id WHERE e.id=$1", [endpoint])).rows[0];

test("a rotation makes the new version live at once and both signatures pass until the overlap ends by time", async () => {
	await fixture(async (f) => {
		const old = await secret(f, "SIGNING", "old");
		const before = await pin(f.db, f.scope.endpoint, { ingress: { SIGNING: old.id }, processing: { SIGNING: old.id } });
		await f.db.query("UPDATE payloadbay.draft SET body='unpublished edit' WHERE endpoint_id=$1 AND stage='ingress'", [f.scope.endpoint]);
		const { run, runs } = verifier(["SIGNING"]);
		assert.equal(await send(f, "old", run), 202);

		const rotated = await rotate(f, old.id, { note: " Stripe live " });
		assert.deepEqual(rotated.routes, [{ endpoint_id: f.scope.endpoint, status: "switched" }]);
		assert.equal(rotated.secret.version, 2);
		assert.equal(rotated.secret.note, "Stripe live");
		assert.equal(JSON.stringify(rotated).includes("new"), false, "the value is never returned");

		const current = await active(f);
		assert.notEqual(current.id, before);
		assert.equal(current.config_version, 2);
		assert.equal(current.note, "Rotated SIGNING to v2");
		assert.equal(current.shared_versions.ingress.secrets.SIGNING, rotated.secret.id);
		assert.equal(current.shared_versions.processing.secrets.SIGNING, rotated.secret.id);
		const published = (await f.db.query("SELECT ingress_revision_id,processing_revision_id FROM payloadbay.publication WHERE id=$1", [before])).rows[0];
		assert.deepEqual({ ingress_revision_id: current.ingress_revision_id, processing_revision_id: current.processing_revision_id }, published, "the same scripts stay live; the draft does not go live");
		const draft = (await f.db.query("SELECT body,version,secret_bindings FROM payloadbay.draft WHERE endpoint_id=$1 AND stage='ingress'", [f.scope.endpoint])).rows[0];
		assert.equal(draft.body, "unpublished edit");
		assert.equal(draft.version, 2);
		assert.equal(draft.secret_bindings.SIGNING, rotated.secret.id);

		runs.length = 0;
		assert.equal(await send(f, "new", run), 202);
		assert.equal(runs.length, 1, "a request that passes runs once");
		assert.equal(await send(f, "old", run), 202);
		assert.deepEqual(
			runs.slice(1).map((secrets) => secrets.SIGNING),
			["new", "old"],
		);
		assert.equal(await send(f, "forged", run), 401);
		const events = (await f.db.query("SELECT ingress_outcome,publication_id FROM payloadbay.event ORDER BY received_at")).rows;
		assert.deepEqual(
			events.map((event) => event.ingress_outcome),
			["accept", "accept", "accept", "reject"],
			"each request is recorded once, with its final outcome",
		);

		const [, listed] = await listSecrets(f.pool, owner, project(f));
		assert.equal(listed.id, old.id);
		assert.ok(listed.overlap!.until > new Date(Date.now() + 3500_000) && listed.overlap!.until < new Date(Date.now() + 3700_000));
		assert.ok(listed.overlap!.last_used_at);
		assert.equal(listed.used_by[0].current, false);
		assert.ok(listed.used_by[0].accepts_until);

		// Nothing runs in between: the time alone ends the overlap.
		await f.db.query("UPDATE payloadbay.secret_rotation SET old_valid_until=clock_timestamp()-interval '1 second'");
		assert.equal(await send(f, "old", run), 401);
		assert.equal(await send(f, "new", run), 202);
		assert.equal((await listSecrets(f.pool, owner, project(f)))[1].overlap, null);
		const audit = (await f.db.query("SELECT redacted_diff FROM payloadbay.audit WHERE operation='code.secret_switched'")).rows[0].redacted_diff;
		assert.equal(audit.secret, "SIGNING");
		assert.equal(audit.overlapSeconds, hour);
	});
});

test("scripts that answer with an error or throw are covered too, and an unavailable executor is not retried", async () => {
	await fixture(async (f) => {
		const old = await secret(f, "SIGNING", "old");
		await pin(f.db, f.scope.endpoint, { ingress: { SIGNING: old.id } });
		await rotate(f, old.id);
		for (const behaviour of ["respond", "throw"] as const) {
			const { run } = verifier(["SIGNING"], behaviour);
			assert.equal(await send(f, "old", run), 202, behaviour);
			assert.equal(await send(f, "new", run), 202, behaviour);
		}

		assert.equal(await send(f, "forged", verifier(["SIGNING"], "respond").run), 401);
		await assert.rejects(send(f, "forged", verifier(["SIGNING"], "throw").run), /signature mismatch/);

		const { AppError } = await import("../../packages/contracts/src/errors.ts");
		let calls = 0;
		await assert.rejects(
			send(f, "old", async () => {
				calls++;
				throw new AppError("executor_unavailable", 503, "Script execution unavailable");
			}),
			{ code: "executor_unavailable" },
		);
		assert.equal(calls, 1);

		// A first run that uses up its time leaves the retries a budget of their own, and no more than that.
		const slow = verifier(["SIGNING"]);
		let first = true;
		assert.equal(
			await send(f, "old", async (options) => {
				if (first) {
					first = false;
					throw Error("deadline");
				}

				assert.ok(options.deadlineMs! <= 2000);

				return slow.run(options);
			}),
			202,
		);
	});
});

test("an overlap ends at once when the user stops it or revokes the old version", async () => {
	await fixture(async (f) => {
		const old = await secret(f, "SIGNING", "old");
		await pin(f.db, f.scope.endpoint, { ingress: { SIGNING: old.id } });
		const second = await rotate(f, old.id);
		const { run } = verifier(["SIGNING"]);
		assert.equal(await send(f, "old", run), 202);
		await identity(f.db, "viewer");
		await f.db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'viewer')", [f.scope.installation]);
		await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('viewer','project',$1,'custom',ARRAY['metadata.read','secrets.use'])", [f.scope.project]);
		await assert.rejects(endSecretOverlap(f.pool, { userId: "viewer" }, old.id), { code: "forbidden" });
		assert.deepEqual(await endSecretOverlap(f.pool, owner, old.id), { ended: 1 });
		assert.deepEqual(await endSecretOverlap(f.pool, owner, old.id), { ended: 0 }, "repeating it is harmless");
		assert.equal((await f.db.query("SELECT count(*)::int AS n FROM payloadbay.audit WHERE operation='secret.overlap_ended'")).rows[0].n, 1);
		assert.equal(await send(f, "old", run), 401);

		await rotate(f, second.secret.id, { value: "newest", expectedVersion: 2, overlapSeconds: 86400 });
		assert.equal(await send(f, "new", run), 202);
		assert.equal(await send(f, "old", run), 401, "a value whose overlap was ended does not come back");
		await revokeSecret(f.pool, owner, second.secret.id);
		assert.equal(await send(f, "new", run), 401);
		assert.equal(await send(f, "newest", run), 202);
	});
});

test("a second rotation keeps earlier values only as long as the new choice allows", async () => {
	await fixture(async (f) => {
		const first = await secret(f, "SIGNING", "one");
		await pin(f.db, f.scope.endpoint, { ingress: { SIGNING: first.id } });
		const { run } = verifier(["SIGNING"]);
		const second = await rotate(f, first.id, { value: "two", overlapSeconds: 86400 });
		const third = await rotate(f, second.secret.id, { value: "three", expectedVersion: 2 });
		for (const value of ["one", "two", "three"]) assert.equal(await send(f, value, run), 202, value);
		const remaining = (await f.db.query("SELECT max(old_valid_until)<clock_timestamp()+interval '61 minutes' AS capped FROM payloadbay.secret_rotation")).rows[0];
		assert.equal(remaining.capped, true);
		await rotate(f, third.secret.id, { value: "four", expectedVersion: 3, overlapSeconds: 0 });
		for (const value of ["one", "two", "three"]) assert.equal(await send(f, value, run), 401, value);
		assert.equal(await send(f, "four", run), 202);
	});
});

test("middleware pins rotate, two secrets can overlap at once and an older value bound on purpose stays", async () => {
	await fixture(async (f) => {
		const a = await secret(f, "ALPHA", "a1");
		const b = await secret(f, "BETA", "b1");
		await pin(f.db, f.scope.endpoint, { ingress: { ALPHA: a.id, BETA: b.id }, processing: { ALPHA: a.id } });
		await rotate(f, a.id, { value: "a2" });
		await rotate(f, b.id, { value: "b2" });
		const { run } = verifier(["ALPHA", "BETA"]);
		for (const body of ["a2 b2", "a1 b2", "a2 b1", "a1 b1"]) assert.equal(await send(f, body, run), 202, body);
		assert.equal(await send(f, "a1 b3", run), 401);

		const other = await route(f.db, f.scope.project, "Middleware");
		await f.db.query("UPDATE payloadbay.endpoint SET forward_group_id=(SELECT forward_group_id FROM payloadbay.endpoint WHERE id=$1) WHERE id=$2", [f.scope.endpoint, other]);
		const shared = await secret(f, "SHARED", "s1");
		const second = await createSecret(f.pool, owner, { scope: project(f), name: "SHARED", value: "s2" }, key);
		await pin(f.db, other, { middleware: { SHARED: second.id, PREVIOUS: shared.id } });
		const rotated = await rotate(f, second.id, { value: "s3", expectedVersion: 2, endpointIds: [other] });
		const [binding] = (await active(f, other)).effective_bindings;
		assert.deepEqual(binding.secretBindings, { SHARED: rotated.secret.id, PREVIOUS: shared.id });
		assert.deepEqual(binding.manifest.secrets, binding.secretBindings);
		const checks = verifier(["SHARED"]);

		// Only the middleware checks; the script itself reads no secret.
		const accepting = async (options: ExecuteOptions) =>
			options.stage === "ingress"
				? ({
						decision: { kind: "accept", event: { body: (options.input as { request: { body: Uint8Array } }).request.body, contentType: "text/plain" }, response: { status: 202, body: "" } },
						logs: [],
						peakRssBytes: 0,
						durationMs: 1,
					} as unknown as ExecutionResult)
				: checks.run(options);

		assert.equal(await send(f, "s3", accepting, other), 202);
		assert.equal(await send(f, "s2", accepting, other), 202);
		assert.equal(await send(f, "s1", accepting, other), 401);
		const usage = (await listSecrets(f.pool, owner, project(f))).find((row) => row.id === rotated.secret.id)!;
		assert.deepEqual(
			(usage.used_by as SecretUse[]).map((use) => [use.endpoint_name, use.current]),
			[["Middleware", true]],
		);
	});
});

test("making an older version current keeps the rotated secret, also after several rotations", async () => {
	await fixture(async (f) => {
		const first = await secret(f, "SIGNING", "one");
		const untouched = await pin(f.db, f.scope.endpoint, {});
		const old = await pin(f.db, f.scope.endpoint, { ingress: { SIGNING: first.id }, middleware: { SIGNING: first.id } });
		const second = await rotate(f, first.id, { value: "two" });
		const third = await rotate(f, second.secret.id, { value: "three", expectedVersion: 2, overlapSeconds: 0 });
		let version = (await active(f)).config_version as number;

		const back = await activatePublication(f.pool, owner, { endpointId: f.scope.endpoint, publicationId: old, expectedVersion: version });
		assert.notEqual(back.id, old);
		assert.deepEqual(back.secrets, [{ name: "SIGNING", version: 3 }]);
		const current = await active(f);
		assert.equal(current.id, back.id);
		assert.match(current.note, /^Scripts of v\d+ with SIGNING v3$/);
		assert.equal(current.shared_versions.ingress.secrets.SIGNING, third.secret.id);
		assert.equal(current.effective_bindings[0].secretBindings.SIGNING, third.secret.id);
		const { run } = verifier(["SIGNING"]);
		assert.equal(await send(f, "one", run), 401);
		assert.equal(await send(f, "three", run), 202);
		assert.equal((await f.db.query("SELECT redacted_diff->>'scriptsOf' AS source FROM payloadbay.audit WHERE operation='code.rolled_back'")).rows[0].source, old);

		version = back.version;
		const plain = await activatePublication(f.pool, owner, { endpointId: f.scope.endpoint, publicationId: untouched, expectedVersion: version });
		assert.equal(plain.id, untouched, "a version without rotated secrets is activated as it is");

		// Publishing freezes middleware again; its stored binding still names the first version.
		const { withoutRetiredSecrets } = await import("../../packages/domain/src/secret-rotation.ts");
		assert.deepEqual(await withoutRetiredSecrets(f.db, f.scope.endpoint, [{ stage: "ingress", secretBindings: { SIGNING: first.id, OTHER: "unrelated" } }]), [{ stage: "ingress", secretBindings: { SIGNING: third.secret.id, OTHER: "unrelated" } }]);
		assert.deepEqual(await withoutRetiredSecrets(f.db, f.scope.endpoint, [{ stage: "ingress", secretBindings: { SIGNING: second.secret.id, PREVIOUS: first.id } }]), [{ stage: "ingress", secretBindings: { SIGNING: third.secret.id, PREVIOUS: first.id } }]);
		assert.deepEqual(await withoutRetiredSecrets(f.db, f.scope.endpoint, [{ stage: "ingress", secretBindings: { SIGNING: third.secret.id, PREVIOUS: first.id } }]), [{ stage: "ingress", secretBindings: { SIGNING: third.secret.id, PREVIOUS: first.id } }]);
	});
});

test("routes the user may not publish are listed but stay, hidden ones are only counted and nothing is switched by id", async () => {
	await fixture(async (f) => {
		const organization = { type: "organization" as const, id: f.scope.organization };
		const shared = await createSecret(f.pool, owner, { scope: organization, name: "SHARED", value: "old" }, key);
		await pin(f.db, f.scope.endpoint, { ingress: { SHARED: shared.id } });

		const add = async (name: string) => (await f.db.query("INSERT INTO payloadbay.project(workspace_id,name,slug,owner_user_id) VALUES($1,$2,$3,'fixture-owner') RETURNING id", [f.scope.workspace, name, name.toLowerCase()])).rows[0].id as string;

		const readable = await add("Readable");
		const hidden = await add("Hidden");
		const drafts = await add("Drafts");
		const readableRoute = await route(f.db, readable, "Billing");
		const hiddenRoute = await route(f.db, hidden, "Confidential");
		const draftRoute = await route(f.db, drafts, "Drafted");
		for (const endpoint of [readableRoute, hiddenRoute]) await pin(f.db, endpoint, { processing: { SHARED: shared.id } });
		await f.db.query("INSERT INTO payloadbay.draft(endpoint_id,stage,body,secret_bindings) VALUES($1,'ingress','',$2),($1,'processing','','{}')", [draftRoute, JSON.stringify({ SHARED: shared.id })]);

		await identity(f.db, "operator");
		await f.db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'operator')", [f.scope.installation]);
		const operator = { userId: "operator" };

		const grant = (type: string, id: string, rights: string[]) => f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('operator',$1,$2,'custom',$3)", [type, id, rights]);

		await assert.rejects(listSecretRoutes(f.pool, operator, shared.id), { code: "forbidden" });
		await assert.rejects(listSecretRoutes(f.pool, owner, f.scope.endpoint), { code: "not_found" });
		await grant("organization", f.scope.organization, ["secrets.manage", "secrets.use"]);
		await grant("project", f.scope.project, ["metadata.read", "code.read", "code.publish"]);
		await grant("project", readable, ["metadata.read"]);
		await grant("project", drafts, ["metadata.read", "code.edit"]);

		const listed = await listSecretRoutes(f.pool, operator, shared.id);
		assert.equal(listed.hidden, 1);
		assert.deepEqual(
			listed.routes.map((item) => [item.endpoint_name, item.version, item.current, item.draft, item.can_switch]),
			[
				["Billing", 1, true, true, false],
				["Drafted", 1, false, true, true],
				["Fixture", 1, true, true, true],
			],
		);
		assert.equal(JSON.stringify(listed).includes("Confidential"), false);

		const result = await rotateSecret(
			f.pool,
			operator,
			{
				secretId: shared.id,
				value: "new",
				expectedVersion: 1,
				endpointIds: [f.scope.endpoint, f.scope.endpoint, readableRoute, hiddenRoute, draftRoute],
				overlapSeconds: hour,
			},
			key,
		);
		assert.deepEqual(
			result.routes.map((item) => [item.endpoint_id, item.status, item.code]),
			[
				[f.scope.endpoint, "switched", undefined],
				[readableRoute, "failed", "forbidden"],
				[hiddenRoute, "failed", "not_found"],
				[draftRoute, "draft", undefined],
			],
		);
		for (const endpoint of [readableRoute, hiddenRoute]) assert.equal((await active(f, endpoint)).shared_versions.processing.secrets.SHARED, shared.id, "stays on the old version");

		// The rest can follow later, without storing the value again.
		const retried = await switchSecretRoutes(f.pool, owner, { secretId: result.secret.id, endpointIds: [readableRoute, f.scope.endpoint], overlapSeconds: hour });
		assert.deepEqual(
			retried.routes.map((item) => item.status),
			["switched", "unchanged"],
		);
		assert.equal((await f.db.query("SELECT old_valid_until<=clock_timestamp() AS ended FROM payloadbay.secret_rotation WHERE endpoint_id=$1", [readableRoute])).rows[0].ended, true, "no overlap where only processing reads the secret");
		await assert.rejects(switchSecretRoutes(f.pool, { userId: "nobody" }, { secretId: result.secret.id, endpointIds: [readableRoute], overlapSeconds: 0 }));

		// A key limited to another scope can't see these routes.
		const local = await secret(f, "LOCAL", "x");
		const outside = await switchSecretRoutes(f.pool, owner, { secretId: local.id, endpointIds: [readableRoute], overlapSeconds: 0 });
		assert.equal(outside.routes[0].code, "invalid_secret_binding");
	});
});

test("one route that can't switch does not undo the others, and two people can't rotate past each other", async () => {
	await fixture(async (f) => {
		const old = await secret(f, "SIGNING", "old");
		await pin(f.db, f.scope.endpoint, { ingress: { SIGNING: old.id } });
		const broken = await route(f.db, f.scope.project, "Broken");
		await pin(f.db, broken, { ingress: { SIGNING: old.id } });
		await f.db.query("CREATE FUNCTION payloadbay.reject_switch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.note IS NOT NULL AND NEW.endpoint_id=TG_ARGV[0]::uuid THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$");
		await f.db.query(`CREATE TRIGGER synthetic_switch BEFORE INSERT ON payloadbay.publication FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_switch('${broken}')`);
		const before = await active(f, broken);
		const result = await rotate(f, old.id, { endpointIds: [broken, f.scope.endpoint] });
		assert.deepEqual(
			result.routes.map((item) => item.status),
			["failed", "switched"],
		);
		assert.equal(result.routes[0].message!.includes("synthetic"), false);
		assert.equal((await active(f, broken)).id, before.id);
		assert.equal((await f.db.query("SELECT version FROM payloadbay.draft WHERE endpoint_id=$1 AND stage='ingress'", [broken])).rows[0].version, 1, "a failed route keeps its draft as well");
		await f.db.query("DROP TRIGGER synthetic_switch ON payloadbay.publication");
		assert.equal((await switchSecretRoutes(f.pool, owner, { secretId: result.secret.id, endpointIds: [broken], overlapSeconds: hour })).routes[0].status, "switched");

		await assert.rejects(rotate(f, old.id, { value: "late" }), { code: "version_conflict" });
		await assert.rejects(rotate(f, old.id, { value: "x".repeat(8193), expectedVersion: 2 }), { code: "invalid_input" });
		assert.equal((await f.db.query("SELECT count(*)::int AS n FROM payloadbay.secret_version")).rows[0].n, 2);
	});
});

test("secrets show who stored a version and when, also for versions from before that was recorded", async () => {
	await fixture(async (f) => {
		const old = await createSecret(
			f.pool,
			owner,
			{
				scope: project(f),
				name: "SIGNING",
				value: "old",
				note: "From the provider dashboard",
			},
			key,
		);
		await rotate(f, old.id, { endpointIds: [] });
		await f.db.query("UPDATE payloadbay.secret_version SET created_at=NULL,created_by=NULL WHERE id=$1", [old.id]);
		const [next, previous] = await listSecrets(f.pool, owner, project(f));
		for (const row of [next, previous]) {
			assert.equal(row.created_by_name, "fixture-owner");
			assert.ok(row.created_at instanceof Date);
			assert.equal(row.can_manage, true);
		}

		assert.equal(previous.note, "From the provider dashboard");
		assert.equal(next.note, null);
	});
});

test("a publish note is stored with the version", async () => {
	await fixture(async (f) => {
		await pin(f.db, f.scope.endpoint, {});

		const compile = async (input: { stage: string; body: string }) =>
			({
				...input,
				bodyDigest: "fixture",
				sdkVersion: "1",
				bundle: "fixture",
				bundleDigest: "fixture",
				sourceMap: {},
				compatibilityDate: "2026-07-01",
			}) as never;

		const published = await publish(f.pool, owner, {
			endpointId: f.scope.endpoint,
			expectedVersion: 1,
			draftVersions: { ingress: 1, processing: 1 },
			note: "  Accept test events  ",
			compile: compile as never,
		});
		assert.equal((await f.db.query("SELECT note FROM payloadbay.publication WHERE id=$1", [published.id])).rows[0].note, "Accept test events");
	});
});
