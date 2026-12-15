# Crane reference

How Crane targets behave in Payload Bay, the Crane API and the protocol between Payload Bay and the agent. For setup, start with the [Crane guide](README.md).

A [destination](../api.md#forwarding-to-healthy-targets) (target group in the API) can contain Crane targets next to HTTP targets. A Crane target delivers events to a private app (on `127.0.0.1`, a LAN or a container network) through an outbound only [Crane](README.md), so the app needs no public port, tunnel or health endpoint.

## Crane targets

Add one with `POST /api/v1/target-groups/{groupId}/targets` and `{"kind": "crane", "name": "Stripe handler", "position": 1, "deliveryUrl": "http://127.0.0.1:3000/webhooks"}`. In the dashboard: **Add target** on a destination, **Crane**, then **Local URL** and **Crane**.

`deliveryUrl` is the Local URL: any `http` or `https` URL without credentials, private and container hostnames included, because only the Crane's machine has to reach it. `PAYLOADBAY_ALLOW_PRIVATE_TARGETS` is not needed. Only cloud metadata, link local, multicast and reserved addresses are refused. Payload Bay sends the URL with each request, so a change applies to the next request without touching the Crane. Without one, the Crane uses its own `PAYLOADBAY_CRANE_TARGET`. A Crane target has no `healthUrl`.

## Crane tokens

One Crane token (a Crane credential in the API) serves one or more Crane targets of a project, so one Crane process can deliver to several apps, for example a container next to an app that receives Creem, Stripe and Twitch EventSub webhooks on different routes. Each target names its own Local URL, so adding or moving a route happens in the dashboard only.

| Request                                                                                                               | Effect                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/projects/{projectId}/crane-credentials` with `{"targetIds": [...], "name": "My laptop", "move": false}` | Create a token for the targets. The response has `id`, `projectId`, `name`, `createdAt`, `lastSeenAt`, `state`, `targets` and the `pabc_...` `token`, shown once. |
| `GET /api/v1/projects/{projectId}/crane-credentials`                                                                  | The project's active Cranes with `name`, `state`, `lastSeenAt` and the targets each serves. Tokens are never returned again.                                      |
| `GET /api/v1/crane-credentials/{credentialId}`                                                                        | One Crane, the same shape. Poll it to wait for the first connection.                                                                                              |
| `PATCH /api/v1/crane-credentials/{credentialId}` with `{"name": "..."}`                                               | Rename it.                                                                                                                                                        |
| `POST /api/v1/crane-credentials/{credentialId}/targets` with `{"targetIds": [...], "move": false}`                    | Serve more targets. The running Crane picks them up at its next heartbeat.                                                                                        |
| `DELETE /api/v1/crane-credentials/{credentialId}/targets/{targetId}`                                                  | Stop serving one target. The last target cannot be removed (`409 crane_credential_last_target`); revoke instead.                                                  |
| `DELETE /api/v1/crane-credentials/{credentialId}`                                                                     | Revoke the token: the connection closes at its next heartbeat and every target stops.                                                                             |
| `POST`/`DELETE /api/v1/targets/{targetId}/crane`                                                                      | Create a token for one target, or take the target off its Crane. A Crane that served only that target is revoked.                                                 |

`state` is `never_connected`, `connected` or `disconnected`, from `lastSeenAt` and the 15 second presence window. The requests need `destinations.configure` and `payload.read` on the project and work with an API token. The dashboard shows Cranes on the Destinations page and on each Crane's page; replacing a token there creates a new token for the same targets with `move` and revokes the old one.

Rules:

- A token belongs to one project and serves only that project's Crane targets. A target in another project is reported as `404 not_found`, like a missing one. A target that is not a Crane target gets `409 invalid_target`.
- A target belongs to at most one Crane (`409 crane_target_bound`). Send `"move": true` to take it from its current Crane; a Crane left without targets is revoked.
- A Crane that serves more than one target needs a Local URL on every target (`409 crane_url_required`), and the URL cannot be removed while the target shares a Crane.
- At most 64 targets per Crane.

**One connection.** The connection of a Crane carries the requests of all its targets, each with its own `url`, and every heartbeat refreshes the presence of all of them. The Crane delivers each request in parallel, so a slow app does not hold up the other targets, and the limit of 256 unacknowledged requests covers all targets of the Crane together. A target whose app fails is held out of rotation on its own, as below.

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

| `crane.state`     | Dashboard         | Meaning                                                                                                                           |
| ----------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `never_connected` | Not connected yet | No Crane has used the token yet.                                                                                                  |
| `connected`       | Connected         | Healthy.                                                                                                                          |
| `disconnected`    | Disconnected      | The Crane has not been seen within 15 seconds.                                                                                    |
| `delivery_failed` | Paused            | The Crane is connected but the last delivery failed; the target is held out of rotation for `healthIntervalSeconds` (default 15). |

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
`{ "type": "first_healthy", "preferKind": "crane" }` (dashboard: **Routing rules** on the destination,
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
- Crane targets are created in the dashboard under **Destinations** (**Connect a Crane** or **Add target**) or through the API.

## Connection behaviour

- **The tunnel is the connection.** The agent opens `GET /api/v1/crane/connect` and keeps it open. Core pushes every request for the agent's credential down it the moment the request is queued, and a heartbeat every 5 seconds. A Crane counts as connected while its tunnel is open; Core calls it disconnected 15 seconds after the last heartbeat (the presence window).
- **Parallel and in order.** Requests are handed out oldest first, so a backlog that queued while the agent was offline arrives in order as soon as it connects, and the agent delivers each one in parallel. Core keeps at most 256 requests per credential out unacknowledged and sends more as acknowledgements come back. A request whose route's time to live has passed is not handed out, also not after a reconnect, and same-key requests (`orderingKey`) reach the agent one at a time, each after the previous one was answered.
- **Reconnect.** A tunnel that drops, cannot be opened or stays silent for three heartbeats is reopened with exponential backoff and full jitter, starting at `PAYLOADBAY_CRANE_RETRY_INTERVAL_MS` and capped by `PAYLOADBAY_CRANE_MAX_BACKOFF_MS`; the delay resets once a tunnel opens. A failed acknowledgement is retried until the lease ends. During an outage a Crane target becomes unhealthy after the presence window and events use the next target or queue.
- **Rejected credential.** `401` or `403` (revoked, rotated, or the creator lost access) is permanent: the agent stops with exit code 1 instead of retrying. Core checks the credential again with every heartbeat and closes the tunnel once it is no longer valid.
- **Graceful shutdown.** `SIGINT` or `SIGTERM` closes the tunnel, so no new work arrives, lets the deliveries in flight finish and report within `PAYLOADBAY_CRANE_GRACE_MS`, then exits 0. A delivery still running after the grace period is cancelled and never reported as a success; its lease expires and Core fails over or redelivers. A second signal exits immediately with code 130.

## Protocol

The protocol is two bearer-authenticated endpoints. Only the Crane token is accepted on them; sessions and ordinary API keys are not.

`GET /api/v1/crane/connect` returns `200` with a long-lived stream of newline-delimited JSON (`application/x-ndjson`). The first line is `{"type": "hello", "heartbeatMs": 5000}`, then `{"type": "ping"}` every heartbeat, and one `{"type": "http", ...}` line per request with these fields; clients ignore line types they do not know:

| Field                             | Meaning                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| `id`                              | The delivery (attempt) identifier.                                                         |
| `url`                             | The target's local URL as set right now, when it has one. Absent for a target without one. |
| `leaseToken`                      | Secret proof of the lease, needed to acknowledge.                                          |
| `leaseExpiresAt`                  | When the lease ends. The agent refuses a delivery with under a second left.                |
| `method`, `headers`, `bodyBase64` | The request to replay. `GET` and `HEAD` carry no body.                                     |
| `idempotencyKey`                  | A stable 64-character hexadecimal key, sent to the receiver as `x-payloadbay-delivery-id`. |

`POST /api/v1/crane/deliveries/{id}/complete` takes
`{"leaseToken": "...", "result": ...}` where `result` is
`{"status": 200, "bodyBase64": "...", "contentType": "..."}` (at most 64 KiB of
response; for a Crane target Core keeps only the status) or `{"networkError": "local_delivery_failed"}`, and returns `204`. A
second identical report is accepted; a different one, or an expired, superseded,
foreign or revoked lease, gets `409 stale_delivery` or `409
delivery_result_changed` and cannot finalize anything.

The agent sends the bytes to the local URL, drops `host` and hop-by-hop headers and
never follows redirects. For a URL from Core it reports only the status; for
`PAYLOADBAY_CRANE_TARGET` it reports up to 64 KiB of the response and treats a
larger one as a failed delivery.

A credential bound to several Crane targets gets the requests of all of them on one
tunnel. Each heartbeat refreshes the presence of every bound target, and a target
bound or unbound while the tunnel is open is served, or no longer served, from the
next heartbeat on.
