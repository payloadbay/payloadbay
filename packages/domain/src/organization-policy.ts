import type { Pool, PoolClient } from "pg";
import { organizationPlan, planMonth, planPresets, type OrganizationPlan, type PlanId } from "../../contracts/src/plans.ts";
import { organizationLimits, organizationPolicyInput, type OrganizationLimits, type OrganizationPolicy } from "../../contracts/src/organization-policy.ts";
import { transaction } from "./db.ts";
import { requirePermission } from "./membership.ts";
import type { Actor } from "./authorization.ts";
import type { z } from "zod";
import { AppError } from "../../contracts/src/errors.ts";

/** Local policy is independent of payment/license services and user permission grants. */
export async function resolveOrganizationPolicy(db: Pool | PoolClient, organizationId: string): Promise<OrganizationPolicy> {
	const row = (await db.query("SELECT o.id,i.deployment_mode,p.version,p.limits,p.processing_concurrency,p.plan FROM payloadbay.organization o JOIN payloadbay.installation i ON i.id=o.installation_id LEFT JOIN payloadbay.organization_policy p ON p.organization_id=o.id WHERE o.id=$1", [organizationId])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Organization unavailable");
	if (!row.version && row.deployment_mode === "hosted") throw new AppError("organization_policy_required", 503, "An operator must configure this organization's policy");
	const parsed = organizationLimits.safeParse(row.version ? row.limits : { workspaces: null, projects: null, admission: null });
	const plan = organizationPlan.nullable().safeParse(row.plan ?? null);
	if (!parsed.success || !plan.success || !["self_hosted", "hosted"].includes(row.deployment_mode)) throw new AppError("organization_policy_invalid", 503, "Organization policy requires operator attention");

	return {
		organizationId,
		deploymentMode: row.deployment_mode,
		version: row.version ?? 0,
		limits: parsed.data,
		processingConcurrency: row.processing_concurrency ?? 4,
		plan: plan.data,
	};
}

export async function setOrganizationPolicy(pool: Pool, actor: Actor, input: z.infer<typeof organizationPolicyInput>) {
	const parsed = organizationPolicyInput.safeParse(input);
	if (!parsed.success) throw new AppError("invalid_policy", 400, "Check organization policy values");
	const value = parsed.data;

	return transaction(pool, async (db) => {
		const organization = (await db.query("SELECT installation_id FROM payloadbay.organization WHERE id=$1 FOR UPDATE", [value.organizationId])).rows[0];
		if (!organization) throw new AppError("not_found", 404, "Organization unavailable");
		await requirePermission(db, actor, { type: "instance", id: organization.installation_id }, "settings.manage");
		const prior = (await db.query("SELECT version,plan FROM payloadbay.organization_policy WHERE organization_id=$1", [value.organizationId])).rows[0];
		if ((prior?.version ?? 0) !== value.expectedVersion) throw new AppError("version_conflict", 409, "Policy changed; reload before saving");
		if (value.limits.admission) await ensureAdmissionWindow(db, value.organizationId, value.limits.admission);

		return writePolicy(db, value.organizationId, {
			version: value.expectedVersion + 1,
			limits: value.limits,
			processingConcurrency: value.processingConcurrency,
			plan: value.plan === undefined ? (prior?.plan ?? null) : value.plan,
			updatedBy: actor.userId,
		});
	});
}

/** The caller holds the organization's row lock and has checked the version. */
async function writePolicy(
	db: PoolClient,
	organizationId: string,
	value: {
		version: number;
		limits: OrganizationLimits;
		processingConcurrency: number;
		plan: OrganizationPlan | null;
		updatedBy: string;
	},
) {
	await db.query("INSERT INTO payloadbay.organization_policy(organization_id,version,limits,processing_concurrency,updated_by,plan) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(organization_id) DO UPDATE SET version=EXCLUDED.version,limits=EXCLUDED.limits,processing_concurrency=EXCLUDED.processing_concurrency,updated_by=EXCLUDED.updated_by,plan=EXCLUDED.plan,updated_at=clock_timestamp()", [
		organizationId,
		value.version,
		JSON.stringify(value.limits),
		value.processingConcurrency,
		value.updatedBy,
		value.plan ? JSON.stringify(value.plan) : null,
	]);
	const policy = await resolveOrganizationPolicy(db, organizationId);
	await db.query("INSERT INTO payloadbay.organization_policy_revision(organization_id,version,snapshot,created_by) VALUES($1,$2,$3,$4)", [organizationId, value.version, JSON.stringify(policy), value.updatedBy]);
	await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'organization',$2::uuid,'organization.policy.updated',($2::uuid)::text,$3)", [value.updatedBy, organizationId, JSON.stringify({ version: value.version, plan: value.plan?.id ?? null })]);

	return policy;
}

/**
 * Gives an organization the preset of a plan and leaves its other limits alone. The same plan keeps its stored numbers,
 * and an Enterprise contract is never replaced by what was or wasn't paid online.
 */
export async function assignPlan(db: PoolClient, organizationId: string, plan: PlanId) {
	await db.query("SELECT id FROM payloadbay.organization WHERE id=$1 FOR UPDATE", [organizationId]);
	const prior = (await db.query("SELECT version,limits,processing_concurrency,plan FROM payloadbay.organization_policy WHERE organization_id=$1", [organizationId])).rows[0];
	if (prior?.plan?.id === plan || prior?.plan?.id === "enterprise") return;
	await writePolicy(db, organizationId, {
		version: (prior?.version ?? 0) + 1,
		limits: prior?.limits ?? { workspaces: null, projects: null, admission: null },
		processingConcurrency: prior?.processing_concurrency ?? 4,
		plan: planPresets[plan],
		updatedBy: "system:billing",
	});
}

/** Resource counts and the ensuing insert share the organization's transaction lock. */
export async function assertResourceCapacity(db: PoolClient, organizationId: string, resource: "workspace" | "project") {
	await db.query("SELECT id FROM payloadbay.organization WHERE id=$1 FOR UPDATE", [organizationId]);
	const policy = await resolveOrganizationPolicy(db, organizationId);
	const limit = resource === "workspace" ? policy.limits.workspaces : policy.limits.projects;
	if (limit === null) return;
	const query = resource === "workspace" ? "SELECT count(*)::int AS n FROM payloadbay.workspace WHERE organization_id=$1 AND archived_at IS NULL" : "SELECT count(*)::int AS n FROM payloadbay.project p JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE w.organization_id=$1 AND w.archived_at IS NULL AND p.archived_at IS NULL";
	const count = (await db.query(query, [organizationId])).rows[0].n;
	if (count >= limit) throw new AppError("organization_limit_reached", 409, `${resource === "workspace" ? "Workspace" : "Project"} limit reached for this organization`);
}

async function ensureAdmissionWindow(db: PoolClient, organizationId: string, window: { from: string; to: string }) {
	await db.query(
		`INSERT INTO payloadbay.admission_window_counter(organization_id,window_start,window_end,quantity)
 SELECT $1::uuid,$2::timestamptz,$3::timestamptz,COALESCE(sum(quantity),0)
 FROM payloadbay.usage_fact WHERE organization_id=$1 AND metric='ingress.accepted' AND occurred_at>=$2 AND occurred_at<$3
 ON CONFLICT(organization_id,window_start,window_end) DO NOTHING`,
		[organizationId, window.from, window.to],
	);
}

/** Adding up the facts is only needed for the first request of a window; after that the counter is kept with every fact. */
async function admittedInWindow(db: PoolClient, organizationId: string, window: { from: string; to: string }) {
	const read = async () => (await db.query("SELECT quantity::text FROM payloadbay.admission_window_counter WHERE organization_id=$1 AND window_start=$2 AND window_end=$3", [organizationId, window.from, window.to])).rows[0]?.quantity as string | undefined;

	const known = await read();
	if (known !== undefined) return BigInt(known);
	await ensureAdmissionWindow(db, organizationId, window);

	return BigInt((await read())!);
}

export type AdmissionRefusal = "organization_admission_limit" | "organization_plan_limit";

/**
 * Null when one more event fits, otherwise the limit that is used up. A configured window never resets implicitly; the
 * events of a plan start again with every UTC calendar month.
 */
export async function admissionRefusal(db: PoolClient, organizationId: string): Promise<AdmissionRefusal | null> {
	await db.query("SELECT id FROM payloadbay.organization WHERE id=$1 FOR UPDATE", [organizationId]);
	const policy = await resolveOrganizationPolicy(db, organizationId);
	const window = policy.limits.admission;
	const monthlyEvents = policy.plan?.monthlyEvents ?? null;
	if (!window && monthlyEvents === null) return null;
	const now = (await db.query("SELECT clock_timestamp() AS now")).rows[0].now as Date;
	if (window) {
		if (now.getTime() < Date.parse(window.from) || now.getTime() >= Date.parse(window.to)) return "organization_admission_limit";
		if ((await admittedInWindow(db, organizationId, window)) >= BigInt(window.limit)) return "organization_admission_limit";
	}

	if (monthlyEvents !== null && (await admittedInWindow(db, organizationId, planMonth(now))) >= BigInt(monthlyEvents)) return "organization_plan_limit";

	return null;
}

/** Customer-visible operational policy; commercial writes remain instance-operator only. */
export async function readOrganizationPolicy(db: Pool, actor: Actor, organizationId: string) {
	await requirePermission(db, actor, { type: "organization", id: organizationId }, "metadata.read");

	return resolveOrganizationPolicy(db, organizationId);
}
