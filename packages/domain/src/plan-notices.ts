import type { Pool } from "pg";
import { planMonth, planWarningPercent } from "../../contracts/src/plans.ts";
import { transaction } from "./db.ts";
import { extraEventTerms } from "./extra-events.ts";
import { snapshotNotificationChannel } from "./email-settings.ts";
import { reconcileCondition } from "./notifications.ts";
import { encryptPrivate } from "./private-crypto.ts";

export const planUsageKind = "organization.plan-usage";

const conditionKey = "plan-usage";

type Usage = {
	id: string;
	name: string;
	limit: string | null;
	used: string;
	revision: string | null;
};

/** What the organization is told. With `extra`, events beyond the plan are paid for, up to its own limit if it set one. */
function planUsageNotice(used: bigint, limit: bigint, resets: string, extra: { limit: bigint | null } | null) {
	const number = (value: bigint) => value.toLocaleString("en-US");

	if (used * 100n < limit * BigInt(planWarningPercent)) return null;
	if (used < limit)
		return {
			level: String(planWarningPercent),
			subject: `${planWarningPercent}% of the monthly events used`,
			severity: "warning" as const,
			message: `More than ${planWarningPercent}% of the ${number(limit)} events of this month are used. ${extra && extra.limit !== 0n ? `When they run out, new requests are still accepted and each extra event is charged, until the month starts again on ${resets} (UTC).` : `When they run out, new requests are rejected until ${resets} (UTC) or until the plan changes.`}`,
		};
	if (extra && (extra.limit === null || used < limit + extra.limit))
		return {
			level: "100",
			subject: "Included events used up",
			severity: "warning" as const,
			message: `All ${number(limit)} events your plan includes this month are used. New requests are still accepted, and each extra event is charged until the month starts again on ${resets} (UTC). You can set a limit under Plan and billing.`,
		};
	const all = extra?.limit ? `All ${number(limit)} events of this month and the ${number(extra.limit)} extra events you allowed are used.` : `All ${number(limit)} events of this month are used.`;

	return {
		level: "100",
		subject: "Monthly events used up",
		severity: "critical" as const,
		message: `${all} New requests are rejected with status 429 until ${resets} (UTC)${extra ? ", until you raise the limit for extra events" : ""} or until the plan changes. Events already accepted are still delivered.`,
	};
}

/**
 * Warns an organization once at 80 % and once at 100 % of its monthly events, and takes the notice back when a new
 * month starts or the plan changes. Returns the notices that are active now, so their mails can be queued.
 */
export async function reconcilePlanUsage(pool: Pool): Promise<string[]> {
	const now = (await pool.query("SELECT clock_timestamp() AS now")).rows[0].now as Date;
	const month = planMonth(now);
	const rows = (
		await pool.query<Usage>(
			`SELECT * FROM (
 SELECT o.id,o.name,CASE WHEN jsonb_typeof(p.plan->'monthlyEvents')='number' THEN (p.plan->>'monthlyEvents')::bigint END AS limit,COALESCE(c.quantity,0) AS used,n.revision
 FROM payloadbay.organization o
 LEFT JOIN payloadbay.organization_policy p ON p.organization_id=o.id
 LEFT JOIN payloadbay.admission_window_counter c ON c.organization_id=o.id AND c.window_start=$1 AND c.window_end=$2
 LEFT JOIN payloadbay.notification_incident n ON n.condition_key='organization:'||o.id||':'||$3 AND n.status='active'
 WHERE o.archived_at IS NULL) usage
 WHERE usage.revision IS NOT NULL OR usage.used*100>=usage.limit*$4`,
			[month.from, month.to, conditionKey, planWarningPercent],
		)
	).rows;
	const active: string[] = [];
	for (const row of rows) {
		const limit = row.limit === null ? null : BigInt(row.limit);
		const extra = await extraEventTerms(pool, row.id);
		const resets = new Date(month.to).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
		const notice = limit === null ? null : planUsageNotice(BigInt(row.used), limit, resets, extra);
		const incident = await reconcileCondition(pool, {
			key: conditionKey,
			revision: `${month.from.slice(0, 7)}:${notice ? notice.level + (extra ? ":" + notice.severity : "") : null}`,
			kind: planUsageKind,
			scope: { type: "organization", id: row.id },
			subject: notice?.subject ?? "",
			severity: notice?.severity ?? "warning",
			active: notice !== null,
			data: notice ? { limit: String(limit), resetsAt: month.to, message: notice.message } : {},
		});
		if (incident) active.push(incident.id);
	}

	return active;
}

/** One mail to every owner of the organization per notice; the dispatch row keeps a repeated tick from sending it again. */
export async function queuePlanUsageMails(pool: Pool, incidentId: string, encryptionKey: string, publicUrl?: string): Promise<number> {
	return transaction(pool, async (db) => {
		const incident = (await db.query("SELECT id,generation,scope_id FROM payloadbay.notification_incident WHERE id=$1 AND status='active' AND kind=$2 FOR UPDATE", [incidentId, planUsageKind])).rows[0];
		if (!incident) return 0;
		const owners = (
			await db.query<{ user_id: string }>(
				`SELECT DISTINCT g.user_id FROM payloadbay.grant_record g JOIN auth."user" u ON u.id=g.user_id AND u."emailVerified" AND u.banned IS NOT TRUE
 WHERE g.scope_type='organization' AND g.scope_id=$1 AND g.role_preset='owner'
 AND NOT EXISTS(SELECT 1 FROM payloadbay.notification_dispatch d WHERE d.incident_id=$2 AND d.generation=$3 AND d.user_id=g.user_id AND d.channel='smtp') ORDER BY g.user_id LIMIT 100`,
				[incident.scope_id, incident.id, incident.generation],
			)
		).rows;
		for (const owner of owners) {
			const payload = {
				incidentId: incident.id,
				incidentGeneration: incident.generation,
				userId: owner.user_id,
				channelSnapshot: await snapshotNotificationChannel(db, "smtp", publicUrl),
			};
			const job = (await db.query("INSERT INTO payloadbay.platform_job(kind,encrypted_payload,job_key) VALUES('notification_mail',$1,$2) RETURNING id,generation", [encryptPrivate(payload, encryptionKey), `notification:${incident.id}:${incident.generation}:${owner.user_id}:smtp`])).rows[0];
			await db.query("INSERT INTO payloadbay.notification_dispatch(incident_id,generation,user_id,channel,platform_job_id) VALUES($1,$2,$3,'smtp',$4)", [incident.id, incident.generation, owner.user_id, job.id]);
			await db.query("SELECT payloadbay.enqueue('platform_job',$1::json,clock_timestamp(),$2,30::smallint)", [JSON.stringify({ jobId: job.id, generation: job.generation }), `platform:${job.id}:${job.generation}`]);
		}

		return owners.length;
	});
}

/** The mail as it is true now: null once the notice is over or the recipient no longer owns the organization. */
export async function planUsageMessage(pool: Pool, jobId: string, publicUrl: string) {
	const row = (
		await pool.query(
			`SELECT u.email,o.id,o.name,n.subject,n.redacted_data->>'message' AS message FROM payloadbay.notification_dispatch d
 JOIN payloadbay.notification_incident n ON n.id=d.incident_id AND n.generation=d.generation AND n.status='active' AND n.kind=$2
 JOIN payloadbay.organization o ON o.id=n.scope_id AND o.archived_at IS NULL
 JOIN auth."user" u ON u.id=d.user_id AND u."emailVerified" AND u.banned IS NOT TRUE
 JOIN payloadbay.admission a ON a.installation_id=o.installation_id AND a.user_id=u.id AND a.active
 WHERE d.platform_job_id=$1 AND d.state='queued' AND EXISTS(SELECT 1 FROM payloadbay.grant_record g WHERE g.user_id=u.id AND g.scope_type='organization' AND g.scope_id=o.id AND g.role_preset='owner')`,
			[jobId, planUsageKind],
		)
	).rows[0];
	if (!row) return null;
	const title = `${row.name}: ${row.subject}`;

	return {
		email: row.email as string,
		message: {
			subject: title,
			title,
			paragraphs: [row.message as string],
			action: { label: "Open usage and limits", url: new URL(`/organizations/${row.id}/usage`, publicUrl).toString() },
		},
	};
}
