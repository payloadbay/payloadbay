# Webhook integration examples

These examples run in Payload Bay's bounded workerd ingress stage. In the route's
[flow](../flows.md), add a **Verify signature** step while the sender waits, pick the
provider, bind the named secret on the Secrets page, save and publish. The linked
templates are the same checks as scripts; use one as a **Script file** step when you
want to change the code itself. Use the route's receiving URL as the provider
callback. Secrets belong in secret bindings, never in source code.

When a provider issues a new signing secret, choose **Rotate value** on the secret. The chosen routes switch to the new value right away, and for the time you select, 1 hour or 24 hours, requests signed with the old value are accepted too. The templates below need no change for this. [Rotate a secret](../api.md#rotate-a-secret) describes the details and limits.

## Stripe

[Stripe template](../../packages/script-sdk/src/templates/stripe.ts) uses the
endpoint's `STRIPE_WEBHOOK_SECRET`, not an API key. It verifies the unmodified
request bytes with Web Crypto, supports multiple `v1` signatures during rotation,
ignores unknown signature metadata and requires a timestamp within five minutes.
Keep the server clock synchronized. A successful verification accepts the original
bytes and returns HTTP 200 after durable acceptance.

The implementation follows [Stripe's manual verification contract](https://docs.stripe.com/webhooks#verify-manually).
Provider retries and replay within the timestamp window can produce duplicates;
deduplicate using the Stripe event ID in your receiving application. The signing
secret used by Stripe CLI forwarding differs from a Dashboard endpoint secret.

## Twitch EventSub

[Twitch template](../../packages/script-sdk/src/templates/twitch.ts) uses
`TWITCH_WEBHOOK_SECRET`, the secret supplied when creating the subscription.
It authenticates the message ID, timestamp and original bytes before parsing a
challenge. Verified challenges return the exact challenge as plain text, without
starting a processing execution. Notifications and revocations are accepted as
original bytes with their message ID attached as metadata.

The template also works on a route that delivers to a target group, for example a
[Crane target](../crane/reference.md) on a developer machine: the challenge
is answered by Payload Bay, and only verified notifications reach the target. Add
`ctx.setTarget("name")` before `ctx.accept(...)` to pick the target yourself.

The template follows [Twitch's EventSub webhook contract](https://dev.twitch.tv/docs/eventsub/handling-webhook-events/).
Its freshness policy rejects messages older than ten minutes or more than one
minute in the future. Deduplicate notifications by message ID downstream.

## Generic forwarding

Use [generic HMAC ingress](../../packages/script-sdk/src/templates/hmac.ts), bind
`SIGNING_SECRET`, and have the producer send `x-payloadbay-signature` containing
the hexadecimal HMAC-SHA256 of the raw body. This generic protocol has no timestamp
or replay protection; choose provider-specific verification where available.
Choose the target group the route delivers to; the flow's Deliver step forwards the event.
The group forwards the accepted bytes with their content type and retries
non-success. It does not forward provider authentication headers automatically. Configure
receiver authentication separately rather than copying arbitrary request headers.

## Repeatable checks

Run `bun run test:file tests/executor/providers.test.ts` for the Stripe and Twitch
signature vectors in the real compiler/workerd executor. Generic HMAC tampering
is covered by `tests/integration/ingress.test.ts`; actual HTTP forwarding, response
history and retries are covered by `tests/integration/delivery.test.ts`.
These use synthetic credentials and local receivers. They do not certify a live
provider account, public TLS callback, or an unreleased image installation.

## Notification channels

To post alerts to Slack, Discord, Microsoft Teams or a webhook URL you need no code: add a channel next to the notification rules of a project or workspace, see [Failure alerts](alerts.md). The code modules below are for anything those channels cannot do.

Notification channels customize how failure alerts are delivered. Administrators manage them under Administration, Notification channels. Each channel is backed by a small code module (its Source tab); the channel type is Email or Webhook.

- The built-in Email channel is read-only. Fork it to customize alert content; email still uses the installation's SMTP transport, and recipients and credentials are controlled by the platform. An email channel's module returns `ctx.email(message)`.
- A Webhook channel is for a service such as Discord or a custom webhook. It uses `fetch` and returns `ctx.complete()`, `ctx.retry()` or `ctx.fail()`.
- Each user explicitly enables the published version they have reviewed. Publishing
  an update does not change anyone's subscription, and queued messages keep their
  pinned version.
- Sign-in codes and invitations always use trusted built-in email handling. Custom
  modules never receive those messages.
- "Preview" does not send anything. "Send test email" and "Send test to webhook" queue a
  real message with the active version: email goes to your own address, a Webhook channel
  contacts its configured endpoint. The result shows under Jobs and queues.
