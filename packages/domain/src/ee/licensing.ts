import type { Pool, PoolClient } from "pg";
import { planEditions, type PlanId } from "../../../contracts/src/plans.ts";
import { includesEdition, licenseInput, lowerEdition, neededEdition, roleEdition, type Edition, type LicenseState } from "../../../contracts/src/editions.ts";
import { AppError } from "../../../contracts/src/errors.ts";
import { permissionAppliesAt, type Permission } from "../../../contracts/src/permissions.ts";
import { rolePermissions, type Actor, type ScopeRef } from "../authorization.ts";
import { transaction } from "../db.ts";
import { requirePermission, scopeAncestry } from "../membership.ts";
import { developmentPublicKey } from "./development-licenses.ts";
import { readLicenseKey } from "./license-key.ts";
import { activateOnline, checkOnline, deactivateOnline, invalidKey, isOnlineKey, worksUntil, type LicenseActivation } from "./online-license.ts";

/** Public halves of the keys that sign licenses. Keep old ones, or licenses signed with them stop working. */
export const licensePublicKeys: readonly string[] = ["MCowBQYDK2VwAyEAq9UaP0pVgB6X3GqJVr/PenKVNQ7JGkCA4kqFhKM5wPE="];

function acceptedPublicKeys() {
	return process.env.PAYLOADBAY_DEVELOPMENT_LICENSES === "true" ? [...licensePublicKeys, developmentPublicKey] : licensePublicKeys;
}

type StoredLicense = { key: string | null; activation: LicenseActivation | null };

async function storedLicense(db: Pool | PoolClient): Promise<StoredLicense> {
	return (await db.query("SELECT license_key AS key,license_activation AS activation FROM payloadbay.installation WHERE singleton")).rows[0] ?? { key: null, activation: null };
}

function describeLicense({ key, activation }: StoredLicense): LicenseState {
	if (key && activation && isOnlineKey(key)) return describeOnline(activation);
	const license = key ? readLicenseKey(key, acceptedPublicKeys()) : null;
	if (!license) return { edition: "free", license: null };
	const expired = Date.parse(license.expiresAt) <= Date.now();

	return { edition: expired ? "free" : license.edition, license: { ...license, expired, online: null } };
}

function describeOnline(activation: LicenseActivation): LicenseState {
	const { edition, checkedAt, ended } = activation;
	const until = worksUntil(activation);
	const expired = ended || Date.parse(until) <= Date.now();

	return {
		edition: expired ? "free" : edition,
		license: {
			edition,
			holder: null,
			expiresAt: null,
			expired,
			online: { checkedAt, worksUntil: until, ended },
		},
	};
}

/** An offline license is verified on every read, so an edited database row or an expired license never counts. */
export async function currentLicense(db: Pool | PoolClient): Promise<LicenseState> {
	return describeLicense(await storedLicense(db));
}

export type OrganizationEdition = { edition: Edition; plan: PlanId | null };

/** What each organization can use: its plan where it has one, never more than the instance is licensed for. */
export async function organizationEditions(db: Pool | PoolClient, organizationIds: readonly string[]): Promise<(organizationId: string) => OrganizationEdition> {
	const licensed = (await currentLicense(db)).edition;
	const rows = (await db.query("SELECT organization_id,plan->>'id' AS plan FROM payloadbay.organization_policy WHERE organization_id=ANY($1::uuid[]) AND plan IS NOT NULL", [organizationIds])).rows as { organization_id: string; plan: PlanId }[];
	const plans = new Map(rows.map((row) => [row.organization_id, row.plan]));

	return (organizationId) => {
		const plan = plans.get(organizationId) ?? null;

		return { edition: plan ? lowerEdition(licensed, planEditions[plan]) : licensed, plan };
	};
}

/** Returns the edition that counts at the scope, for features that differ between editions. */
export async function requireEdition(db: Pool | PoolClient, needed: Edition, feature: string, scope: ScopeRef): Promise<Edition> {
	const organization = scope.type === "instance" ? undefined : (await scopeAncestry(db, scope)).find((parent) => parent.type === "organization");
	const { edition, plan } = organization ? (await organizationEditions(db, [organization.id]))(organization.id) : { edition: (await currentLicense(db)).edition, plan: null };
	if (includesEdition(edition, needed)) return edition;

	throw new AppError("edition_required", 403, `${feature} needs ${neededEdition(needed, plan ? "plan" : "license")}`, { edition: plan && needed === "registered" ? "business" : needed });
}

/** A preset sent with other permissions than its own is a custom grant, whatever it is called. */
export async function requireGrantEdition(db: Pool | PoolClient, grant: { scope: ScopeRef; role: keyof typeof rolePermissions | "custom"; permissions: readonly Permission[] }) {
	if (grant.role === "owner") return;

	const effective = (values: readonly Permission[]) => [...new Set(values)].filter((permission) => permissionAppliesAt(permission, grant.scope.type)).sort();

	const custom = grant.role === "custom" || effective(grant.permissions).join() !== effective(rolePermissions[grant.role]).join();
	await requireEdition(db, roleEdition(custom ? "custom" : grant.role), custom ? "Giving custom permissions" : "Giving a role other than Owner", grant.scope);
}

export async function readLicense(pool: Pool, actor: Actor, installationId: string) {
	await requirePermission(pool, actor, { type: "instance", id: installationId }, "settings.manage");

	return currentLicense(pool);
}

/** Instance owners only: the license decides what everyone on the instance can use. */
export async function saveLicense(pool: Pool, actor: Actor, installationId: string, input: unknown) {
	const parsed = licenseInput.safeParse(input);
	if (!parsed.success) throw new AppError("invalid_license", 400, "Enter a license key");

	const { key } = parsed.data;
	if (isOnlineKey(key)) return saveOnline(pool, actor, installationId, key.toUpperCase());

	const { state, replaced } = await transaction(pool, async (db) => {
		await requirePermission(db, actor, { type: "instance", id: installationId }, "ownership.transfer");
		const state = describeLicense({ key, activation: null });
		if (!state.license) throw invalidKey();
		if (state.license.expired) throw new AppError("license_expired", 400, "This license has expired");

		return { state, replaced: await store(db, actor, installationId, { key, activation: null }) };
	});
	await release(replaced);

	return state;
}

/** Stores a license and returns the one it replaces. */
async function store(db: PoolClient, actor: Actor, installationId: string, next: StoredLicense) {
	await db.query("SELECT id FROM payloadbay.installation WHERE id=$1 FOR UPDATE", [installationId]);
	const replaced = await storedLicense(db);
	await db.query("UPDATE payloadbay.installation SET license_key=$2,license_activation=$3 WHERE id=$1", [installationId, next.key, next.activation && JSON.stringify(next.activation)]);
	await recordLicenseChange(db, actor, installationId, next.key ? "license.activated" : "license.removed", describeLicense(next.key ? next : replaced).license);

	return replaced;
}

/** Best effort: a slot that stays taken can still be freed at the license service. */
async function release({ key, activation }: StoredLicense) {
	if (key && activation) await deactivateOnline(key, activation.instanceId);
}

async function saveOnline(pool: Pool, actor: Actor, installationId: string, key: string) {
	await requirePermission(pool, actor, { type: "instance", id: installationId }, "ownership.transfer");
	const current = await storedLicense(pool);
	// Entering the same key again must not use up another installation.
	if (current.key === key && current.activation) {
		const checked = await checkOnline(key, current.activation);
		if (checked && !checked.ended) {
			await storeCheck(pool, current.activation, checked);

			return describeOnline(checked);
		}
	}

	const activation = await activateOnline(key, installationId);
	try {
		await release(
			await transaction(pool, async (db) => {
				await requirePermission(db, actor, { type: "instance", id: installationId }, "ownership.transfer");

				return store(db, actor, installationId, { key, activation });
			}),
		);
	} catch (error) {
		await deactivateOnline(key, activation.instanceId);
		throw error;
	}

	return describeOnline(activation);
}

/** Only if the license wasn't changed while the license service was asked. */
async function storeCheck(pool: Pool, asked: LicenseActivation, checked: LicenseActivation) {
	await pool.query("UPDATE payloadbay.installation SET license_activation=$2 WHERE singleton AND license_activation->>'instanceId'=$1", [asked.instanceId, JSON.stringify(checked)]);
}

const checkEveryMs = 3_600_000;

/** Asks every hour whether an online license is still paid for. Without a clear answer the last one counts, for up to 14 days. */
export async function checkLicense(pool: Pool) {
	const { key, activation } = await storedLicense(pool);
	if (!key || !activation || Date.parse(activation.checkedAt) > Date.now() - checkEveryMs) return;
	const checked = await checkOnline(key, activation);
	if (checked) await storeCheck(pool, activation, checked);
}

export async function removeLicense(pool: Pool, actor: Actor, installationId: string) {
	const none: StoredLicense = { key: null, activation: null };
	await release(
		await transaction(pool, async (db) => {
			await requirePermission(db, actor, { type: "instance", id: installationId }, "ownership.transfer");

			return store(db, actor, installationId, none);
		}),
	);

	return describeLicense(none);
}

async function recordLicenseChange(db: PoolClient, actor: Actor, installationId: string, operation: string, license: LicenseState["license"]) {
	await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,redacted_diff) VALUES($1,'instance',$2,$3,$4)", [actor.userId, installationId, operation, JSON.stringify(license ? { edition: license.edition, holder: license.holder, expiresAt: license.expiresAt } : {})]);
}
