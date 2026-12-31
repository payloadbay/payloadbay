import type { Pool, PoolClient } from "pg";
import { planEditions, type PlanId } from "../../../contracts/src/plans.ts";
import { editionNames, includesEdition, licenseInput, lowerEdition, roleEdition, type Edition, type LicenseState } from "../../../contracts/src/editions.ts";
import { AppError } from "../../../contracts/src/errors.ts";
import { permissionAppliesAt, type Permission } from "../../../contracts/src/permissions.ts";
import { rolePermissions, type Actor, type ScopeRef } from "../authorization.ts";
import { transaction } from "../db.ts";
import { requirePermission, scopeAncestry } from "../membership.ts";
import { developmentPublicKey } from "./development-licenses.ts";
import { readLicenseKey } from "./license-key.ts";

/** Public halves of the keys that sign licenses. Keep old ones, or licenses signed with them stop working. */
export const licensePublicKeys: readonly string[] = ["MCowBQYDK2VwAyEAq9UaP0pVgB6X3GqJVr/PenKVNQ7JGkCA4kqFhKM5wPE="];

function acceptedPublicKeys() {
	return process.env.PAYLOADBAY_DEVELOPMENT_LICENSES === "true" ? [...licensePublicKeys, developmentPublicKey] : licensePublicKeys;
}

function describeLicense(key: string | null | undefined): LicenseState {
	const license = key ? readLicenseKey(key, acceptedPublicKeys()) : null;
	if (!license) return { edition: "free", license: null };
	const expired = Date.parse(license.expiresAt) <= Date.now();

	return { edition: expired ? "free" : license.edition, license: { ...license, expired } };
}

/** Verified on every read, so an edited database row or an expired license never counts. */
export async function currentLicense(db: Pool | PoolClient): Promise<LicenseState> {
	return describeLicense((await db.query("SELECT license_key FROM payloadbay.installation WHERE singleton")).rows[0]?.license_key);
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

export async function requireEdition(db: Pool | PoolClient, needed: Edition, feature: string, scope: ScopeRef) {
	if (needed === "free") return;
	const organization = scope.type === "instance" ? undefined : (await scopeAncestry(db, scope)).find((parent) => parent.type === "organization");
	const { edition, plan } = organization ? (await organizationEditions(db, [organization.id]))(organization.id) : { edition: (await currentLicense(db)).edition, plan: null };
	if (includesEdition(edition, needed)) return;

	throw new AppError("edition_required", 403, plan ? `${feature} needs the ${editionNames[needed]} plan` : `${feature} needs a ${editionNames[needed]} license`, { edition: needed });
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

	return transaction(pool, async (db) => {
		await requirePermission(db, actor, { type: "instance", id: installationId }, "ownership.transfer");
		const state = describeLicense(parsed.data.key);
		if (!state.license) throw new AppError("invalid_license", 400, "This license key is not valid. Check that you copied all of it");
		if (state.license.expired) throw new AppError("license_expired", 400, "This license has expired");
		await db.query("UPDATE payloadbay.installation SET license_key=$2 WHERE id=$1", [installationId, parsed.data.key]);
		await recordLicenseChange(db, actor, installationId, "license.activated", state.license);

		return state;
	});
}

export async function removeLicense(pool: Pool, actor: Actor, installationId: string) {
	return transaction(pool, async (db) => {
		await requirePermission(db, actor, { type: "instance", id: installationId }, "ownership.transfer");
		const { license } = await currentLicense(db);
		await db.query("UPDATE payloadbay.installation SET license_key=NULL WHERE id=$1", [installationId]);
		await recordLicenseChange(db, actor, installationId, "license.removed", license);

		return describeLicense(null);
	});
}

async function recordLicenseChange(db: PoolClient, actor: Actor, installationId: string, operation: string, license: LicenseState["license"]) {
	await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,redacted_diff) VALUES($1,'instance',$2,$3,$4)", [actor.userId, installationId, operation, JSON.stringify(license ? { edition: license.edition, holder: license.holder, expiresAt: license.expiresAt } : {})]);
}
