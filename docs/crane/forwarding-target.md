# Crane as a forwarding target

A [target group](../api.md#forwarding-to-healthy-targets) can contain Crane
targets next to plain HTTP targets. A Crane target delivers events to a private
receiver (a localhost or LAN application) through the outbound-only
[Crane](README.md), so the application needs no public port, tunnel or health
endpoint. Core issue
[#30](https://github.com/payloadbay/payloadbay/issues/30) tracks this feature; the
Crane itself is unreleased.

## Set up

In the dashboard, open **Delivery targets** in the project, add a target to a group
and choose "Application on a private computer". The token is shown once with a copy
button; use the key button on the target to replace or revoke it later. The target
shows Connected while its Crane is connected. The API steps are:

1. Create a target group and a forwarding route as usual.
2. Add a target with `"kind": "crane"`:

   ```http
   POST /api/v1/target-groups/{groupId}/targets
   {"kind": "crane", "name": "laptop", "position": 1}
   ```

   A Crane target has no `deliveryUrl` or `healthUrl`: the local address belongs to
   the Crane's operator and the server never sends one.

3. Create its credential with `POST /api/v1/targets/{targetId}/crane`. The
   `pabc_...` token is returned once and only its hash is stored. Posting again
   rotates it and revokes the previous token; `DELETE` revokes it. The caller needs
   `destinations.configure` and `payload.read`, and those permissions of the
   credential's creator, including any API-key restriction, are checked again on
   every heartbeat and acknowledgement.
4. Start the Crane with the token, the Core origin and the local target URL. See
   the [Crane guide](README.md).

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
request to its fixed local URL, never following redirects, and reports back at
most 64 KiB of the response.

**Lease.** Pushing a delivery takes a lease on it. The lease expires with the target's `deliveryTimeoutMs` (default 15 seconds, at least 1 second must remain for a push). A Crane acknowledges with the lease token; an acknowledgement that
is late, replayed, for another target or after revocation is rejected with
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
`{ "type": "first_healthy", "preferKind": "crane" }` (dashboard: Edit routing,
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

- One Crane credential and connection per target. Several Cranes behind one
  target are not supported. Fan-out to several targets, copies, conditional
  routing and a random healthy target are group settings; see
  [Routing rules](../api.md#routing-rules).
- Request and response bodies for Crane targets are bounded by the Crane
  protocol (the stored request up to the ingress limit, the reported response up to
  64 KiB).
- Crane targets are created in the dashboard under **Delivery targets** or through
  the API.
