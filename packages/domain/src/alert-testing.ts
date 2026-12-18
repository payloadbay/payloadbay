import type { Pool } from "pg";
import type { AlertDetails } from "../../contracts/src/alerts.ts";
import type { AlertPreset } from "../../contracts/src/alert-channels.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { notificationRuleTestInput, type AlertTestResult } from "../../contracts/src/notifications.ts";
import { alertNotice, type AlertNotice } from "./alert-message.ts";
import { sendAlert, type AlertSendResult } from "./alert-presets.ts";
import type { Actor } from "./authorization.ts";
import type { ServerConfig } from "./config.ts";
import { renderEmailMessage } from "./email-renderer.tsx";
import { snapshotNotificationChannel } from "./email-settings.ts";
import { sendMail } from "./mail.ts";
import { requirePermission } from "./membership.ts";
import { runNotificationChannel } from "./notification-runtime.ts";
import { decryptPrivate } from "./private-crypto.ts";

type Scope = { type: "project" | "workspace"; id: string };

type StoredChannel = {
	id: string;
	project_id: string | null;
	workspace_id: string | null;
	name: string;
	preset: AlertPreset;
	encrypted_url: Buffer;
};

const testsPerMinute = { user: 5, scope: 15 };

/** Counts tests per person and per place in fixed one minute windows, so samples cannot flood a channel or a mailbox. */
export async function limitTests(pool: Pool, actor: Actor, scope: Scope) {
	for (const [key, limit] of [
		["alert-test:user:" + actor.userId, testsPerMinute.user],
		["alert-test:" + scope.type + ":" + scope.id, testsPerMinute.scope],
	] as const) {
		const row = (await pool.query("INSERT INTO payloadbay.auth_request_window AS quota(key,window_started_at,count) VALUES($1,clock_timestamp(),1) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN quota.window_started_at<=clock_timestamp()-interval '1 minute' THEN 1 ELSE least(quota.count+1,$2::integer+1) END,window_started_at=CASE WHEN quota.window_started_at<=clock_timestamp()-interval '1 minute' THEN clock_timestamp() ELSE quota.window_started_at END RETURNING count", [key, limit])).rows[0];
		if (row.count > limit) throw new AppError("test_limit", 429, "Wait a minute before sending more test alerts");
	}
}

async function scopeName(pool: Pool, scope: Scope) {
	return (await pool.query<{ name: string }>(`SELECT name FROM payloadbay.${scope.type} WHERE id=$1`, [scope.id])).rows[0].name;
}

function sampleDetails(count: number, windowSeconds: number, route: { id: string; name: string } | null): AlertDetails {
	const now = Date.now();
	const first = new Date(now - Math.min(windowSeconds * 1000, 600000)).toISOString();

	return {
		observedCount: count,
		windowSeconds,
		deliveries: count,
		scriptRuns: 0,
		firstFailureAt: first,
		eventsFrom: first,
		eventsTo: new Date(now).toISOString(),
		routes: [route ?? { id: crypto.randomUUID(), name: "Example route" }],
		routeCount: 1,
		destinations: ["Example destination"],
		destinationCount: 1,
	};
}

const presetResult = (result: AlertSendResult): Pick<AlertTestResult, "status" | "message"> => (result.sent ? { status: "sent", message: null } : { status: "failed", message: result.message });

/** Sends the sample the way a real alert would go out, to the signed-in person only. */
async function testPersonalChannel(pool: Pool, actor: Actor, key: string, ruleId: string | undefined, notice: AlertNotice, config: ServerConfig): Promise<AlertTestResult> {
	const name = key === "smtp" ? "Email" : ((await pool.query("SELECT name FROM payloadbay.notification_channel WHERE id=$1", [key])).rows[0]?.name ?? "Module");

	const failed = (message: string): AlertTestResult => ({
		channel: key,
		name,
		status: "failed",
		message,
	});

	const user = (await pool.query('SELECT email FROM auth."user" WHERE id=$1 AND "emailVerified" AND banned IS NOT TRUE', [actor.userId])).rows[0];
	if (!user) return failed("Verify your account email first.");

	try {
		const pinned = key === "smtp" || !ruleId ? null : (await pool.query("SELECT channel_revision_id FROM payloadbay.notification_subscription WHERE rule_id=$1 AND user_id=$2 AND channel=$3 AND enabled", [ruleId, actor.userId, key])).rows[0];
		const snapshot = await snapshotNotificationChannel(pool, key, config.publicUrl, pinned?.channel_revision_id ?? undefined);
		const decision = await runNotificationChannel(
			pool,
			snapshot,
			{
				kind: "channel.test",
				message: notice.message,
				recipient: { email: user.email },
				deliveryId: crypto.randomUUID(),
				attempt: 1,
			},
			config,
		);
		if (decision.kind === "retry" || decision.kind === "fail") return failed("The module reported a failure.");
		if (decision.kind === "email") await sendMail(config, { to: user.email, ...(await renderEmailMessage(decision.message, snapshot.branding)) });

		return {
			channel: key,
			name,
			status: "sent",
			message: null,
		};
	} catch (error) {
		// The reason can hold server details; people see what to do, operators find the cause in the log.
		console.error(`Test alert failed (${error instanceof AppError ? error.code : "channel_error"})`);

		return failed(key === "smtp" ? "The email couldn't be sent. An instance admin can check the email settings." : error instanceof AppError && error.code === "channel_unavailable" ? "This module is turned off." : "The module couldn't run. An instance admin can check it.");
	}
}

async function testStoredChannel(channel: StoredChannel, notice: AlertNotice, config: ServerConfig): Promise<AlertTestResult> {
	const { url } = decryptPrivate<{ url: string }>(channel.encrypted_url, config.encryptionKey);

	return { channel: channel.id, name: channel.name, ...presetResult(await sendAlert(channel.preset, url, notice)) };
}

async function recordTest(pool: Pool, actor: Actor, scope: Scope, resourceId: string | null, results: AlertTestResult[]) {
	await pool.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,$2,$3,'notification.test_sent',$4,$5)", [actor.userId, scope.type, scope.id, resourceId, JSON.stringify({ channels: results.map(({ channel, status }) => ({ channel, status })) })]);
}

/**
 * Sends a marked sample through each chosen channel of a saved rule or an unsaved draft and reports every result. It writes
 * no incident, dispatch or delivery record, so counts and cooldowns stay as they are.
 */
export async function sendRuleTest(pool: Pool, actor: Actor, scope: Scope, input: unknown, config: ServerConfig) {
	await requirePermission(pool, actor, scope, "notifications.rules.manage");
	const data = notificationRuleTestInput.parse(input);
	const keys = [...new Set(data.channels)];
	if (!keys.length && !data.alertChannelIds.length) throw new AppError("no_channels", 400, "Choose at least one channel to test");
	if (data.ruleId && !(await pool.query(`SELECT 1 FROM payloadbay.notification_rule WHERE id=$1 AND ${scope.type}_id=$2 AND removed_at IS NULL`, [data.ruleId, scope.id])).rowCount) throw new AppError("not_found", 404, "Notification rule unavailable");
	const route = data.endpointId ? (await pool.query("SELECT id,name FROM payloadbay.endpoint WHERE id=$1 AND project_id=$2", [data.endpointId, scope.id])).rows[0] : null;
	if (data.endpointId && !route) throw new AppError("invalid_rule_scope", 400, "Rule targets must belong to this project");
	const channels = (await pool.query<StoredChannel>(`SELECT channel.* FROM payloadbay.alert_channel channel WHERE channel.id=ANY($1::uuid[]) AND channel.removed_at IS NULL AND ${scope.type === "workspace" ? "channel.workspace_id=$2" : "(channel.project_id=$2 OR channel.workspace_id=(SELECT workspace_id FROM payloadbay.project WHERE id=$2))"} ORDER BY lower(channel.name),channel.id`, [data.alertChannelIds, scope.id])).rows;
	if (channels.length !== data.alertChannelIds.length) throw new AppError("channel_unavailable", 409, "A chosen channel was removed or belongs elsewhere. Reload and choose again");
	await limitTests(pool, actor, scope);

	const notice = alertNotice({
		scope: { ...scope, name: await scopeName(pool, scope) },
		severity: data.severity,
		ruleId: data.ruleId ?? null,
		details: sampleDetails(data.count, data.windowSeconds, route),
		publicUrl: config.publicUrl,
		test: true,
	});
	const results = await Promise.all([...keys.map((key) => testPersonalChannel(pool, actor, key, data.ruleId, notice, config)), ...channels.map((channel) => testStoredChannel(channel, notice, config))]);
	await recordTest(pool, actor, scope, data.ruleId ?? null, results);

	return { results };
}

/** Sends the sample to one shared channel, from the channel list. */
export async function sendChannelTest(pool: Pool, actor: Actor, id: string, config: ServerConfig) {
	const channel = (await pool.query<StoredChannel>("SELECT * FROM payloadbay.alert_channel WHERE id=$1 AND removed_at IS NULL", [id])).rows[0];
	if (!channel) throw new AppError("not_found", 404, "Alert channel unavailable");
	const scope: Scope = channel.workspace_id ? { type: "workspace", id: channel.workspace_id } : { type: "project", id: channel.project_id! };
	await requirePermission(pool, actor, scope, "notifications.rules.manage");
	await limitTests(pool, actor, scope);
	const notice = alertNotice({
		scope: { ...scope, name: await scopeName(pool, scope) },
		severity: "warning",
		ruleId: null,
		details: sampleDetails(5, 900, null),
		publicUrl: config.publicUrl,
		test: true,
	});
	const result = await testStoredChannel(channel, notice, config);
	await recordTest(pool, actor, scope, channel.id, [result]);

	return result;
}
