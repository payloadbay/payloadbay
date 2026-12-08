# Runner as a forwarding target

A [target group](../api.md#forwarding-to-healthy-targets) can contain Runner
targets next to plain HTTP targets. A Runner target delivers events to a private
receiver (a localhost or LAN application) through the outbound-only
[Runner](README.md), so the application needs no public port, tunnel or health
endpoint. Core issue
[#30](https://github.com/payloadbay/payloadbay/issues/30) tracks this feature; the
Runner itself is unreleased.

## Set up

In the dashboard, open **Delivery targets** in the project, add a target to a group
and choose "Application on a private computer". The token is shown once with a copy
button; use the key button on the target to replace or revoke it later. The target
shows Connected while its Runner polls. The API steps are:

1. Create a target group and a forwarding route as usual.
2. Add a target with `"kind": "runner"`:

   ```http
   POST /api/v1/target-groups/{groupId}/targets
   {"kind": "runner", "name": "laptop", "position": 1}
   ```

   A Runner target has no `deliveryUrl` or `healthUrl`: the local address belongs to
   the Runner's operator and the server never sends one.

3. Create its credential with `POST /api/v1/targets/{targetId}/runner`. The
   `pabr_...` token is returned once and only its hash is stored. Posting again
   rotates it and revokes the previous token; `DELETE` revokes it. To serve several
   targets from one Runner, see [One Runner for several targets](#one-runner-for-several-targets). The caller needs
   `destinations.configure` and `payload.read`, and those permissions of the
   credential's creator, including any API-key restriction, are checked again on
   every claim and acknowledgement.
4. Start the Runner with the token, the Core origin and the local target URL. See
   the [Runner guide](README.md).

## One Runner for several targets

One Runner process with one token can serve several Runner targets of a project,
for example a container that receives Creem, Stripe and Twitch EventSub webhooks on
different routes. Each target gets a **Runner key**, and the Runner maps each key to
a local route from its own environment. Core still never sends or stores a local
address: a claimed delivery names its key, never a URL.

1. Give each Runner target a key: `runnerKey` on `POST
/api/v1/target-groups/{groupId}/targets` or `PATCH /api/v1/targets/{targetId}`
   (dashboard: Edit target, "Runner key"). A key is 1 to 64 characters of `a-z`,
   `0-9`, `-` and `_`, and unique within the project (`409 runner_key_conflict`).
   `null` removes it.
2. Create one credential for the targets:

   ```http
   POST /api/v1/projects/{projectId}/runner-credentials
   {"targetIds": ["<creem target>", "<stripe target>", "<eventsub target>"]}
   ```

   The response has `id`, `projectId`, `createdAt`, `targets` (each with `id`,
   `name` and `runnerKey`) and the `pabr_...` `token`, shown once. In the dashboard,
   use **Share one Runner** on the destinations page.

3. Start one Runner with a route per key:

   ```sh
   PAYLOADBAY_RUNNER_BASE_URL=http://app:3000
   PAYLOADBAY_RUNNER_TARGET_CREEM=/payment/creem/webhook
   PAYLOADBAY_RUNNER_TARGET_STRIPE=/payment/stripe/webhook
   PAYLOADBAY_RUNNER_TARGET_EVENTSUB=/twitch/eventsub
   ```

   See the [Runner guide](README.md#several-targets) for the variables.

Manage the credential without a new token:

| Request                                                                              | Effect                                                                                                      |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/projects/{projectId}/runner-credentials`                                | The project's active credentials and the targets each serves. Tokens are never returned again.              |
| `POST /api/v1/runner-credentials/{credentialId}/targets` with `{"targetIds": [...]}` | Bind more targets. The Runner only needs the new key variables.                                             |
| `DELETE /api/v1/runner-credentials/{credentialId}/targets/{targetId}`                | Unbind one target. The last target cannot be removed (`409 runner_credential_last_target`); revoke instead. |
| `DELETE /api/v1/runner-credentials/{credentialId}`                                   | Revoke the token: every key stops at the next claim.                                                        |

All of these work with an API token, so a deployment can be provisioned by a script.
They need `destinations.configure` and `payload.read` on the project.

Rules:

- A credential belongs to one project and binds only that project's Runner targets.
  A target in another project is reported as `404`, like a missing one.
- A target has at most one active credential (`409 runner_target_bound`). Unbind it
  from its current credential first.
- A credential that serves more than one target needs a key on every target
  (`409 runner_key_required`), and a key cannot be removed while the target shares a
  credential.
- At most 64 targets per credential.
- `POST /api/v1/targets/{targetId}/runner` still issues a single-target credential.
  For a target that shared a credential, it takes that target out of the shared one
  and the others keep working; `DELETE` on the same path does the same without a new
  token. A credential that served only that target is revoked.

**Claims per key.** The Runner names the keys it serves in each claim, and Core
hands out only deliveries for bound targets with those keys. Presence is refreshed
only for the targets a claim names, so a key the Runner leaves out (for example
because its local health check fails) turns its target unhealthy and failover
applies before a delivery is attempted. The Runner runs one claim loop per key, so
a slow or failing route holds up only its own target.

### Docker Compose example

```yaml
services:
  app:
    image: example/app
    # Receives /payment/creem/webhook, /payment/stripe/webhook and /twitch/eventsub.
  runner:
    image: node:22-alpine
    working_dir: /runner
    command: ["node", "src/cli.mjs"]
    volumes:
      - ./runner:/runner:ro
    environment:
      PAYLOADBAY_URL: https://payloadbay.example.test
      PAYLOADBAY_RUNNER_TOKEN: ${PAYLOADBAY_RUNNER_TOKEN}
      PAYLOADBAY_RUNNER_BASE_URL: http://app:3000
      PAYLOADBAY_RUNNER_TARGET_CREEM: /payment/creem/webhook
      PAYLOADBAY_RUNNER_TARGET_STRIPE: /payment/stripe/webhook
      PAYLOADBAY_RUNNER_TARGET_EVENTSUB: /twitch/eventsub
      PAYLOADBAY_RUNNER_HEALTH_STRIPE: http://app:3000/health
```

## Health

A Runner target is healthy while its Runner is connected. Polling is the
connection: every authenticated claim (including the idle ones that return `204`)
and every acknowledgement counts. The target is healthy when

- its Runner polled within the last 20 seconds, or holds a delivery lease that has
  not yet been acknowledged or expired, and
- it is not on hold after a failed delivery (see below).

It is unhealthy before the first poll, after the Runner stops, and during a hold.
The HTTP prober never touches a Runner target, and no health URL exists to probe.
`GET` responses show the current state without waiting for any background job:

| `runner.state` | Meaning |
| --- | --- |
| `never_connected` | No Runner has used the credential yet. |
| `connected` | Healthy. |
| `disconnected` | The Runner has not polled within 20 seconds. |
| `delivery_failed` | The Runner is connected but the last delivery failed; the target is held out of rotation for `healthIntervalSeconds` (default 15). |

`health.healthy`, `health.lastCheckedAt` (the last poll), `health.lastError` and
`health.consecutiveFailures` are filled for both kinds, so a client can render all
targets the same way. The agent defaults to a 2-second poll interval and rejects
anything above 10 seconds, so it always stays inside the 20-second window.

## Delivery

Selection is unchanged: the first healthy enabled target by `position` receives
the event, so a group can mix kinds, for example a developer laptop first and a
shared preview second. A disconnected Runner is skipped and the next healthy
target is used. When no target is healthy the event waits in the queue without
spending its attempt limit, and is delivered once a Runner (or an HTTP target)
becomes healthy, within the group's `maxWaitSeconds`.

For a Runner target the stored request is encrypted with the instance encryption
key, queued, and delivered on the Runner's next claim. The headers and the bytes
of the body are the same as for an HTTP target: the provider's headers and
signature unchanged, hop-by-hop headers dropped, plus `x-payloadbay-event-id`,
`x-payloadbay-attempt` and the delivery identity header. The Runner sends the
request to its fixed local URL, never following redirects, and reports back at
most 64 KiB of the response.

**Lease.** A claim takes a lease on one delivery. The lease expires with the
target's `deliveryTimeoutMs` (default 15 seconds, at least 1 second must remain
for a claim). A Runner acknowledges with the lease token; an acknowledgement that
is late, replayed, for a target the credential is not bound to or after revocation is rejected with
`stale_delivery` and changes nothing.

**Outcome.** The Runner's report is classified exactly like an HTTP response:

| Outcome | Result |
| --- | --- |
| `2xx` | The event succeeds. A held target rejoins rotation. |
| `3xx`, `408`, `425`, `429`, `5xx` | The target is held out of rotation and the next healthy target is tried. |
| Other `4xx` | The application refused the event: it fails as `target_rejected_<status>` and no other target is tried. |
| The Runner could not reach its local receiver (`runner_local_delivery_failed`) | As a failed delivery: held, next target. |
| No Runner took the delivery before the timeout (`runner_unclaimed`) | As a failed delivery. |
| The Runner took the lease and never reported, for example it was killed or lost its network (`runner_lease_expired`) | As a failed delivery. The expired lease cannot be used again. |

A failed delivery holds the target for its `healthIntervalSeconds`, even if the
Runner keeps polling, so a Runner whose local receiver is down does not receive
every event only to fail it. The hold ends by itself and after any successful
delivery.

**Redelivery and duplicates.** Delivery is at least once. A Runner that dropped
mid-lease may have already invoked the receiver, so the event can arrive again,
from this target after it reconnects or from the next one. The delivery identity
header (`x-payloadbay-delivery-id`) is the same on every attempt of one execution,
so the receiver can deduplicate on it. For a Runner target it is a 64-character
hexadecimal digest derived from the execution, not the execution identifier an HTTP
target receives; it is stable per execution for a given target kind. An explicit
replay is a new execution with a new key.

## Prefer the Runner when it is connected

A group tries its targets in `position` order, and a Runner target is healthy only
while its Runner is connected. Putting the Runner target first therefore already
means "deliver to the Runner when it is connected, otherwise to the next healthy
target". To state it independent of positions, give the group the default action
`{ "type": "first_healthy", "preferKind": "runner" }` (dashboard: Edit routing,
"When no rule matches", Try first: Runner targets, when connected), or use that action
in a rule, for example for events with a particular header.

To receive only a **copy** of the traffic that production already receives, use a
`primary_copy` action with the production target as `primary` and the Runner target
in `copies`. The copy has its own deliveries and retries, and a disconnected or
failing Runner never changes whether the event counts as delivered. See
[Routing rules](../api.md#routing-rules).

## Attempts

Every delivery attempt is recorded with its target. `GET /api/v1/events/{eventId}`
and the event list return `target_id`, `target_name` and `target_kind` (`http` or
`runner`) for each attempt, and the event inspector shows the target name followed by "(Runner)" for Runner attempts (HTTP targets show the name alone). Failed
attempts show the reason above in `network_error`.

## Limits

- At most one active Runner credential per target. One Runner may serve several
  targets (see above); several Runners with the same credential share its claims,
  but load balancing beyond that is not a goal. Fan-out to several targets, copies, conditional
  routing and a random healthy target are group settings; see
  [Routing rules](../api.md#routing-rules).
- Request and response bodies for Runner targets are bounded by the Runner
  protocol (the stored request up to the ingress limit, the reported response up to
  64 KiB).
- Runner targets are created in the dashboard under **Delivery targets** or through
  the API.
