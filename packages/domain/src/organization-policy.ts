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

/** Bought events that are left. They have no month and never run out on their own. */
export async function extraEventsLeft(db: Pool | PoolClient, organizationId: string) {
	return Number((await db.query("SELECT COALESCE(sum(events-used),0)::text AS n FROM payloadbay.organization_event_pack WHERE organization_id=$1", [organizationId])).rows[0].n);
}

/** What an organization on a plan can use besides events. Far above normal use; it keeps one organization from filling or blocking a shared instance. */
const sharedLimits = { bytesPerEvent: 65536, targets: 200, replaysPerHour: 10000 };

export async function assertTargetCapacity(db: PoolClient, projectId: string) {
	const organizationId = (await db.query("SELECT w.organization_id FROM payloadbay.project p JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE p.id=$1", [projectId])).rows[0].organization_id as string;
	if (!(await resolveOrganizationPolicy(db, organizationId)).plan) return;
	await db.query("SELECT id FROM payloadbay.organization WHERE id=$1 FOR UPDATE", [organizationId]);
	const count = (await db.query("SELECT count(*)::int AS n FROM payloadbay.target t JOIN payloadbay.target_group g ON g.id=t.group_id JOIN payloadbay.project p ON p.id=g.project_id JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE w.organization_id=$1", [organizationId])).rows[0].n;
	if (count >= sharedLimits.targets) throw new AppError("organization_limit_reached", 409, "Target limit reached for this organization");
}

/** Replays do not count as events, but each one is delivery work, so an organization on a plan has an hourly limit. */
export async function assertReplayCapacity(db: PoolClient, projectId: string) {
	const organizationId = (await db.query("SELECT w.organization_id FROM payloadbay.project p JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE p.id=$1", [projectId])).rows[0].organization_id as string;
	if (!(await resolveOrganizationPolicy(db, organizationId)).plan) return;
	const used = (await db.query("SELECT COALESCE(sum(quantity),0)::int AS n FROM payloadbay.usage_hour WHERE organization_id=$1 AND metric='execution.replayed' AND window_start>=date_trunc('hour',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'", [organizationId])).rows[0].n;
	if (used >= sharedLimits.replaysPerHour) throw new AppError("replay_limit", 429, "This organization replayed a lot of events. Try again in an hour");
}

/** Bytes stored per organization. Measuring reads all of its events, so it happens in the background and new events are counted on in between. */
const storedBytes = new Map<string, { bytes: number; until: number; measuring: boolean }>();

export async function measureStorage(db: Pool, organizationId: string) {
	const known = storedBytes.get(organizationId);
	if (known && (known.measuring || known.until > Date.now())) return;
	storedBytes.delete(organizationId);
	storedBytes.set(organizationId, { bytes: known?.bytes ?? 0, until: 0, measuring: true });
	if (storedBytes.size > 1000) storedBytes.delete(storedBytes.keys().next().value!);
	try {
		const row = (await db.query("SELECT COALESCE(sum(octet_length(e.original_body)::bigint+octet_length(e.accepted_body)),0)::text AS bytes FROM payloadbay.event e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id JOIN payloadbay.project p ON p.id=ep.project_id JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE w.organization_id=$1", [organizationId])).rows[0];
		storedBytes.set(organizationId, { bytes: Number(row.bytes), until: Date.now() + 5 * 60000, measuring: false });
	} catch {
		// The last known size stays in use; the next event tries again.
		storedBytes.set(organizationId, { bytes: known?.bytes ?? 0, until: 0, measuring: false });
	}
}

function storageUsedUp(organizationId: string, monthlyEvents: number, incoming: number) {
	const stored = storedBytes.get(organizationId);
	if (!stored) return false;
	if (stored.bytes + incoming > monthlyEvents * sharedLimits.bytesPerEvent) return true;
	stored.bytes += incoming;

	return false;
}

export type AdmissionRefusal = "organization_admission_limit" | "organization_plan_limit" | "organization_storage_limit";

/**
 * Whether the organization already used up its events, read without a lock. It only saves running a script for an event
 * that would be refused; `admissionRefusal` decides.
 */
export async function admissionUsedUp(db: Pool, organizationId: string): Promise<AdmissionRefusal | null> {
	const monthlyEvents = (await resolveOrganizationPolicy(db, organizationId)).plan?.monthlyEvents ?? null;
	if (monthlyEvents === null) return null;
	void measureStorage(db, organizationId);
	const { from, to } = planMonth(new Date());
	const used = (await db.query("SELECT quantity::text FROM payloadbay.admission_window_counter WHERE organization_id=$1 AND window_start=$2 AND window_end=$3", [organizationId, from, to])).rows[0]?.quantity ?? "0";

	return BigInt(used) >= BigInt(monthlyEvents) && (await extraEventsLeft(db, organizationId)) <= 0 ? "organization_plan_limit" : null;
}

/**
 * Null when one more event fits, otherwise the limit that is used up. A configured window never resets implicitly; the
 * events of a plan start again with every UTC calendar month. Once those are used up, null takes one bought event, so
 * the caller has to accept the event or roll back.
 */
export async function admissionRefusal(db: PoolClient, organizationId: string, incomingBytes = 0): Promise<AdmissionRefusal | null> {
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

	if (monthlyEvents !== null) {
		const extra = (await admittedInWindow(db, organizationId, planMonth(now))) >= BigInt(monthlyEvents);
		if (extra && (await extraEventsLeft(db, organizationId)) <= 0) return "organization_plan_limit";
		if (storageUsedUp(organizationId, monthlyEvents, incomingBytes)) return "organization_storage_limit";
		if (extra) await db.query("UPDATE payloadbay.organization_event_pack SET used=used+1 WHERE checkout_id=(SELECT checkout_id FROM payloadbay.organization_event_pack WHERE organization_id=$1 AND used<events ORDER BY paid_at,checkout_id LIMIT 1)", [organizationId]);
	}

	return null;
}

/** Customer-visible operational policy; commercial writes remain instance-operator only. */
export async function readOrganizationPolicy(db: Pool, actor: Actor, organizationId: string) {
	await requirePermission(db, actor, { type: "organization", id: organizationId }, "metadata.read");

	return resolveOrganizationPolicy(db, organizationId);
}
