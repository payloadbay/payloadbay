import { test } from "node:test";
import assert from "node:assert/strict";
import { listAudit } from "../../packages/domain/src/audit.ts";
import { rolePermissions, type ScopeRef } from "../../packages/domain/src/authorization.ts";
import { developmentLicenses } from "../../packages/domain/src/ee/development-licenses.ts";
import { checkLicense, currentLicense, removeLicense, saveLicense } from "../../packages/domain/src/ee/licensing.ts";
import { setGrant } from "../../packages/domain/src/membership.ts";
import { saveOrganizationSecurity } from "../../packages/domain/src/organization-security.ts";
import { startLicenseProducer } from "../../apps/worker/src/licenses.ts";
import { authFixture, identity } from "../helpers/auth-fixtures.ts";
import { seedScope } from "../helpers/domain-fixtures.ts";
import { fakeCreem } from "../helpers/fake-creem.ts";

type Creem = Parameters<Parameters<typeof fakeCreem>[0]>[0];

type Fixture = Parameters<Parameters<typeof authFixture>[0]>[0];

const owner = { userId: "fixture-owner" };
const registered = "prod_5EdIam2o03bm364dXvz93f";
const business = "prod_1HfmbhS2TRcj4tAftRRzqN";
const key = "AAAAA-BBBBB-CCCCC-DDDDD-11111";

/** An instance without a license next to a stand-in for the license service. */
async function online(
	run: (
		f: Fixture & {
			creem: Creem;
			scope: Awaited<ReturnType<typeof seedScope>>;
			save: (key: string) => ReturnType<typeof saveLicense>;
			age: (days: number) => Promise<unknown>;
		},
	) => Promise<void>,
) {
	await fakeCreem(async (creem) => {
		process.env.PAYLOADBAY_LICENSE_API_URL = creem.billing.apiUrl;
		try {
			await authFixture(async (f) => {
				await identity(f.db, "fixture-owner");
				await identity(f.db, "member");
				const scope = await seedScope(f.db);
				await f.db.query("UPDATE payloadbay.installation SET bootstrap_state='complete',license_key=NULL");
				await f.db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,'member')", [scope.installation]);
				for (const [type, id] of [
					["instance", scope.installation],
					["organization", scope.organization],
				])
					await f.db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES('fixture-owner',$1,$2,'owner',$3)", [type, id, rolePermissions.owner]);
				await run({
					...f,
					creem,
					scope,
					save: (value) => saveLicense(f.pool, owner, scope.installation, { key: value }),
					age: (days) => f.db.query("UPDATE payloadbay.installation SET license_activation=jsonb_set(license_activation,'{checkedAt}',to_jsonb($1::text))", [new Date(Date.now() - days * 86_400_000).toISOString()]),
				});
			});
		} finally {
			delete process.env.PAYLOADBAY_LICENSE_API_URL;
		}
	});
}

const used = (creem: Creem, value = key) => creem.licenses.get(value)!.instances.filter((item) => item.status === "active").length;

test("OL01 an online key works at once, uses one installation however often it is entered, and removing it frees that one", async () => {
	await online(async ({ pool, db, creem, scope, save }) => {
		creem.addLicense(key, business);
		const saved = await save(` ${key.toLowerCase()}\n`);
		assert.equal(saved.edition, "business");
		assert.equal(saved.license?.online?.ended, false);
		assert.equal(saved.license?.expiresAt, null);
		await save(key);
		assert.equal(used(creem), 1);
		assert.equal((await currentLicense(pool)).edition, "business");

		// Another license takes its place and gives the installation back.
		const other = "AAAAA-BBBBB-CCCCC-DDDDD-22222";
		creem.addLicense(other, registered);
		assert.equal((await save(other)).edition, "registered");
		assert.deepEqual([used(creem), used(creem, other)], [0, 1]);
		await save(developmentLicenses.enterprise);
		assert.equal(used(creem, other), 0);
		assert.equal((await currentLicense(pool)).edition, "enterprise");

		await save(key);
		assert.equal(used(creem), 1);
		assert.deepEqual(await removeLicense(pool, owner, scope.installation), { edition: "free", license: null });
		assert.equal(used(creem), 0);
		assert.ok(!JSON.stringify((await db.query("SELECT redacted_diff FROM payloadbay.audit")).rows).includes(key));
	});
});

test("OL02 a key that can't be used says why and leaves the working license alone", async () => {
	await online(async ({ pool, creem, scope, save }) => {
		creem.addLicense(key, business);
		await save(key);
		const other = "AAAAA-BBBBB-CCCCC-DDDDD-33333";
		await assert.rejects(save(other), { code: "invalid_license" });
		// A license of something else sold in the same shop.
		creem.addLicense(other, "prod_other");
		await assert.rejects(save(other), { code: "invalid_license" });
		assert.equal(used(creem, other), 0);
		creem.addLicense(other, business, { limit: 0 });
		await assert.rejects(save(other), { code: "license_in_use" });
		creem.addLicense(other, business, { status: "disabled" });
		await assert.rejects(save(other), { code: "license_expired" });
		creem.addLicense(other, business);
		await assert.rejects(saveLicense(pool, { userId: "member" }, scope.installation, { key: other }), { code: "forbidden" });
		assert.equal(used(creem, other), 0);
		creem.down(true);
		await assert.rejects(save(other), { code: "license_unavailable", status: 503 });
		assert.equal((await currentLicense(pool)).edition, "business");
	});
});

test("OL03 the license is checked every hour, keeps working for 14 days without an answer and stops once it ended", async () => {
	await online(async ({ pool, creem, save, age }) => {
		creem.addLicense(key, business);
		await checkLicense(pool);
		await save(key);

		const checks = () => creem.calls.filter((call) => call.path.endsWith("/validate")).length;

		await checkLicense(pool);
		assert.equal(checks(), 0);
		await age(2);
		await checkLicense(pool);
		await checkLicense(pool);
		assert.equal(checks(), 1);

		creem.down(true);
		await age(13);
		await checkLicense(pool);
		assert.equal((await currentLicense(pool)).edition, "business");
		await age(15);
		await checkLicense(pool);
		const late = await currentLicense(pool);
		assert.deepEqual([late.edition, late.license?.expired, late.license?.online?.ended], ["free", true, false]);

		// Reachable again: the license is back without entering it.
		creem.down(false);
		await checkLicense(pool);
		assert.equal((await currentLicense(pool)).edition, "business");

		// An answer that doesn't know the key is no proof that it ended.
		const [license] = creem.licenses.values();
		creem.licenses.clear();
		await age(2);
		await checkLicense(pool);
		assert.equal((await currentLicense(pool)).edition, "business");

		creem.licenses.set(key, license);
		license.instances[0].status = "deactivated";
		await checkLicense(pool);
		const ended = await currentLicense(pool);
		assert.deepEqual([ended.edition, ended.license?.edition, ended.license?.online?.ended], ["free", "business", true]);
		// Paid again: entering the key brings it back.
		assert.equal((await save(key)).edition, "business");
	});
});

test("OL04 a registration shows a week of the audit log and allows the passkey requirement, but no other roles", async () => {
	await online(async ({ pool, db, creem, scope, save }) => {
		creem.addLicense(key, registered);
		await save(key);
		const instance: ScopeRef = { type: "instance", id: scope.installation };
		await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,redacted_diff,created_at) VALUES('fixture-owner','instance',$1,'fixture.old','{}',now()-interval '8 days'),('fixture-owner','instance',$1,'fixture.recent','{}',now()-interval '6 days')", [scope.installation]);

		const operations = async () => {
			const log = await listAudit(pool, owner, instance, { limit: 50, facets: "true" });

			return [log.items.map((item) => item.operation).filter((operation) => operation.startsWith("fixture.")), log.facets!.operations.filter((operation) => operation.startsWith("fixture."))];
		};

		assert.deepEqual(await operations(), [["fixture.recent"], ["fixture.recent"]]);
		await db.query("INSERT INTO auth.passkey(id,\"userId\",name,\"publicKey\",\"credentialID\",counter,\"deviceType\",\"backedUp\") VALUES('p1','fixture-owner','Key','public','credential',0,'singleDevice',false)");
		await saveOrganizationSecurity(pool, owner, scope.organization, { version: 0, requirePasskey: true });
		await assert.rejects(
			setGrant(pool, owner, {
				scope: { type: "project", id: scope.project },
				userId: "member",
				role: "viewer",
				permissions: [...rolePermissions.viewer],
				expectedVersion: null,
			}),
			{ code: "edition_required" },
		);

		await save(developmentLicenses.business);
		assert.deepEqual(await operations(), [
			["fixture.recent", "fixture.old"],
			["fixture.old", "fixture.recent"],
		]);
	});
});

test("OL05 the worker notices that a license ended, also after a failed round", async (context) => {
	await online(async ({ pool, creem, save, age }) => {
		const license = creem.addLicense(key, business);
		await save(key);
		const reported = context.mock.method(console, "error", () => undefined);
		await age(2);
		await pool.query("ALTER TABLE payloadbay.installation RENAME TO installation_away");
		const producer = startLicenseProducer(pool, 20);
		try {
			await new Promise((resolve) => setTimeout(resolve, 100));
			await pool.query("ALTER TABLE payloadbay.installation_away RENAME TO installation");
			license.status = "disabled";
			for (let attempt = 0; attempt < 100 && (await currentLicense(pool)).edition !== "free"; attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
		} finally {
			await producer.stop();
		}

		assert.equal((await currentLicense(pool)).license?.online?.ended, true);
		assert.ok(reported.mock.calls.every((call) => call.arguments[0] === "The license could not be checked") && reported.mock.callCount() > 0);
		// A locked key can't be entered again.
		await assert.rejects(save(key), { code: "license_expired" });
	});
});
