import type { Pool } from "pg";
import type { ServerConfig } from "../../../../packages/domain/src/config.ts";
import type { AlertPreset } from "../../../../packages/contracts/src/alert-channels.ts";
import { alertNotice } from "../../../../packages/domain/src/alert-message.ts";
import { actorPermissions } from "../../../../packages/domain/src/membership.ts";
import { sharedRecipient } from "../../../../packages/domain/src/notification-dispatch.ts";
import { decryptPrivate } from "../../../../packages/domain/src/private-crypto.ts";

/** Resolve current preferences and authority immediately before the SMTP attempt. */
export async function notificationMessage(pool: Pool, jobId: string, config: ServerConfig, revisionId?: string | null) {
	const incident = (
		await pool.query(
			`SELECT notification.*,recipient.email,COALESCE((SELECT name FROM payloadbay.project WHERE id=rule.project_id),(SELECT name FROM payloadbay.workspace WHERE id=rule.workspace_id)) AS scope_name FROM payloadbay.notification_dispatch dispatch JOIN payloadbay.notification_incident notification ON notification.id=dispatch.incident_id AND notification.generation=dispatch.generation JOIN payloadbay.notification_rule rule ON rule.id::text=notification.redacted_data->>'ruleId' AND COALESCE(rule.project_id,rule.workspace_id)=notification.scope_id AND rule.enabled AND rule.version::text=notification.revision JOIN payloadbay.notification_subscription subscription ON subscription.rule_id=rule.id AND subscription.user_id=dispatch.user_id AND subscription.channel=dispatch.channel AND subscription.enabled AND (dispatch.channel='smtp' OR (subscription.channel_revision_id=$2::uuid AND EXISTS(SELECT 1 FROM payloadbay.notification_channel channel WHERE channel.id::text=dispatch.channel AND channel.enabled))) JOIN auth."user" recipient ON recipient.id=dispatch.user_id AND recipient."emailVerified" AND recipient.banned IS NOT TRUE WHERE dispatch.platform_job_id=$1 AND dispatch.state='queued' AND notification.status='active' AND notification.scope_type IN ('project','workspace') AND notification.kind='delivery.failure-threshold'`,
			[jobId, revisionId ?? null],
		)
	).rows[0];
	if (!incident) return null;
	const recipient = (await pool.query("SELECT user_id FROM payloadbay.notification_dispatch WHERE platform_job_id=$1", [jobId])).rows[0];
	try {
		if (!(await actorPermissions(pool, { userId: recipient.user_id }, { type: incident.scope_type, id: incident.scope_id })).has("notifications.read")) return null;
	} catch (error) {
		if (error instanceof Error && ["unauthenticated", "forbidden", "not_found"].includes((error as { code?: string }).code ?? "")) return null;
		throw error;
	}

	return { email: incident.email as string, message: incidentNotice(incident, config.publicUrl).message };
}

type Incident = {
	scope_type: "project" | "workspace";
	scope_id: string;
	scope_name: string;
	severity: "info" | "warning" | "critical";
	subject: string;
	redacted_data: Record<string, unknown>;
};

/** Only the known fields of the incident reach the text, so nothing else stored with it can leak. */
function incidentNotice(incident: Incident, publicUrl: string) {
	return alertNotice({
		scope: { type: incident.scope_type, id: incident.scope_id, name: incident.scope_name },
		severity: incident.severity,
		ruleId: typeof incident.redacted_data.ruleId === "string" ? incident.redacted_data.ruleId : null,
		details: incident.redacted_data,
		fallbackSubject: incident.subject,
		publicUrl,
	});
}

/** What a shared channel gets now: null once the incident is over, the rule changed or the channel was taken off it. */
export async function alertChannelMessage(pool: Pool, jobId: string, config: ServerConfig) {
	const row = (
		await pool.query<Incident & { preset: AlertPreset; encrypted_url: Buffer }>(
			`SELECT notification.*,COALESCE(project.name,workspace.name) AS scope_name,channel.preset,channel.encrypted_url FROM payloadbay.notification_dispatch dispatch
 JOIN payloadbay.notification_incident notification ON notification.id=dispatch.incident_id AND notification.generation=dispatch.generation
 JOIN payloadbay.notification_rule rule ON rule.id::text=notification.redacted_data->>'ruleId' AND COALESCE(rule.project_id,rule.workspace_id)=notification.scope_id AND rule.enabled AND rule.version::text=notification.revision
 JOIN payloadbay.alert_channel channel ON channel.id::text=dispatch.channel AND channel.id=ANY(rule.alert_channel_ids) AND channel.removed_at IS NULL
 LEFT JOIN payloadbay.project project ON project.id=rule.project_id
 LEFT JOIN payloadbay.workspace workspace ON workspace.id=rule.workspace_id
 WHERE dispatch.platform_job_id=$1 AND dispatch.user_id=$2 AND dispatch.state='queued' AND notification.status='active'`,
			[jobId, sharedRecipient],
		)
	).rows[0];
	if (!row) return null;

	return { preset: row.preset, url: decryptPrivate<{ url: string }>(row.encrypted_url, config.encryptionKey).url, notice: incidentNotice(row, config.publicUrl) };
}
