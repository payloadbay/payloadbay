import type { Pool, PoolClient } from "pg";
import { alertUrlProblem, type AlertPreset } from "../../contracts/src/alert-channels.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { messageChannelNames, messageChannels, messagePayload, nodeSecrets, nodeTitle, type FlowDefinition, type FlowProblem, type MessageChannel } from "../../contracts/src/flow.ts";
import type { AlertChannelCheck, FlowMessageTestResult } from "../../contracts/src/flow-test.ts";
import { limitTests } from "./alert-testing.ts";
import type { Actor } from "./authorization.ts";
import { endpointFor } from "./endpoints.ts";
import { dataAncestry, requirePermission } from "./membership.ts";
import { decryptPrivate } from "./private-crypto.ts";
import { deliveryErrorCode, isBlockedTarget, logBlockedTarget, targetFetch, type TargetFetchOptions } from "./target-fetch.ts";

/**
 * Connections are the project's (or its workspace's) chat channels: the same stored incoming webhooks that alerts use.
 * A flow names one by id, so replacing its URL fixes every flow and rule at once.
 */

type Connection = {
	id: string;
	name: string;
	preset: AlertPreset;
	encrypted_url: Buffer;
};

const usable = "channel.removed_at IS NULL AND (channel.project_id=$2 OR channel.workspace_id=(SELECT workspace_id FROM payloadbay.project WHERE id=$2))";

export async function projectConnections(db: Pool | PoolClient, projectId: string, ids: string[]): Promise<Connection[]> {
	if (!ids.length) return [];

	return (await db.query<Connection>(`SELECT channel.id,channel.name,channel.preset,channel.encrypted_url FROM payloadbay.alert_channel channel WHERE channel.id=ANY($1::uuid[]) AND ${usable}`, [ids, projectId])).rows;
}

export const isMessageChannel = (preset: string): preset is MessageChannel => (messageChannels as readonly string[]).includes(preset);

/** The newest usable version of each named secret, looked up from the project outwards. */
export async function secretsByName(db: Pool | PoolClient, projectId: string, names: string[]): Promise<Map<string, string>> {
	const found = new Map<string, string>();
	if (!names.length) return found;
	const ancestry = await dataAncestry(db, { type: "project", id: projectId });
	for (const scope of [...ancestry].reverse()) {
		const rows = (await db.query("SELECT DISTINCT ON (name) id,name FROM payloadbay.secret_version WHERE scope_type=$1 AND scope_id=$2 AND name=ANY($3::text[]) AND revoked_at IS NULL ORDER BY name,version DESC", [scope.type, scope.id, names])).rows as { id: string; name: string }[];
		for (const row of rows) if (!found.has(row.name)) found.set(row.name, row.id);
	}

	return found;
}

/** Connections and secrets a flow names that aren't there (any more). */
export async function missingResources(db: Pool | PoolClient, projectId: string, flow: FlowDefinition): Promise<FlowProblem[]> {
	const problems: FlowProblem[] = [];
	const messages = flow.nodes.flatMap((node) => (node.type === "message" && node.connection ? [{ node, connection: node.connection }] : []));
	const connections = new Map((await projectConnections(db, projectId, [...new Set(messages.map(({ connection }) => connection))])).map((row) => [row.id, row]));
	for (const { node, connection } of messages) {
		if (connections.get(connection)?.preset === node.channel) continue;
		problems.push({ nodeId: node.id, message: `${nodeTitle(node)}: its connection was removed`, setup: `Connect ${messageChannelNames[node.channel]}` });
	}

	const secrets = await secretsByName(db, projectId, [...new Set(flow.nodes.flatMap(nodeSecrets))]);
	for (const node of flow.nodes) {
		const missing = nodeSecrets(node).find((name) => !secrets.has(name));
		if (missing) problems.push({ nodeId: node.id, message: `${nodeTitle(node)}: there is no secret named ${missing}`, setup: node.type === "verify" ? "Add signing secret" : `Add the secret ${missing}` });
	}

	return problems;
}

/** Posts one message through a connection. The URL never reaches logs or users. */
export async function postMessage(url: string, body: string | Buffer, options: TargetFetchOptions & { timeoutMs?: number; signal?: AbortSignal } = {}) {
	const timeout = AbortSignal.timeout(options.timeoutMs ?? 10000);
	try {
		const response = await targetFetch(
			url,
			{
				method: "POST",
				headers: { "content-type": "application/json", "user-agent": "PayloadBay" },
				body: Buffer.from(body),
				signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
			},
			options,
		);
		const text = Buffer.from(await response.arrayBuffer()).subarray(0, 65536);

		return { status: response.status, response: text };
	} catch (failure) {
		const blocked = isBlockedTarget(failure);
		if (blocked) logBlockedTarget(url);

		return { networkError: options.signal?.aborted ? "delivery_aborted" : blocked ? "delivery_network_error" : deliveryErrorCode(failure, timeout.aborted), blocked, response: Buffer.alloc(0) };
	}
}

function messageOutcome(channel: MessageChannel, status: number | undefined, networkError: string | undefined): FlowMessageTestResult {
	const name = messageChannelNames[channel];
	if (status !== undefined && status >= 200 && status < 300) return { sent: true, status, message: null };
	if (status === undefined) return { sent: false, status: null, message: networkError === "delivery_timeout" ? `${name} didn't answer in time.` : `${name} couldn't be reached.` };
	if ([401, 403, 404, 410].includes(status)) return { sent: false, status, message: `${name} answered ${status}. The webhook was probably deleted.` };
	if (status === 429) return { sent: false, status, message: `${name} is limiting messages. Try again in a minute.` };

	return { sent: false, status, message: `${name} answered ${status}.` };
}

/** Sends a real message through a connection from the flow editor. It leaves no event or delivery behind. */
export async function testFlowMessage(pool: Pool, actor: Actor, endpointId: string, input: { connection: string; text: string }, encryptionKey: string): Promise<FlowMessageTestResult> {
	const { endpoint } = await endpointFor(pool, actor, endpointId, "code.read");
	const scope = { type: "project" as const, id: endpoint.project_id as string };
	await requirePermission(pool, actor, scope, "code.test");
	await requirePermission(pool, actor, scope, "code.test.effects");
	const [connection] = await projectConnections(pool, scope.id, [input.connection]);
	if (!connection || !isMessageChannel(connection.preset)) throw new AppError("connection_unavailable", 409, "This connection was removed. Choose another one");
	await limitTests(pool, actor, scope);
	const { url } = decryptPrivate<{ url: string }>(connection.encrypted_url, encryptionKey);
	const { status, networkError } = await postMessage(url, JSON.stringify(messagePayload(connection.preset, input.text)));
	const result = messageOutcome(connection.preset, status, networkError);
	await pool.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,resource_id,redacted_diff) VALUES($1,'project',$2,'flow.message_tested',$3,$4)", [actor.userId, scope.id, endpointId, JSON.stringify({ connection: connection.id, sent: result.sent, status: result.status })]);

	return result;
}

/** Looks at a chat webhook URL before it is stored. Discord answers a GET with the webhook's name; the others can't be asked silently. */
export async function checkConnectionUrl(pool: Pool, actor: Actor, projectId: string, input: { preset: MessageChannel; url: string }, options: TargetFetchOptions = {}): Promise<AlertChannelCheck> {
	const scope = { type: "project" as const, id: projectId };
	await requirePermission(pool, actor, scope, "notifications.rules.manage");
	const problem = alertUrlProblem(input.preset, input.url);
	if (problem) return { state: "failed", name: null, message: problem };
	if (input.preset !== "discord") return { state: "unchecked", name: null, message: null };
	await limitTests(pool, actor, scope);
	try {
		const response = await targetFetch(input.url, { method: "GET", headers: { accept: "application/json", "user-agent": "PayloadBay" }, signal: AbortSignal.timeout(8000) }, options);
		const text = Buffer.from(await response.arrayBuffer())
			.subarray(0, 65536)
			.toString("utf8");
		if ([401, 403, 404].includes(response.status)) return { state: "failed", name: null, message: "Discord doesn't know this webhook. Copy the URL again." };
		if (response.status !== 200) return { state: "unchecked", name: null, message: null };
		const name = (JSON.parse(text) as { name?: unknown }).name;

		return { state: "ok", name: typeof name === "string" ? name.slice(0, 80) : null, message: null };
	} catch {
		return { state: "failed", name: null, message: "Discord couldn't be reached. Try again." };
	}
}
