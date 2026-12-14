# Crane as a forwarding target

A [target group](../api.md#forwarding-to-healthy-targets) can contain Crane
targets next to plain HTTP targets. A Crane target delivers events to a private
receiver (a localhost or LAN application) through the outbound-only
[Crane](README.md), so the application needs no public port, tunnel or health
endpoint.

## Set up

In the dashboard, open **Destinations** in the project, add a target to a destination (the API calls it a target group) and choose "Crane". Set its **Local URL**, the address the Crane sends to as the
Crane's host sees it, for example `http://localhost:3000/webhooks` on a laptop or
`http://app:3000/payment/stripe` inside a compose network. The token is shown once
with a copy button; use the key button on the target to replace or revoke it later.
The target shows Connected while its Crane is connected. The API steps are:

1. Create a target group and a forwarding route as usual.
2. Add a target with `"kind": "crane"`:

   ```http
   POST /api/v1/target-groups/{groupId}/targets
   {"kind": "crane", "name": "laptop", "position": 1, "deliveryUrl": "http://localhost:3000/webhooks"}
   ```

   `deliveryUrl` is the local URL: any `http` or `https` URL without credentials,
   private and container hostnames included, because only the Crane's host has to
   reach it. `PAYLOADBAY_ALLOW_PRIVATE_TARGETS` is not needed. Only cloud metadata,
   link-local, multicast and reserved addresses are refused. Core sends the URL with
   each request, so changing it applies to the next request without touching the
   Crane. Without one, the Crane uses its own `PAYLOADBAY_CRANE_TARGET`. A Crane
   target has no `healthUrl`.

3. Create its credential with `POST /api/v1/targets/{targetId}/crane`. The
   `pabc_...` token is returned once and only its hash is stored. Posting again
   rotates it and revokes the previous token; `DELETE` revokes it. To serve several
   targets from one Crane, see [One Crane for several targets](#one-crane-for-several-targets). The caller needs
   `destinations.configure` and `payload.read`, and those permissions of the
   credential's creator, including any API-key restriction, are checked again on
   every heartbeat and acknowledgement.
4. Start the Crane with the token and the Core origin. See the
   [Crane guide](README.md).

## One Crane for several targets

One Crane process with one token can serve several Crane targets of a project,
for example a container next to an application that receives Creem, Stripe and
Twitch EventSub webhooks on different routes. Each target names its own local URL,
so the Crane needs no per-route setting: adding a route or moving it happens in
the dashboard only.

1. Give each Crane target its local URL, for example
   `http://app:3000/payment/creem/webhook`, `http://app:3000/payment/stripe/webhook`
   and `http://app:3000/twitch/eventsub`.
2. Create one credential for the targets:

   ```http
   POST /api/v1/projects/{projectId}/crane-credentials
   {"targetIds": ["<creem target>", "<stripe target>", "<eventsub target>"]}
   ```

   The response has `id`, `projectId`, `createdAt`, `targets` (each with `id`,
   `name` and `deliveryUrl`) and the `pabc_...` `token`, shown once. In the
   dashboard, use **Share one Crane** on the destinations page.

3. Start one Crane with that token. It needs no target variables.

Manage the credential without a new token:

| Request                                                                             | Effect                                                                                                     |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/projects/{projectId}/crane-credentials`                                | The project's active credentials and the targets each serves. Tokens are never returned again.             |
| `POST /api/v1/crane-credentials/{credentialId}/targets` with `{"targetIds": [...]}` | Bind more targets. The running Crane picks them up at its next heartbeat.                                  |
| `DELETE /api/v1/crane-credentials/{credentialId}/targets/{targetId}`                | Unbind one target. The last target cannot be removed (`409 crane_credential_last_target`); revoke instead. |
| `DELETE /api/v1/crane-credentials/{credentialId}`                                   | Revoke the token: the tunnel closes at its next heartbeat and every target stops.                          |

All of these work with an API token, so a deployment can be provisioned by a script.
They need `destinations.configure` and `payload.read` on the project.

Rules:

- A credential belongs to one project and binds only that project's Crane targets.
  A target in another project is reported as `404`, like a missing one.
- A target has at most one active credential (`409 crane_target_bound`). Unbind it
  from its current credential first.
- A credential that serves more than one target needs a local URL on every target
  (`409 crane_url_required`), and the URL cannot be removed while the target shares
  a credential.
- At most 64 targets per credential.
- `POST /api/v1/targets/{targetId}/crane` still issues a single-target credential.
  For a target that shared a credential, it takes that target out of the shared one
  and the others keep working; `DELETE` on the same path does the same without a new
  token. A credential that served only that target is revoked.

**One tunnel.** The tunnel of a shared credential carries the requests of all its
targets, each with its own `url`, and every heartbeat refreshes the presence of all
of them. The Crane delivers each request in parallel, so a slow receiver does not
hold up the other targets, and the limit of 256 unacknowledged requests covers all
targets of the credential together. A target whose receiver fails is held out of
rotation on its own, as below.

### Docker Compose example

```yaml
services:
  app:
    image: example/app
    # Receives /payment/creem/webhook, /payment/stripe/webhook and /twitch/eventsub.
  crane:
    image: ghcr.io/payloadbay/crane
    environment:
      PAYLOADBAY_URL: https://payloadbay.example.test
      PAYLOADBAY_CRANE_TOKEN: ${PAYLOADBAY_CRANE_TOKEN}
      # Optional: only these origins may be named by a target's local URL.
      PAYLOADBAY_CRANE_ALLOW: http://app:3000
```

### Who decides where a delivery goes

Whoever may edit Crane targets (`destinations.configure`) picks the local URL, so
they choose what the Crane calls within what its host can reach. That permission
can already send events to any public address with an HTTP target. What is new is
the inward direction, and it is bounded:

- Only the status of a Crane target's response is kept; the Crane reports no
  body for a local URL from Core, and Core stores none. A target URL cannot be used
  to read a private service through the event inspector.
- Core does not save a local URL that names a cloud metadata address. The Crane
  refuses these addresses too (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`), also
  when a hostname resolves to one, and never follows redirects.
- `PAYLOADBAY_CRANE_ALLOW` on the Crane's host limits the origins a target may name.
- Every target change is recorded in the audit log as `target.updated`.

## Health

A Crane target is healthy while its Crane is connected. The open tunnel is the connection: opening it, every heartbeat on it and every acknowledgement counts. The target is healthy when

- its Crane was seen within the last 15 seconds, or holds a delivery lease that has not yet been acknowledged or expired, and
- it is not on hold after a failed delivery (see below).

It is unhealthy before the first connection, after the Crane stops, and during a hold. The HTTP prober never touches a Crane target, and no health URL exists to probe.
`GET` responses show the current state without waiting for any background job:

| `crane.state`     | Meaning                                                                                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `never_connected` | No Crane has used the credential yet.                                                                                             |
| `connected`       | Healthy.                                                                                                                          |
| `disconnected`    | The Crane has not been seen within 15 seconds.                                                                                    |
| `delivery_failed` | The Crane is connected but the last delivery failed; the target is held out of rotation for `healthIntervalSeconds` (default 15). |

`health.healthy`, `health.lastCheckedAt` (the last heartbeat), `health.lastError` and `health.consecutiveFailures` are filled for both kinds, so a client can render all targets the same way. Core sends a heartbeat every 5 seconds, so a connected Crane always stays inside the 15-second window.

## Delivery

Selection is unchanged: the first healthy enabled target by `position` receives
the event, so a group can mix kinds, for example a developer laptop first and a
shared preview second. A disconnected Crane is skipped and the next healthy
target is used. When no target is healthy the event waits in the queue without
spending its attempt limit, and is delivered once a Crane (or an HTTP target)
becomes healthy, within the group's `maxWaitSeconds`.

For a Crane target the stored request is encrypted with the instance encryption key, queued, and pushed down the Crane's tunnel at once. The headers and the bytes
of the body are the same as for an HTTP target: the provider's headers and
signature unchanged, hop-by-hop headers dropped, plus `x-payloadbay-event-id`,
`x-payloadbay-attempt` and the delivery identity header. The Crane sends the
request to the target's local URL (or its own `PAYLOADBAY_CRANE_TARGET`), never
following redirects, and only the response status is kept.

**Lease.** Pushing a delivery takes a lease on it. The lease expires with the target's `deliveryTimeoutMs` (default 15 seconds, at least 1 second must remain for a push). A Crane acknowledges with the lease token; an acknowledgement that
is late, replayed, for a target the credential is not bound to or after revocation is rejected with
`stale_delivery` and changes nothing.

**Outcome.** The Crane's report is classified exactly like an HTTP response:

| Outcome                                                                                                            | Result                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `2xx`                                                                                                              | The event succeeds. A held target rejoins rotation.                                                     |
| `3xx`, `408`, `425`, `429`, `5xx`                                                                                  | The target is held out of rotation and the next healthy target is tried.                                |
| Other `4xx`                                                                                                        | The application refused the event: it fails as `target_rejected_<status>` and no other target is tried. |
| The Crane could not reach its local receiver (`crane_local_delivery_failed`)                                       | As a failed delivery: held, next target.                                                                |
| No Crane took the delivery before the timeout (`crane_unclaimed`)                                                  | As a failed delivery.                                                                                   |
| The Crane took the lease and never reported, for example it was killed or lost its network (`crane_lease_expired`) | As a failed delivery. The expired lease cannot be used again.                                           |

A failed delivery holds the target for its `healthIntervalSeconds`, even if the
Crane stays connected, so a Crane whose local receiver is down does not receive
every event only to fail it. The hold ends by itself and after any successful
delivery.

**Redelivery and duplicates.** Delivery is at least once. A Crane that dropped
mid-lease may have already invoked the receiver, so the event can arrive again,
from this target after it reconnects or from the next one. The delivery identity
header (`x-payloadbay-delivery-id`) is the same on every attempt of one execution,
so the receiver can deduplicate on it. For a Crane target it is a 64-character
hexadecimal digest derived from the execution, not the execution identifier an HTTP
target receives; it is stable per execution for a given target kind. An explicit
replay is a new execution with a new key.

## Prefer the Crane when it is connected

A group tries its targets in `position` order, and a Crane target is healthy only
while its Crane is connected. Putting the Crane target first therefore already
means "deliver to the Crane when it is connected, otherwise to the next healthy
target". To state it independent of positions, give the group the default action
`{ "type": "first_healthy", "preferKind": "crane" }` (dashboard: Routing rules,
"When no rule matches", Try first: Crane targets, when connected), or use that action
in a rule, for example for events with a particular header.

To receive only a **copy** of the traffic that production already receives, use a
`primary_copy` action with the production target as `primary` and the Crane target
in `copies`. The copy has its own deliveries and retries, and a disconnected or
failing Crane never changes whether the event counts as delivered. See
[Routing rules](../api.md#routing-rules).

## Attempts

Every delivery attempt is recorded with its target. `GET /api/v1/events/{eventId}`
and the event list return `target_id`, `target_name` and `target_kind` (`http` or
`crane`) for each attempt, and the event inspector shows the target name followed by "(Crane)" for Crane attempts (HTTP targets show the name alone). Failed
attempts show the reason above in `network_error`.

## Limits

- At most one active Crane credential per target. One Crane may serve several
  targets (see above); several Cranes with the same credential share its requests,
  but load balancing beyond that is not a goal. Fan-out to several targets, copies, conditional
  routing and a random healthy target are group settings; see
  [Routing rules](../api.md#routing-rules).
- The request body of a Crane target is bounded by the ingress limit. Its response
  body is never kept, only the status.
- Crane targets are created in the dashboard under **Destinations** or through
  the API.
