# Failure alerts

Notification rules tell you when deliveries keep failing, by email or in Slack, Discord, Microsoft Teams or any service that accepts a webhook.

## The rule every project starts with

A new project has one rule: it alerts when 5 deliveries fail within 15 minutes, at most once every 30 minutes, and emails the person who created the project. It is an ordinary rule. Open **Notification rules** in the project to edit, pause or remove it. Projects that existed before this rule was introduced keep the rules they had.

If the installation cannot send email, the project and its rule are still created. Alerts then show in the inbox and in the channels you add.

A rule counts every failed delivery once, however often it was retried. A script run that fails before it delivers anything counts as well.

## Add a channel

Owners and admins of a project or workspace add channels on its **Notification rules** page, under **Channels**, or with **Add channel** while editing a rule. Choose the service, give the channel a name and paste the webhook URL. A channel of a workspace can be used by the rules of that workspace and of all its projects.

| Service         | Where the URL comes from                                                                                                                                                |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slack           | In your Slack app, open **Incoming Webhooks** and add one for the channel. It starts with `https://hooks.slack.com/services/`.                                          |
| Discord         | In the channel settings, open **Integrations**, then **Webhooks**, and copy the URL.                                                                                    |
| Microsoft Teams | In Teams, open **Workflows** and create a webhook for the channel. URLs of the retired Office 365 connectors (`webhook.office.com`) no longer work and are not accepted. |
| Webhook         | Any HTTP or HTTPS address that accepts a JSON `POST`.                                                                                                                   |

The URL is stored encrypted and is not shown again. Use **Replace URL** in the channel's menu when the service gives you a new one.

A channel gets one message per alert. Email stays personal: each person chooses it for themselves, in the rule or under their notification settings.

## What an alert says

The subject names the project, how many deliveries failed and in what time, for example "Payments: 5 deliveries failed in 15 minutes". The text names the route, the destination and the time of the first failure, and links to the events that need attention in that time range. Alerts never contain payloads, headers or secrets.

## Send a test alert

Choose **Send test alert** in the menu of a rule or a channel, or in the rule dialog before you save. The sample starts with "Test alert" and goes through every chosen channel; the result shows for each one, with the reason when it failed. Email goes only to you. A test does not count as a failure and opens no alert. You can send 5 tests a minute.

## Remove a channel

Removing a channel first shows the rules that use it. Those rules stay on and keep alerting the inbox, email and their other channels; they only stop posting to the removed one.

## Webhook format

The **Webhook** service sends this JSON. Answer with any 2xx status. A timeout, 408, 429 or 5xx is tried again, up to 5 times; any other answer is final. Redirects are not followed.

```json
{
	"type": "delivery.failure_threshold",
	"test": false,
	"severity": "warning",
	"subject": "Payments: 5 deliveries failed in 15 minutes",
	"text": "Route: Stripe\nDestination: Orders service\nFirst failure: 15 Dec 2026, 10:03 UTC",
	"url": "https://payloadbay.example.com/projects/22222222-2222-4222-8222-222222222222/events?tab=attention",
	"scope": { "type": "project", "id": "22222222-2222-4222-8222-222222222222", "name": "Payments" },
	"ruleId": "33333333-3333-4333-8333-333333333333",
	"failures": {
		"count": 5,
		"deliveries": 5,
		"scriptRuns": 0,
		"windowSeconds": 900,
		"firstFailureAt": "2026-12-15T10:03:00.000Z",
		"routes": [{ "id": "11111111-1111-4111-8111-111111111111", "name": "Stripe" }],
		"destinations": ["Orders service"]
	}
}
```

`failures` lists at most three routes and destinations, those with the most failures first. `test` is true for a test alert, and `ruleId` is null when the test was sent from a channel or an unsaved rule.
