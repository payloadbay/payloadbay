import { expect, test } from "bun:test";
import { alertUrlProblem, type AlertPreset } from "../../packages/contracts/src/alert-channels.ts";
import { alertHeadline, alertSpan } from "../../packages/contracts/src/alerts.ts";

test("alert channel URLs are checked for the service they belong to", () => {
	const accepted: [AlertPreset, string][] = [
		["slack", "https://hooks.slack.com/services/T0/B0/fixture"],
		["slack", "  https://hooks.slack-gov.com/services/T0/B0/fixture  "],
		["discord", "https://discord.com/api/webhooks/123/fixture"],
		["discord", "https://canary.discord.com/api/v10/webhooks/123/fixture"],
		["teams", "https://fixture.westeurope.logic.azure.com:443/workflows/1/triggers/manual/paths/invoke?sig=fixture"],
		["webhook", "http://alerts.example.test:8080/in"],
	];
	for (const [preset, url] of accepted) expect(alertUrlProblem(preset, url), `${preset} ${url}`).toBeNull();
	const refused: [AlertPreset, string, RegExp][] = [
		["webhook", "alerts.example.test", /whole URL/],
		["webhook", "ftp://alerts.example.test/in", /https/],
		["webhook", "https://user:fixture@alerts.example.test/in", /user name/],
		["slack", "http://hooks.slack.com/services/T0/B0/fixture", /https/],
		["slack", "https://hooks.slack.com.example.test/services/T0/B0/fixture", /Slack/],
		["slack", "https://hooks.slack.com:8443/services/T0/B0/fixture", /Slack/],
		["discord", "https://discord.com/channels/1/2", /Discord/],
		["discord", "https://evildiscord.com/api/webhooks/123/fixture", /Discord/],
		["teams", "https://fixture.webhook.office.com/webhookb2/1", /retired/],
		["teams", "https://outlook.office.com/webhook/1", /retired/],
	];
	for (const [preset, url, problem] of refused) expect(alertUrlProblem(preset, url) ?? "", `${preset} ${url}`).toMatch(problem);
});

test("alert headlines name what failed and in what time", () => {
	const headline = (deliveries: number, scriptRuns: number, windowSeconds: number) =>
		alertHeadline({
			observedCount: deliveries + scriptRuns,
			deliveries,
			scriptRuns,
			windowSeconds,
		});

	expect(headline(1, 0, 60)).toBe("1 delivery failed in 1 minute");
	expect(headline(1200, 0, 900)).toBe("1,200 deliveries failed in 15 minutes");
	expect(headline(0, 1, 3600)).toBe("1 script run failed in 1 hour");
	expect(headline(2, 1, 172800)).toBe("2 deliveries and 1 script run failed in 2 days");
	expect(alertSpan(90)).toBe("90 seconds");
});
