import test from "node:test";
import assert from "node:assert/strict";
import { withFixtures } from "../../scripts/tests/fixtures.ts";
import { prepareDevelopmentDatabase } from "../../packages/domain/src/development.ts";
import { database } from "../../packages/domain/src/db.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { permissions } from "../../packages/contracts/src/permissions.ts";
import { addTarget, createTargetGroup } from "../../packages/domain/src/forwarding.ts";
import { claimCraneDelivery, createTargetCraneCredential } from "../../packages/domain/src/crane.ts";
import { craneCompletion } from "../../packages/contracts/src/crane.ts";
import { subscribe } from "../../packages/domain/src/notifications-hub.ts";

const encryptionKey = "synthetic-crane-fixture-encryption-key";
const owner = { userId: "fixture-owner" };

test("Crane credentials act with their creator's access as it is now, and platform staff cannot create one", async () => {
	await withFixtures(async (f) => {
		await prepareDevelopmentDatabase(f.databaseUrl);
		const pool = database(f.databaseUrl);
		const db = await pool.connect();
		try {
			const scope = await seedScope(db);
			await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
			await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner','organization',$1,'owner',$2)", [scope.organization, permissions]);
			const group = await createTargetGroup(pool, owner, { projectId: scope.project, name: "Private receivers" });
			const target = await addTarget(pool, owner, encryptionKey, group.id, { kind: "crane", name: "Private receiver" });
			const credential = await createTargetCraneCredential(pool, owner, target.id);

			await assert.rejects(claimCraneDelivery(pool, "pabc_" + "0".repeat(64), encryptionKey), { code: "unauthenticated" });
			assert.deepEqual(await claimCraneDelivery(pool, credential.token, encryptionKey), null, "a valid credential with nothing queued gets nothing");
			await assert.rejects(createTargetCraneCredential(pool, { userId: "unrelated-customer" }, target.id));
			await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'platform-staff')", [scope.installation]);
			await db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('platform-staff','instance',$1,'owner',$2)", [scope.installation, permissions]);
			await assert.rejects(createTargetCraneCredential(pool, { userId: "platform-staff" }, target.id), { code: "forbidden" });

			// The creator loses access: the credential stops working until the access is back.
			await db.query("UPDATE payloadbay.grant_record SET permissions='{}' WHERE scope_id=$1", [scope.organization]);
			await assert.rejects(claimCraneDelivery(pool, credential.token, encryptionKey), { code: "forbidden" });
			await db.query("UPDATE payloadbay.grant_record SET permissions=$2 WHERE scope_id=$1", [scope.organization, permissions]);
			assert.deepEqual(await claimCraneDelivery(pool, credential.token, encryptionKey), null);
			assert.equal(JSON.stringify((await db.query("SELECT redacted_diff FROM payloadbay.audit")).rows).includes(credential.token), false);
		} finally {
			db.release();
			await pool.end();
		}
	});
});

test("Crane completion contracts reject oversized or malformed response bytes", () => {
	for (const result of [{ status: 999, bodyBase64: "", contentType: "" }, { status: 200, bodyBase64: "not base64", contentType: "" }, { status: 200, bodyBase64: Buffer.alloc(65537).toString("base64"), contentType: "" }, { networkError: "arbitrary private diagnostic" }]) {
		assert.equal(craneCompletion.safeParse({ leaseToken: "a".repeat(64), result }).success, false);
	}
});

test("the notification hub wakes listeners by key and wakes all of them again after its connection is lost", async () => {
	await withFixtures(async (f) => {
		const pool = database(f.databaseUrl);
		try {
			const calls = { a: 0, b: 0 };

			const waitFor = async (predicate: () => boolean, label: string) => {
				const deadline = Date.now() + 10000;
				while (!predicate()) {
					if (Date.now() > deadline) throw Error("Timed out waiting for " + label + ": " + JSON.stringify(calls));
					await new Promise((resolve) => setTimeout(resolve, 25));
				}
			};

			const stopA = await subscribe(pool, "payloadbay_crane", "key-a", () => calls.a++);
			const stopB = await subscribe(pool, "payloadbay_crane", "key-b", () => calls.b++);
			await pool.query("SELECT pg_notify('payloadbay_crane','key-a')");
			await waitFor(() => calls.a === 1, "the keyed notification");
			assert.equal(calls.b, 0);

			// Drop the shared LISTEN connection: after reconnecting the hub calls every listener once, so nothing sent meanwhile is lost.
			const errors: unknown[] = [];
			const originalError = console.error;
			console.error = (...args: unknown[]) => void errors.push(args);
			try {
				await pool.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE 'LISTEN payloadbay_crane%'");
				await waitFor(() => calls.a === 2 && calls.b === 1, "the wake-up after reconnecting");
			} finally {
				console.error = originalError;
			}

			assert.ok(errors.length >= 1);
			await pool.query("SELECT pg_notify('payloadbay_crane','key-b')");
			await waitFor(() => calls.b === 2, "a notification on the new connection");
			stopA();
			stopB();
			await pool.query("SELECT pg_notify('payloadbay_crane','key-a')");
			await new Promise((resolve) => setTimeout(resolve, 200));
			assert.equal(calls.a, 2);
		} finally {
			await pool.end();
		}
	});
});
