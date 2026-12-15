import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { PoolClient } from "pg";
import { authFixture, fixtureConfig, identity } from "../helpers/auth-fixtures.ts";
import { seedEvent, seedScope } from "../helpers/domain-fixtures.ts";
import { closeServer } from "../helpers/http-server.ts";
import { withTargetEnv } from "../helpers/target-env.ts";
import { stopFixtures } from "../../scripts/tests/fixtures.ts";
import { alertNotice } from "../../packages/domain/src/alert-message.ts";
import { alertPayload, sendAlert } from "../../packages/domain/src/alert-presets.ts";
import { createAlertChannel, listAlertChannels, removeAlertChannel, updateAlertChannel } from "../../packages/domain/src/alert-channels.ts";
import { sendChannelTest, sendRuleTest } from "../../packages/domain/src/alert-testing.ts";
import { createNotificationRule, evaluateFailureRules, listNotificationRules, removeNotificationRule, updateNotificationRule } from "../../packages/domain/src/notification-rules.ts";
import { listNotificationPreferences, setNotificationSubscription } from "../../packages/domain/src/notification-subscriptions.ts";
import { queueIncidentNotifications, sharedRecipient } from "../../packages/domain/src/notification-dispatch.ts";
import { rolePermissions } from "../../packages/domain/src/authorization.ts";
import { createResource, listResources } from "../../packages/domain/src/resources.ts";
import { decryptPrivate, encryptPrivate } from "../../packages/domain/src/private-crypto.ts";
import { platformJobTask } from "../../apps/worker/src/tasks/platform-job.ts";

after(stopFixtures);

type Scope = Awaited<ReturnType<typeof seedScope>>;
type Received = { path: string; body: Record<string, unknown> };

const owner = { userId: "fixture-owner" };
const projectAdmin = { userId: "project-admin" };
const viewer = { userId: "project-viewer" };

async function people(db: PoolClient, scope: Scope) {
	for (const id of ["fixture-owner", "project-admin", "project-viewer"]) await identity(db, id);
	await db.query("UPDATE payloadbay.installation SET bootstrap_state='complete'");
	for (const id of ["project-admin", "project-viewer"]) await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,$2)", [scope.installation, id]);

	const grant = (user: string, type: string, id: string, role: "owner" | "admin" | "viewer") => db.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES($1,$2,$3,$4,$5)", [user, type, id, role, rolePermissions[role]]);

	await grant("fixture-owner", "workspace", scope.workspace, "owner");
	await grant("project-admin", "project", scope.project, "admin");
	await grant("project-viewer", "project", scope.project, "viewer");
}

async function failedDelivery(
	db: PoolClient,
	scope: Scope,
	options: {
		operation?: string;
		target?: string;
		script?: boolean;
		delivery?: boolean;
	} = {},
) {
	const event = await seedEvent(db, scope);
	const execution = (await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id) VALUES($1,$2,$3) RETURNING id", [event, scope.endpoint, scope.publication])).rows[0].id;
	const operation = options.operation ?? "main";
	if (options.delivery !== false) {
		await db.query("INSERT INTO payloadbay.managed_operation(execution_id,operation_id,input_digest,generation) VALUES($1,$2,'fixture',1)", [execution, operation]);
		await db.query("INSERT INTO payloadbay.delivery_attempt(execution_id,operation_id,execution_attempt,generation,ended_at,status_code,target_name) VALUES($1,$2,1,1,clock_timestamp(),503,$3)", [execution, operation, options.target ?? "Orders service"]);
	}

	if (options.script) await db.query("INSERT INTO payloadbay.processing_attempt(execution_id,attempt_number,generation,state,ended_at) VALUES($1,1,1,'failed_terminal',clock_timestamp())", [execution]);

	return { event, execution };
}

async function receiver(answer: () => { status: number; headers?: Record<string, string> } = () => ({ status: 200 })) {
	const received: Received[] = [];
	const server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			received.push({ path: request.url!, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
			const { status, headers } = answer();
			response.writeHead(status, headers).end("private answer");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

	return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, received, close: () => closeServer(server) };
}

async function mailFor(mailUrl: string, address: string, subject: RegExp) {
	for (let attempt = 0; attempt < 50; attempt++) {
		const mailbox = await (await fetch(mailUrl + "/api/v1/messages")).json();
		const found = mailbox.messages.find((message: { Subject: string; To: { Address: string }[] }) => subject.test(message.Subject) && message.To.some((to) => to.Address === address));
		if (found) return { subject: found.Subject as string, text: (await (await fetch(mailUrl + "/api/v1/message/" + found.ID)).json()).Text as string };
		await new Promise((resolve) => setTimeout(resolve, 100));
	}

	throw Error("No matching mail arrived");
}

const details = {
	observedCount: 5,
	windowSeconds: 900,
	deliveries: 5,
	scriptRuns: 0,
	firstFailureAt: "2026-12-15T10:03:00.000Z",
	eventsFrom: "2026-12-15T10:02:00.000Z",
	eventsTo: "2026-12-15T10:15:00.000Z",
	routes: [{ id: "11111111-1111-4111-8111-111111111111", name: "Stripe <live> & *co*" }],
	routeCount: 1,
	destinations: ["Orders"],
	destinationCount: 4,
};
const place = { type: "project" as const, id: "22222222-2222-4222-8222-222222222222", name: "Payments\nAPI" };

test("alert text names project, count, window, route, destination, first failure and the matching events", () => {
	const notice = alertNotice({
		scope: place,
		severity: "critical",
		ruleId: null,
		details,
		publicUrl: "https://bay.example.test",
	});
	assert.equal(notice.message.subject, "Payments API: 5 deliveries failed in 15 minutes");
	assert.deepEqual(notice.message.paragraphs, ["Route: Stripe <live> & *co*", "Destinations: Orders and 3 more", "First failure: 15 Dec 2026, 10:03 UTC"]);
	const link = new URL(notice.message.action!.url);
	assert.equal(link.pathname, "/projects/" + place.id + "/events");
	assert.deepEqual(Object.fromEntries(link.searchParams), {
		tab: "attention",
		range: "custom",
		from: String(Date.parse(details.eventsFrom)),
		to: String(Date.parse(details.eventsTo)),
		route: details.routes[0].id,
	});

	const workspace = alertNotice({
		scope: { ...place, type: "workspace" },
		severity: "warning",
		ruleId: null,
		details: {
			...details,
			observedCount: 1,
			deliveries: 0,
			scriptRuns: 1,
			windowSeconds: 86400,
		},
		publicUrl: "https://bay.example.test",
	});
	assert.equal(workspace.message.subject, "Payments API: 1 script run failed in 1 day");
	assert.equal(new URL(workspace.message.action!.url).searchParams.get("workspace"), place.id);
	assert.equal(new URL(workspace.message.action!.url).pathname, "/events");
	const mixed = alertNotice({
		scope: place,
		severity: "warning",
		ruleId: null,
		details: {
			...details,
			deliveries: 3,
			scriptRuns: 2,
			windowSeconds: 7200,
		},
		publicUrl: "https://bay.example.test",
	});
	assert.match(mixed.message.subject, /: 3 deliveries and 2 script runs failed in 2 hours$/);
	assert.match(
		alertNotice({
			scope: place,
			severity: "warning",
			ruleId: null,
			details: {
				...details,
				observedCount: 1,
				deliveries: 1,
				windowSeconds: 30,
			},
			publicUrl: "https://bay.example.test",
		}).message.subject,
		/1 delivery failed in 30 seconds$/,
	);

	const test = alertNotice({
		scope: place,
		severity: "warning",
		ruleId: null,
		details,
		publicUrl: "https://bay.example.test",
		test: true,
	});
	assert.match(test.message.subject, /^Test alert: Payments API/);
	assert.match(test.message.paragraphs[0], /test alert/);
	assert.ok(test.message.action!.url.endsWith("/notifications"));

	const old = alertNotice({
		scope: place,
		severity: "warning",
		ruleId: null,
		details: { ruleId: "x" },
		publicUrl: "https://bay.example.test",
		fallbackSubject: "Older incident",
	});
	assert.equal(old.message.subject, "Older incident");
	assert.equal(old.details, null);
});

test("each preset builds the payload its service expects and keeps names inert", () => {
	const notice = alertNotice({
		scope: place,
		severity: "critical",
		ruleId: null,
		details,
		publicUrl: "https://bay.example.test",
	});
	const slack = alertPayload("slack", notice) as { text: string; blocks: { type: string; text: { type: string; text: string } }[] };
	assert.equal(slack.text, "Payments API: 5 deliveries failed in 15 minutes");
	assert.ok(slack.blocks.every((block) => block.type === "section" && block.text.type === "mrkdwn"));
	assert.match(slack.blocks[1].text.text, /Stripe &lt;live&gt; &amp; /);
	assert.match(slack.blocks[1].text.text, /<https:\/\/bay\.example\.test\/projects\/[^|]+&amp;range=custom[^|]+\|View failed events>/);

	const discord = alertPayload("discord", notice) as {
		allowed_mentions: unknown;
		embeds: {
			title: string;
			description: string;
			color: number;
			url: string;
		}[];
	};
	assert.deepEqual(discord.allowed_mentions, { parse: [] });
	assert.equal(discord.embeds.length, 1);
	assert.match(discord.embeds[0].description, /Stripe \\<live\\> & \\\*co\\\*/);
	assert.match(discord.embeds[0].description, /\[View failed events\]\(https:/);

	const teams = alertPayload("teams", notice) as {
		type: string;
		attachments: {
			contentType: string;
			contentUrl: null;
			content: {
				type: string;
				version: string;
				body: { type: string; wrap: boolean }[];
				actions: { type: string; url: string }[];
			};
		}[];
	};
	assert.equal(teams.type, "message");
	assert.equal(teams.attachments[0].contentType, "application/vnd.microsoft.card.adaptive");
	assert.equal(teams.attachments[0].contentUrl, null);
	assert.equal(teams.attachments[0].content.type, "AdaptiveCard");
	assert.ok(teams.attachments[0].content.body.every((block) => block.type === "TextBlock" && block.wrap));
	assert.equal(teams.attachments[0].content.actions[0].type, "Action.OpenUrl");

	const generic = alertPayload("webhook", notice) as {
		type: string;
		test: boolean;
		failures: { count: number };
		scope: unknown;
	};
	assert.equal(generic.type, "delivery.failure_threshold");
	assert.equal(generic.test, false);
	assert.equal(generic.failures.count, 5);
	const bare = alertNotice({
		scope: place,
		severity: "info",
		ruleId: null,
		details: null,
		publicUrl: "https://bay.example.test",
	});
	assert.equal((alertPayload("webhook", bare) as { failures: unknown }).failures, null);
});

test("sending an alert reports safe reasons and respects the private address protection", async () => {
	const notice = alertNotice({
		scope: place,
		severity: "info",
		ruleId: null,
		details,
		publicUrl: "https://bay.example.test",
	});
	let answer: { status: number; headers?: Record<string, string> } = { status: 204 };
	const target = await receiver(() => answer);
	try {
		assert.deepEqual(await sendAlert("discord", target.url + "/secret-token", notice), { sent: true });
		answer = { status: 404 };
		const gone = await sendAlert("slack", target.url + "/secret-token", notice);
		assert.ok(!gone.sent && !gone.retryable);
		assert.match(gone.message, /HTTP 404/);
		assert.ok(!JSON.stringify(gone).includes("secret-token") && !JSON.stringify(gone).includes("private answer"));
		answer = { status: 429, headers: { "retry-after": "7" } };
		assert.deepEqual(await sendAlert("teams", target.url, notice), {
			sent: false,
			retryable: true,
			retryAfterMs: 7000,
			message: "The service is limiting messages (HTTP 429). Try again later.",
		});
		answer = { status: 429 };
		const limited = await sendAlert("teams", target.url, notice);
		assert.ok(!limited.sent && limited.retryAfterMs === undefined);
		answer = { status: 302, headers: { location: target.url + "/elsewhere" } };
		const before = target.received.length;
		assert.deepEqual(await sendAlert("webhook", target.url, notice), { sent: false, retryable: false, message: "The service answered with HTTP 302." });
		assert.equal(target.received.length, before + 1, "redirects are never followed");
		answer = { status: 503 };
		assert.equal(((await sendAlert("webhook", target.url, notice)) as { retryable: boolean }).retryable, true);
		await withTargetEnv({ PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "false" }, async () => {
			assert.deepEqual(await sendAlert("webhook", target.url, notice), { sent: false, retryable: false, message: "The service couldn't be reached." });
		});
	} finally {
		await target.close();
	}

	const unreachable = await sendAlert("webhook", target.url, notice);
	assert.ok(!unreachable.sent && unreachable.retryable);
	const silent = createServer(() => undefined);
	await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
	try {
		const slow = await sendAlert("webhook", `http://127.0.0.1:${(silent.address() as { port: number }).port}`, notice, { timeoutMs: 50 });
		assert.ok(!slow.sent && /in time/.test(slow.message));
	} finally {
		await closeServer(silent);
	}
});

test("channels belong to a project or workspace, hide their URL and follow rule permissions", async () => {
	await authFixture(async (fixture) => {
		const { pool, db } = fixture;
		const scope = await seedScope(db);
		await people(db, scope);
		const key = fixtureConfig(fixture).encryptionKey;
		const project = { type: "project" as const, id: scope.project };
		const workspace = { type: "workspace" as const, id: scope.workspace };
		const url = "https://hooks.slack.com/services/T000/B000/very-secret";
		const own = await createAlertChannel(pool, projectAdmin, project, { preset: "slack", name: "Team alerts", url }, key);
		const shared = await createAlertChannel(pool, owner, workspace, { preset: "webhook", name: "Ops", url: "https://ops.example.test/hook?token=hidden" }, key);
		assert.equal(own.host, "hooks.slack.com");
		assert.ok(!JSON.stringify([own, shared]).includes("secret") && !JSON.stringify([own, shared]).includes("hidden"));
		const stored = (await db.query("SELECT encrypted_url FROM payloadbay.alert_channel WHERE id=$1", [own.id])).rows[0].encrypted_url;
		assert.ok(!stored.toString("utf8").includes("very-secret"));
		assert.equal(decryptPrivate<{ url: string }>(stored, key).url, url);

		await assert.rejects(createAlertChannel(pool, projectAdmin, workspace, { preset: "slack", name: "No", url }, key), { code: "forbidden" });
		await assert.rejects(createAlertChannel(pool, viewer, project, { preset: "slack", name: "No", url }, key), { code: "forbidden" });
		await assert.rejects(createAlertChannel(pool, projectAdmin, project, { preset: "slack", name: "team ALERTS", url }, key), { code: "name_conflict" });
		for (const [preset, bad] of [
			["slack", "https://example.test/services/x"],
			["discord", "https://discord.com/channels/1/2"],
			["teams", "https://tenant.webhook.office.com/webhookb2/x"],
			["webhook", "ftp://example.test/x"],
			["webhook", "http://169.254.169.254/latest"],
			["webhook", "not a url"],
		])
			await assert.rejects(createAlertChannel(pool, projectAdmin, project, { preset, name: "Bad " + preset, url: bad }, key), (error: { status?: number }) => error.status === 400);

		const seen = await listAlertChannels(pool, projectAdmin, project);
		assert.deepEqual(
			seen.map((item) => [item.name, item.canManage, item.host]),
			[
				["Team alerts", true, "hooks.slack.com"],
				["Ops", false, null],
			],
		);
		assert.ok((await listAlertChannels(pool, viewer, project)).every((item) => !item.canManage && item.host === null && !item.rules.length));
		await assert.rejects(listAlertChannels(pool, viewer, workspace), { code: "forbidden" });
		assert.deepEqual(
			(await listAlertChannels(pool, owner, workspace)).map((item) => item.name),
			["Ops"],
		);

		const rule = await createNotificationRule(pool, projectAdmin, scope.project, {
			enabled: true,
			count: 2,
			windowSeconds: 60,
			alertChannelIds: [own.id, shared.id, own.id],
		});
		assert.deepEqual(rule.alertChannelIds, [own.id, shared.id]);
		await assert.rejects(
			createNotificationRule(pool, owner, workspace, {
				enabled: true,
				count: 1,
				windowSeconds: 60,
				alertChannelIds: [own.id],
			}),
			{ code: "channel_unavailable" },
		);
		assert.deepEqual((await listNotificationPreferences(pool, viewer, scope.project))[0].alertChannelIds, [own.id, shared.id]);
		assert.deepEqual((await updateNotificationRule(pool, projectAdmin, rule.id, 1, { count: 3 })).alertChannelIds, [own.id, shared.id], "other changes keep the channels");

		const replaced = await updateAlertChannel(pool, projectAdmin, own.id, { name: "Renamed", url: "https://hooks.slack.com/services/T1/B1/next" }, key);
		assert.equal(replaced.name, "Renamed");
		assert.equal(replaced.rules[0].scopeName, "Fixture");
		await assert.rejects(updateAlertChannel(pool, projectAdmin, own.id, { url: "https://example.test/" }, key), { code: "invalid_input" });
		await assert.rejects(updateAlertChannel(pool, projectAdmin, shared.id, { name: "Mine" }, key), { code: "forbidden" });
		await assert.rejects(removeAlertChannel(pool, projectAdmin, shared.id), { code: "forbidden" });
		assert.equal((await updateAlertChannel(pool, projectAdmin, own.id, { name: "renamed" }, key)).name, "renamed");

		const removed = await removeAlertChannel(pool, owner, shared.id);
		assert.deepEqual(
			removed.rules.map((item) => item.id),
			[rule.id],
		);
		const after = (await listNotificationRules(pool, projectAdmin, scope.project))[0];
		assert.deepEqual(after.alertChannelIds, [own.id]);
		assert.equal(after.version, 2, "removing a channel must not open a fresh incident");
		assert.equal((await db.query("SELECT encrypted_url FROM payloadbay.alert_channel WHERE id=$1", [shared.id])).rows[0].encrypted_url, null);
		await assert.rejects(removeAlertChannel(pool, owner, shared.id), { code: "not_found" });
		const audit = (await db.query("SELECT operation,redacted_diff FROM payloadbay.audit WHERE operation LIKE 'notification.channel_%' ORDER BY created_at")).rows;
		assert.deepEqual([...new Set(audit.map((row) => row.operation))].sort(), ["notification.channel_added", "notification.channel_removed", "notification.channel_updated"]);
		assert.ok(!/very-secret|hidden|services/.test(JSON.stringify(audit)));

		await db.query("INSERT INTO payloadbay.alert_channel(project_id,name,preset,encrypted_url,url_host,created_by) SELECT $1,'Filler '||n,'webhook','x','h','o' FROM generate_series(1,31) n", [scope.project]);
		await assert.rejects(createAlertChannel(pool, projectAdmin, project, { preset: "slack", name: "Too many", url }, key), { code: "channel_limit" });
	});
});

test("an alert reaches a shared channel once with the failure details and survives a retry", async () => {
	await authFixture(async (fixture) => {
		const { pool, db } = fixture;
		const scope = await seedScope(db);
		await people(db, scope);
		const config = fixtureConfig(fixture);
		let answer = { status: 503 };
		const target = await receiver(() => answer);
		try {
			const project = { type: "project" as const, id: scope.project };
			const channel = await createAlertChannel(pool, projectAdmin, project, { preset: "webhook", name: "Ops", url: target.url + "/ops" }, config.encryptionKey);
			const rule = await createNotificationRule(pool, projectAdmin, scope.project, {
				enabled: true,
				count: 2,
				windowSeconds: 900,
				recoveryPolicy: "window",
				severity: "critical",
				alertChannelIds: [channel.id],
			});
			for (const user of [projectAdmin, viewer]) await setNotificationSubscription(pool, user, rule.id, { enabled: true });
			await failedDelivery(db, scope, { script: true });
			assert.deepEqual(await evaluateFailureRules(pool), [], "a delivery failure that ends its run counts once");
			await failedDelivery(db, scope, { delivery: false, script: true });
			const [incident] = await evaluateFailureRules(pool);
			assert.equal(incident.subject, "Fixture: 1 delivery and 1 script run failed in 15 minutes");
			assert.equal(incident.redacted_data.observedCount, 2);
			assert.deepEqual(incident.redacted_data.destinations, ["Orders service"]);
			assert.equal(await queueIncidentNotifications(pool, incident.id, config.encryptionKey), 3, "two people by email and one shared channel");
			assert.equal(await queueIncidentNotifications(pool, incident.id, config.encryptionKey), 0);

			const load = async () => (await db.query("SELECT * FROM payloadbay.platform_job WHERE kind='alert_channel'")).rows[0];

			let job = await load();
			await platformJobTask(pool, config)({ jobId: job.id, generation: job.generation });
			job = await load();
			assert.equal(job.state, "queued");
			assert.equal(job.last_error, "The service answered with HTTP 503.");
			answer = { status: 200 };
			await platformJobTask(pool, config)({ jobId: job.id, generation: job.generation });
			assert.equal((await load()).state, "succeeded");
			assert.equal((await db.query("SELECT state FROM payloadbay.notification_dispatch WHERE user_id=$1", [sharedRecipient])).rows[0].state, "sent");
			const body = target.received.at(-1)!.body as {
				test: boolean;
				severity: string;
				failures: { routes: { id: string }[] };
				url: string;
			};
			assert.equal(body.test, false);
			assert.equal(body.severity, "critical");
			assert.equal(body.failures.routes[0].id, scope.endpoint);
			const events = new URL(body.url);
			const oldest = (await db.query("SELECT min(received_at) AS at FROM payloadbay.event")).rows[0].at.getTime();
			assert.ok(Number(events.searchParams.get("from")) <= oldest);

			const mail = (await db.query("SELECT * FROM payloadbay.platform_job WHERE kind='notification_mail' LIMIT 1")).rows[0];
			await platformJobTask(pool, config)({ jobId: mail.id, generation: mail.generation });
			const delivered = await mailFor(fixture.mailUrl, decryptPrivate<{ userId: string }>(mail.encrypted_payload, config.encryptionKey).userId + "@example.test", /^Fixture: 1 delivery and 1 script run failed/);
			assert.match(delivered.text, /Route: Fixture/);
			assert.match(delivered.text, /Destination: Orders service/);
			assert.match(delivered.text, /First failure: /);
		} finally {
			await target.close();
		}
	});
});

test("queued channel alerts stop when the URL is refused or the channel is removed", async () => {
	await authFixture(async (fixture) => {
		const { pool, db } = fixture;
		const scope = await seedScope(db);
		await people(db, scope);
		const config = fixtureConfig(fixture);
		const target = await receiver(() => ({ status: 410 }));
		try {
			const workspace = { type: "workspace" as const, id: scope.workspace };
			const refused = await createAlertChannel(pool, owner, workspace, { preset: "webhook", name: "Refused", url: target.url }, config.encryptionKey);
			const removed = await createAlertChannel(pool, owner, workspace, { preset: "webhook", name: "Removed", url: target.url }, config.encryptionKey);
			await createNotificationRule(pool, owner, workspace, {
				enabled: true,
				count: 1,
				windowSeconds: 900,
				alertChannelIds: [refused.id, removed.id],
			});
			await failedDelivery(db, scope);
			const [incident] = await evaluateFailureRules(pool);
			assert.equal(await queueIncidentNotifications(pool, incident.id, config.encryptionKey), 2);
			await removeAlertChannel(pool, owner, removed.id);
			for (const job of (await db.query("SELECT * FROM payloadbay.platform_job WHERE kind='alert_channel'")).rows) await platformJobTask(pool, config)({ jobId: job.id, generation: job.generation });
			const states = Object.fromEntries((await db.query("SELECT channel,state FROM payloadbay.notification_dispatch")).rows.map((row) => [row.channel, row.state]));
			assert.deepEqual(states, { [refused.id]: "failed", [removed.id]: "skipped" });
			assert.equal(target.received.length, 1);
		} finally {
			await target.close();
		}
	});
});

test("a held incident keeps describing its failures, and removing the rule resolves it", async () => {
	await authFixture(async ({ pool, db }) => {
		const scope = await seedScope(db);
		await people(db, scope);
		const rule = await createNotificationRule(pool, projectAdmin, scope.project, {
			enabled: true,
			count: 1,
			windowSeconds: 60,
			endpointId: scope.endpoint,
		});
		await setNotificationSubscription(pool, viewer, rule.id, { enabled: true });
		await failedDelivery(db, scope);
		const [opened] = await evaluateFailureRules(pool);
		await db.query("UPDATE payloadbay.delivery_attempt SET ended_at=clock_timestamp()-interval '2 hours'");
		const [held] = await evaluateFailureRules(pool);
		assert.equal(held.id, opened.id);
		assert.equal(held.subject, opened.subject);
		assert.deepEqual(held.redacted_data, opened.redacted_data);

		await assert.rejects(removeNotificationRule(pool, viewer, rule.id), { code: "forbidden" });
		assert.deepEqual(await removeNotificationRule(pool, projectAdmin, rule.id), { removed: true });
		assert.deepEqual(await listNotificationRules(pool, projectAdmin, scope.project), []);
		assert.deepEqual(await listNotificationPreferences(pool, viewer, scope.project), []);
		await assert.rejects(removeNotificationRule(pool, projectAdmin, rule.id), { code: "not_found" });
		await assert.rejects(updateNotificationRule(pool, projectAdmin, rule.id, 1, { enabled: true }), { code: "not_found" });
		await assert.rejects(setNotificationSubscription(pool, viewer, rule.id, { enabled: true }), { code: "not_found" });
		assert.deepEqual(await evaluateFailureRules(pool), []);
		const history = (await db.query("SELECT status FROM payloadbay.notification_incident")).rows;
		assert.deepEqual(history, [{ status: "resolved" }]);
		assert.equal((await db.query("SELECT endpoint_id FROM payloadbay.notification_rule")).rows[0].endpoint_id, null);
	});
});

test("archived projects stop alerting", async () => {
	await authFixture(async ({ pool, db }) => {
		const scope = await seedScope(db);
		await people(db, scope);
		await createNotificationRule(pool, projectAdmin, scope.project, { enabled: true, count: 1, windowSeconds: 60 });
		await failedDelivery(db, scope);
		assert.equal((await evaluateFailureRules(pool)).length, 1);
		await db.query("UPDATE payloadbay.project SET archived_at=clock_timestamp()");
		assert.deepEqual(await evaluateFailureRules(pool), []);
		assert.equal((await db.query("SELECT status FROM payloadbay.notification_incident")).rows[0].status, "resolved");
	});
});

test("a new project starts with one rule that emails its creator", async () => {
	await authFixture(async ({ pool, db }) => {
		const scope = await seedScope(db);
		await people(db, scope);
		const projects = await listResources(pool, owner, "project");
		assert.equal(projects[0].has_alert_rule, false, "existing projects stay unchanged");
		const created = await createResource(pool, owner, {
			type: "project",
			parentId: scope.workspace,
			name: "New",
			slug: "new",
		});
		const [rule, ...others] = await listNotificationPreferences(pool, owner, created.id);
		assert.equal(others.length, 0);
		assert.deepEqual(
			{
				count: rule.count,
				windowSeconds: rule.windowSeconds,
				enabled: rule.enabled,
				smtpEnabled: rule.smtpEnabled,
				endpointId: rule.endpointId,
			},
			{
				count: 5,
				windowSeconds: 900,
				enabled: true,
				smtpEnabled: true,
				endpointId: null,
			},
		);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.notification_rule")).rows[0].n, 1);
		assert.equal((await listResources(pool, owner, "project")).find((item) => item.id === created.id)!.has_alert_rule, true);
		assert.equal((await updateNotificationRule(pool, owner, rule.id, 1, { enabled: false, count: 2 })).enabled, false);
		await removeNotificationRule(pool, owner, rule.id);

		// An admitted principal without a user account still gets the project and its rule.
		await db.query('DELETE FROM auth."user" WHERE id=$1', ["fixture-owner"]);
		const nobody = await createResource(pool, owner, {
			type: "project",
			parentId: scope.workspace,
			name: "Service",
			slug: "service",
		});
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.notification_rule WHERE project_id=$1 AND enabled", [nobody.id])).rows[0].n, 1);
		assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.notification_subscription")).rows[0].n, 0);
	});
});

test("a test alert reports each channel, stays marked and changes no alert state", async () => {
	await authFixture(async (fixture) => {
		const { pool, db } = fixture;
		const scope = await seedScope(db);
		await people(db, scope);
		const config = fixtureConfig(fixture);
		let answer = { status: 200 };
		const target = await receiver(() => answer);
		try {
			const project = { type: "project" as const, id: scope.project };
			const channel = await createAlertChannel(pool, projectAdmin, project, { preset: "webhook", name: "Ops", url: target.url }, config.encryptionKey);
			const rule = await createNotificationRule(pool, projectAdmin, scope.project, { enabled: true, count: 4, windowSeconds: 600 });
			const draft = {
				count: 4,
				windowSeconds: 600,
				severity: "critical",
				channels: ["smtp"],
				alertChannelIds: [channel.id],
			};
			await assert.rejects(sendRuleTest(pool, viewer, project, draft, config), { code: "forbidden" });
			await assert.rejects(sendRuleTest(pool, projectAdmin, project, { ...draft, channels: [], alertChannelIds: [] }, config), { code: "no_channels" });
			await assert.rejects(sendRuleTest(pool, projectAdmin, project, { ...draft, ruleId: crypto.randomUUID() }, config), { code: "not_found" });
			await assert.rejects(sendRuleTest(pool, projectAdmin, project, { ...draft, endpointId: crypto.randomUUID() }, config), { code: "invalid_rule_scope" });
			await assert.rejects(sendRuleTest(pool, projectAdmin, project, { ...draft, alertChannelIds: [crypto.randomUUID()] }, config), { code: "channel_unavailable" });

			const { results } = await sendRuleTest(pool, projectAdmin, project, { ...draft, ruleId: rule.id, endpointId: scope.endpoint }, config);
			assert.deepEqual(results, [
				{
					channel: "smtp",
					name: "Email",
					status: "sent",
					message: null,
				},
				{
					channel: channel.id,
					name: "Ops",
					status: "sent",
					message: null,
				},
			]);
			const body = target.received[0].body as { test: boolean; subject: string; failures: { routes: { name: string }[] } };
			assert.equal(body.test, true);
			assert.equal(body.subject, "Test alert: Fixture: 4 deliveries failed in 10 minutes");
			assert.equal(body.failures.routes[0].name, "Fixture");
			assert.match((await mailFor(fixture.mailUrl, "project-admin@example.test", /^Test alert: Fixture/)).text, /Nothing failed/);

			answer = { status: 500 };
			assert.deepEqual(await sendChannelTest(pool, projectAdmin, channel.id, config), {
				channel: channel.id,
				name: "Ops",
				status: "failed",
				message: "The service answered with HTTP 500.",
			});
			const broken = { ...config, smtp: { ...config.smtp, port: 1 }, mail: { ...config.mail } };
			const mixed = await sendRuleTest(pool, projectAdmin, project, { ...draft, alertChannelIds: [], channels: ["smtp", crypto.randomUUID()] }, broken);
			assert.ok(mixed.results.every((result) => result.status === "failed" && result.message));
			assert.equal(mixed.results[1].message, "This module is turned off.");

			for (const table of ["notification_incident", "notification_dispatch", "platform_job", "delivery_attempt"]) assert.equal((await db.query(`SELECT count(*)::int AS n FROM payloadbay.${table}`)).rows[0].n, 0, table);
			assert.equal((await db.query("SELECT count(*)::int AS n FROM payloadbay.audit WHERE operation='notification.test_sent'")).rows[0].n, 3);

			await db.query(`UPDATE auth."user" SET "emailVerified"=false WHERE id='project-admin'`);
			assert.equal((await sendRuleTest(pool, projectAdmin, project, { ...draft, alertChannelIds: [] }, config)).results[0].message, "Verify your account email first.");
			await sendChannelTest(pool, projectAdmin, channel.id, config);
			await assert.rejects(sendChannelTest(pool, projectAdmin, channel.id, config), { code: "test_limit", status: 429 });
			await assert.rejects(sendChannelTest(pool, projectAdmin, crypto.randomUUID(), config), { code: "not_found" });
			await db.query("UPDATE payloadbay.auth_request_window SET window_started_at=clock_timestamp()-interval '2 minutes'");
			assert.equal((await sendChannelTest(pool, projectAdmin, channel.id, config)).status, "failed");

			const foreign = (await db.query("INSERT INTO payloadbay.alert_channel(workspace_id,name,preset,encrypted_url,url_host,created_by) VALUES($1,'Workspace','webhook',$2,'h','o') RETURNING id", [scope.workspace, encryptPrivate({ url: target.url }, config.encryptionKey)])).rows[0].id;
			await assert.rejects(sendChannelTest(pool, projectAdmin, foreign, config), { code: "forbidden" });
			answer = { status: 200 };
			assert.equal((await sendRuleTest(pool, owner, { type: "workspace", id: scope.workspace }, { ...draft, channels: [], alertChannelIds: [foreign] }, config)).results[0].status, "sent");
		} finally {
			await target.close();
		}
	});
});
