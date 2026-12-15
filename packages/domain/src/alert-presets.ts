import type { AlertPreset } from "../../contracts/src/alert-channels.ts";
import type { AlertNotice } from "./alert-message.ts";
import { deliveryErrorCode, isBlockedTarget, logBlockedTarget, targetFetch, type TargetFetchOptions } from "./target-fetch.ts";

const slackText = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Names chosen by users must not turn into links, mentions or formatting. */
const markdownText = (value: string) => value.replace(/[\\*_~`|[\]()<>]/g, (match) => "\\" + match);

const discordColors = { info: 0x6b7280, warning: 0xd97706, critical: 0xdc2626 } as const;

/** Slack incoming webhook: `text` for notifications, blocks for the message. */
function slack({ message }: AlertNotice) {
	const body = message.paragraphs.map(slackText).join("\n");
	const link = message.action ? `<${slackText(message.action.url)}|${slackText(message.action.label)}>` : "";

	return {
		text: slackText(message.subject),
		blocks: [
			{ type: "section", text: { type: "mrkdwn", text: `*${slackText(message.title)}*` } },
			{ type: "section", text: { type: "mrkdwn", text: [body, link].filter(Boolean).join("\n").slice(0, 3000) } },
		],
	};
}

/** Discord webhook: one embed, with every mention switched off. */
function discord({ message, severity }: AlertNotice) {
	return {
		allowed_mentions: { parse: [] },
		embeds: [
			{
				title: markdownText(message.title).slice(0, 256),
				description: [message.paragraphs.map(markdownText).join("\n").slice(0, 3000), ...(message.action ? [`[${message.action.label}](${message.action.url})`] : [])].join("\n"),
				color: discordColors[severity],
				...(message.action ? { url: message.action.url } : {}),
			},
		],
	};
}

/** Teams webhook from the Workflows app: an adaptive card in a message envelope. */
function teams({ message }: AlertNotice) {
	const text = (value: string, style: Record<string, unknown> = {}) => ({
		type: "TextBlock",
		text: markdownText(value),
		wrap: true,
		...style,
	});

	return {
		type: "message",
		attachments: [
			{
				contentType: "application/vnd.microsoft.card.adaptive",
				contentUrl: null,
				content: {
					$schema: "http://adaptivecards.io/schemas/adaptive-card.json",
					type: "AdaptiveCard",
					version: "1.2",
					body: [text(message.title, { weight: "Bolder", size: "Medium" }), ...message.paragraphs.map((paragraph) => text(paragraph, { spacing: "Small" }))],
					...(message.action ? { actions: [{ type: "Action.OpenUrl", title: message.action.label, url: message.action.url }] } : {}),
				},
			},
		],
	};
}

/** Generic webhook: the alert as data, documented in docs/integrations/alerts.md. */
function webhook({ test, severity, scope, ruleId, details, message }: AlertNotice) {
	return {
		type: "delivery.failure_threshold",
		test,
		severity,
		subject: message.subject,
		text: message.paragraphs.join("\n"),
		url: message.action?.url ?? null,
		scope,
		ruleId,
		failures: details
			? {
					count: details.observedCount,
					deliveries: details.deliveries,
					scriptRuns: details.scriptRuns,
					windowSeconds: details.windowSeconds,
					firstFailureAt: details.firstFailureAt,
					routes: details.routes,
					destinations: details.destinations,
				}
			: null,
	};
}

const payloads: Record<AlertPreset, (notice: AlertNotice) => Record<string, unknown>> = {
	slack,
	discord,
	teams,
	webhook,
};

export function alertPayload(preset: AlertPreset, notice: AlertNotice) {
	return payloads[preset](notice);
}

export type AlertSendResult =
	| { sent: true }
	| {
			sent: false;
			retryable: boolean;
			retryAfterMs?: number;
			message: string;
	  };

function retryAfter(value: string | null) {
	const seconds = Number(value);

	return value && Number.isFinite(seconds) && seconds >= 0 ? Math.min(600000, Math.ceil(seconds * 1000)) : undefined;
}

/**
 * Posts one alert through the guarded outgoing request path. The service's answer body is dropped, and messages name only
 * the HTTP status: neither the URL nor its content may reach logs or users.
 */
export async function sendAlert(preset: AlertPreset, url: string, notice: AlertNotice, options: TargetFetchOptions & { timeoutMs?: number } = {}): Promise<AlertSendResult> {
	try {
		const response = await targetFetch(
			url,
			{
				method: "POST",
				headers: { "content-type": "application/json", "user-agent": "PayloadBay" },
				body: Buffer.from(JSON.stringify(alertPayload(preset, notice))),
				signal: AbortSignal.timeout(options.timeoutMs ?? 10000),
			},
			options,
		);
		await response.body?.cancel().catch(() => undefined);
		if (response.status >= 200 && response.status < 300) return { sent: true };
		const limited = response.status === 429;

		return {
			sent: false,
			retryable: limited || response.status === 408 || response.status >= 500,
			...(limited ? { retryAfterMs: retryAfter(response.headers.get("retry-after")) } : {}),
			message: [401, 403, 404, 410].includes(response.status) ? `The service refused the URL (HTTP ${response.status}). Create a new webhook and replace the URL.` : limited ? "The service is limiting messages (HTTP 429). Try again later." : `The service answered with HTTP ${response.status}.`,
		};
	} catch (error) {
		if (isBlockedTarget(error)) logBlockedTarget(url);

		return { sent: false, retryable: !isBlockedTarget(error), message: deliveryErrorCode(error) === "delivery_timeout" ? "The service didn't answer in time." : "The service couldn't be reached." };
	}
}
