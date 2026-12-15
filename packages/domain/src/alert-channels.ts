import type { Pool, PoolClient } from "pg";
import { alertChannelInput, alertChannelOutput, alertChannelUpdateInput, alertUrlProblem, type AlertChannelRule, type AlertPreset } from "../../contracts/src/alert-channels.ts";
import { AppError } from "../../contracts/src/errors.ts";
import type { Actor } from "./authorization.ts";
import { appendChange } from "./changes.ts";
import { transaction } from "./db.ts";
import { actorPermissions, requirePermission } from "./membership.ts";
import { encryptPrivate } from "./private-crypto.ts";
import { assertTargetUrl } from "./target-fetch.ts";

export type AlertChannelScope = { type: "project" | "workspace"; id: string };

type ChannelRow = {
	id: string;
	project_id: string | null;
	workspace_id: string | null;
	name: string;
	preset: AlertPreset;
	url_host: string;
	created_at: Date;
};

const channelsPerScope = 32;

const columns = "channel.id,channel.project_id,channel.workspace_id,channel.name,channel.preset,channel.url_host,channel.created_at";

function rowScope(row: Pick<ChannelRow, "project_id" | "workspace_id">): AlertChannelScope {
	return row.workspace_id ? { type: "workspace", id: row.workspace_id } : { type: "project", id: row.project_id! };
}

function invalid(field: "name" | "url", message: string, status = 400, code = "invalid_input"): never {
	throw new AppError(code, status, message, { fieldErrors: { [field]: [message] } });
}

function checkedUrl(preset: AlertPreset, value: string) {
	const problem = alertUrlProblem(preset, value);
	if (problem) invalid("url", problem);
	const url = new URL(value);
	assertTargetUrl(url, "webhook URL");

	return url;
}

/** The rules that post to these channels, for "used by" and for the removal warning. */
async function rulesUsing(db: Pool | PoolClient, ids: string[]) {
	const rows = (
		await db.query(
			`SELECT rule.id,rule.count,rule.window_seconds,rule.project_id,rule.workspace_id,rule.alert_channel_ids,COALESCE(project.name,workspace.name) AS scope_name
 FROM payloadbay.notification_rule rule
 LEFT JOIN payloadbay.project project ON project.id=rule.project_id
 LEFT JOIN payloadbay.workspace workspace ON workspace.id=rule.workspace_id
 WHERE rule.alert_channel_ids && $1::uuid[] AND rule.removed_at IS NULL AND project.archived_at IS NULL AND workspace.archived_at IS NULL
 ORDER BY scope_name,rule.id`,
			[ids],
		)
	).rows;
	const byChannel = new Map<string, AlertChannelRule[]>(ids.map((id) => [id, []]));
	for (const row of rows)
		for (const id of row.alert_channel_ids as string[])
			byChannel.get(id)?.push({
				id: row.id,
				count: row.count,
				windowSeconds: row.window_seconds,
				scope: rowScope(row),
				scopeName: row.scope_name,
			});

	return byChannel;
}

function dto(row: ChannelRow, canManage: boolean, rules: AlertChannelRule[]) {
	return alertChannelOutput.parse({
		id: row.id,
		name: row.name,
		preset: row.preset,
		scope: rowScope(row),
		canManage,
		host: canManage ? row.url_host : null,
		rules: canManage ? rules : [],
		createdAt: new Date(row.created_at).toISOString(),
	});
}

async function canManage(db: Pool | PoolClient, actor: Actor, scope: AlertChannelScope) {
	try {
		return (await actorPermissions(db, actor, scope)).has("notifications.rules.manage");
	} catch (error) {
		if (error instanceof AppError) return false;
		throw error;
	}
}

/** Channels the rules of a scope can use: its own and, for a project, those of its workspace. URLs are never returned. */
export async function listAlertChannels(pool: Pool, actor: Actor, scope: AlertChannelScope) {
	await requirePermission(pool, actor, scope, "notifications.read");
	const rows = (
		await pool.query<ChannelRow>(
			`SELECT ${columns} FROM payloadbay.alert_channel channel
 WHERE channel.removed_at IS NULL AND ${scope.type === "workspace" ? "channel.workspace_id=$1" : "(channel.project_id=$1 OR channel.workspace_id=(SELECT workspace_id FROM payloadbay.project WHERE id=$1))"}
 ORDER BY channel.workspace_id NULLS FIRST,lower(channel.name),channel.id`,
			[scope.id],
		)
	).rows;
	const own = await canManage(pool, actor, scope);
	const parent = rows.find((row) => scope.type === "project" && row.workspace_id);
	const inherited = parent ? await canManage(pool, actor, rowScope(parent)) : false;

	const manages = (row: ChannelRow) => (rowScope(row).type === scope.type ? own : inherited);

	const used = await rulesUsing(
		pool,
		rows.filter(manages).map((row) => row.id),
	);

	return rows.map((row) => dto(row, manages(row), used.get(row.id) ?? []));
}

async function assertNameFree(db: PoolClient, scope: AlertChannelScope, name: string, except: string | null) {
	const taken = await db.query(`SELECT 1 FROM payloadbay.alert_channel WHERE ${scope.type}_id=$1 AND lower(name)=lower($2) AND removed_at IS NULL AND ($3::uuid IS NULL OR id<>$3)`, [scope.id, name, except]);
	if (taken.rowCount) invalid("name", "Another channel here already has this name", 409, "name_conflict");
}

async function lockScope(db: PoolClient, scope: AlertChannelScope) {
	await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["alert-channels:" + scope.type + ":" + scope.id]);
}

async function recordChange(db: PoolClient, actor: Actor, scope: AlertChannelScope, operation: string, id: string, diff: Record<string, unknown>) {
	await db.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,$2,$3,$4,$5,$6)", [actor.userId, scope.type, scope.id, operation, id, JSON.stringify(diff)]);
	await appendChange(db, {
		scope,
		kind: "configuration.changed",
		resourceId: id,
		capability: "notifications.rules.manage",
	});
}

export async function createAlertChannel(pool: Pool, actor: Actor, scope: AlertChannelScope, input: unknown, encryptionKey: string) {
	return transaction(pool, async (db) => {
		await requirePermission(db, actor, scope, "notifications.rules.manage");
		const data = alertChannelInput.parse(input);
		const url = checkedUrl(data.preset, data.url);
		await lockScope(db, scope);
		const count = (await db.query(`SELECT count(*)::int AS n FROM payloadbay.alert_channel WHERE ${scope.type}_id=$1 AND removed_at IS NULL`, [scope.id])).rows[0].n;
		if (count >= channelsPerScope) throw new AppError("channel_limit", 409, `At most ${channelsPerScope} channels are supported per ${scope.type}`);
		await assertNameFree(db, scope, data.name, null);
		const row = (await db.query<ChannelRow>(`INSERT INTO payloadbay.alert_channel AS channel(${scope.type}_id,name,preset,encrypted_url,url_host,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${columns}`, [scope.id, data.name, data.preset, encryptPrivate({ url: url.href }, encryptionKey), url.host, actor.userId])).rows[0];
		await recordChange(db, actor, scope, "notification.channel_added", row.id, { resourceName: row.name, preset: row.preset, host: row.url_host });

		return dto(row, true, []);
	});
}

/** Locks a live channel and checks that the actor manages the place it belongs to. */
async function managedChannel(db: PoolClient, actor: Actor, id: string) {
	const row = (await db.query<ChannelRow>(`SELECT ${columns} FROM payloadbay.alert_channel channel WHERE channel.id=$1 AND channel.removed_at IS NULL FOR UPDATE`, [id])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Alert channel unavailable");
	await requirePermission(db, actor, rowScope(row), "notifications.rules.manage");

	return row;
}

export async function updateAlertChannel(pool: Pool, actor: Actor, id: string, input: unknown, encryptionKey: string) {
	return transaction(pool, async (db) => {
		const before = await managedChannel(db, actor, id);
		const scope = rowScope(before);
		const data = alertChannelUpdateInput.parse(input);
		const url = data.url === undefined ? null : checkedUrl(before.preset, data.url);
		if (data.name !== undefined) {
			await lockScope(db, scope);
			await assertNameFree(db, scope, data.name, id);
		}

		const row = (await db.query<ChannelRow>(`UPDATE payloadbay.alert_channel AS channel SET name=COALESCE($2,channel.name),encrypted_url=COALESCE($3,channel.encrypted_url),url_host=COALESCE($4,channel.url_host) WHERE channel.id=$1 RETURNING ${columns}`, [id, data.name ?? null, url ? encryptPrivate({ url: url.href }, encryptionKey) : null, url?.host ?? null])).rows[0];
		await recordChange(db, actor, scope, "notification.channel_updated", id, { resourceName: row.name, ...(row.name === before.name ? {} : { name: { from: before.name, to: row.name } }), ...(url ? { urlReplaced: true, host: url.host } : {}) });

		return dto(row, true, (await rulesUsing(db, [id])).get(id) ?? []);
	});
}

/**
 * Removes a channel and takes it off every rule. The rules stay on and keep their other channels; their version is kept,
 * because a new version would open a fresh incident and alert everyone again.
 */
export async function removeAlertChannel(pool: Pool, actor: Actor, id: string) {
	return transaction(pool, async (db) => {
		const row = await managedChannel(db, actor, id);
		const rules = (await rulesUsing(db, [id])).get(id) ?? [];
		await db.query("UPDATE payloadbay.alert_channel SET removed_at=clock_timestamp(),encrypted_url=NULL WHERE id=$1", [id]);
		await db.query("UPDATE payloadbay.notification_rule SET alert_channel_ids=array_remove(alert_channel_ids,$1::uuid) WHERE $1::uuid=ANY(alert_channel_ids)", [id]);
		await recordChange(db, actor, rowScope(row), "notification.channel_removed", id, { resourceName: row.name, rules: rules.map((rule) => rule.id) });

		return { removed: true, rules };
	});
}

/** Channels a rule of this scope may use: its own or, for a project, its workspace's. The lock keeps a removal from racing the rule. */
export async function assertUsableAlertChannels(db: PoolClient, scope: AlertChannelScope, ids: string[]) {
	if (!ids.length) return;
	const found = await db.query(`SELECT channel.id FROM payloadbay.alert_channel channel WHERE channel.id=ANY($1::uuid[]) AND channel.removed_at IS NULL AND ${scope.type === "workspace" ? "channel.workspace_id=$2" : "(channel.project_id=$2 OR channel.workspace_id=(SELECT workspace_id FROM payloadbay.project WHERE id=$2))"} ORDER BY channel.id FOR SHARE OF channel`, [ids, scope.id]);
	if (found.rowCount !== ids.length) throw new AppError("channel_unavailable", 409, "A chosen channel was removed or belongs elsewhere. Reload and choose again");
}
