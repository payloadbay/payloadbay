import { z } from "zod";

export const alertPresets = ["slack", "discord", "teams", "webhook"] as const;

export type AlertPreset = (typeof alertPresets)[number];

export const alertPresetLabels: Record<AlertPreset, string> = {
	slack: "Slack",
	discord: "Discord",
	teams: "Microsoft Teams",
	webhook: "Webhook",
};

const name = z.string().trim().min(1, "Enter a name").max(100, "Use at most 100 characters");
const url = z.string().trim().min(1, "Paste a webhook URL").max(2048, "The URL is too long");

export const alertChannelInput = z.object({ preset: z.enum(alertPresets), name, url }).strict();

export const alertChannelUpdateInput = z
	.object({ name: name.optional(), url: url.optional() })
	.strict()
	.refine((value) => value.name !== undefined || value.url !== undefined, "Provide a name or a URL");

const scope = z.object({ type: z.enum(["project", "workspace"]), id: z.uuid() }).strict();

export const alertChannelRule = z
	.object({
		id: z.uuid(),
		count: z.number().int(),
		windowSeconds: z.number().int(),
		scope,
		scopeName: z.string(),
	})
	.strict();

export const alertChannelOutput = z
	.object({
		id: z.uuid(),
		name: z.string(),
		preset: z.enum(alertPresets),
		scope,
		/** Whether you may rename, test and remove it. */
		canManage: z.boolean(),
		/** Host of the webhook URL. The URL itself is never returned. Null unless you manage the channel. */
		host: z.string().nullable(),
		/** Rules that post to it. Empty unless you manage the channel. */
		rules: z.array(alertChannelRule),
		createdAt: z.iso.datetime(),
	})
	.strict();

export type AlertChannel = z.infer<typeof alertChannelOutput>;

export type AlertChannelRule = z.infer<typeof alertChannelRule>;

/** Why a pasted URL does not fit the chosen service, or null when it does. Address rules are checked on the server as well. */
export function alertUrlProblem(preset: AlertPreset, value: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(value.trim());
	} catch {
		return "Paste the whole URL, starting with https://";
	}

	const host = parsed.hostname.toLowerCase();
	const standardPort = !parsed.port;
	if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return "Use an https:// URL without a user name or password";
	if (preset === "webhook") return null;
	if (parsed.protocol !== "https:") return "Use an https:// URL";
	if (preset === "slack" && !(standardPort && ["hooks.slack.com", "hooks.slack-gov.com"].includes(host) && parsed.pathname.startsWith("/services/"))) return "Paste a Slack incoming webhook URL, starting with https://hooks.slack.com/services/";
	if (preset === "discord" && !(standardPort && /^(?:(?:ptb|canary)\.)?discord(?:app)?\.com$/.test(host) && /^\/api\/(?:v\d+\/)?webhooks\/\d+\/[^/]+$/.test(parsed.pathname))) return "Paste a Discord webhook URL, starting with https://discord.com/api/webhooks/";
	if (preset === "teams" && (host === "outlook.office.com" || host === "outlook.office365.com" || host.endsWith(".webhook.office.com"))) return "Microsoft has retired this kind of URL. Create a webhook with the Workflows app in Teams and paste its URL";

	return null;
}
