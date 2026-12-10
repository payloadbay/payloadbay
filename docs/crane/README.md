# Crane

Crane delivers webhooks to an application that is not reachable from the internet, such as one on a laptop or a private network. Payload Bay stays the public receiving endpoint; a small agent next to your application keeps one permanent outbound HTTPS connection to Payload Bay, like a tunnel, and replays every request pushed down it to a local URL. This is durable webhook delivery, not a general reverse proxy: nothing from the internet can reach your application except the requests Payload Bay has accepted and queued.

The agent lives in [payloadbay/crane](https://github.com/payloadbay/crane) and has its own [releases](https://github.com/payloadbay/crane/releases). Its README names the Payload Bay version it needs.

## Two ways to use it

|           | Destination                                                             | Forwarding target                                                                                       |
| --------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Used by   | A route with a processing script that sends to a configured destination | A forwarding route's target group                                                                       |
| Selection | The script decides                                                      | The first healthy target by priority                                                                    |
| Health    | None; an offline Crane makes the send time out and the script retries   | Derived from Crane connectivity; an offline Crane is skipped and events queue when no target is healthy |
| Guide     | [Outbound private receiver Crane](outbound-delivery.md)                 | [Crane as a forwarding target](forwarding-target.md)                                                    |

Both use the same agent, the same two endpoints and the same token format; the
agent cannot tell them apart. A credential is scoped to one destination, or to one
or more Crane targets of one project.

## Run the agent

Crane is a single static binary for Linux, macOS and Windows, also available as the `ghcr.io/payloadbay/crane` image. See the [Crane README](https://github.com/payloadbay/crane#install) for installation. Configuration is environment-only; the
credential, the Core URL and the local URL never appear as command-line arguments
or in logs.

| Variable                             | Required                                           | Default | Meaning                                                                                                                                  |
| ------------------------------------ | -------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `PAYLOADBAY_URL`                     | yes                                                |         | Core HTTPS origin, no path. Plain HTTP is accepted only on loopback.                                                                     |
| `PAYLOADBAY_CRANE_TARGET`            | for a destination, or a target without a local URL |         | The local HTTP(S) URL used when a request brings none.                                                                                   |
| `PAYLOADBAY_CRANE_ALLOW`             | no                                                 |         | Comma separated origins a local URL from Core may use, for example `http://app:3000`. Unset: any origin except cloud metadata addresses. |
| `PAYLOADBAY_CRANE_TOKEN`             | yes                                                |         | The `pabc_...` credential from Core.                                                                                                     |
| `PAYLOADBAY_CRANE_RETRY_INTERVAL_MS` | no                                                 | 1000    | First reconnect delay after the tunnel drops (250 to 10000); it doubles with every failed attempt.                                       |
| `PAYLOADBAY_CRANE_TIMEOUT_MS`        | no                                                 | 15000   | Longest wait for the local receiver (1000 to 60000), also bounded by the lease.                                                          |
| `PAYLOADBAY_CRANE_MAX_BACKOFF_MS`    | no                                                 | 10000   | Cap on the reconnect backoff (1000 to 10000).                                                                                            |
| `PAYLOADBAY_CRANE_GRACE_MS`          | no                                                 | 10000   | How long the deliveries in flight may finish after a stop signal (0 to 120000).                                                          |

```sh
export PAYLOADBAY_URL=https://payloadbay.example.test
export PAYLOADBAY_CRANE_TARGET=http://localhost:3000/webhooks
export PAYLOADBAY_CRANE_TOKEN=...   # from your secret store
crane
```

A [Crane target](forwarding-target.md) can carry its own **local URL**, set in the
dashboard or as `deliveryUrl` in the API. Core sends it with each request, so one
agent serves every target its token is bound to and a new route needs no change on
the agent's host. `PAYLOADBAY_CRANE_TARGET` is then only the fallback for a target
without one.

The agent fails at start-up for a malformed configuration and exits with code 1. Out-of-range values are rejected, not clamped.

## Connection behavior

- **The tunnel is the connection.** The agent opens `GET /api/v1/crane/connect` and keeps it open. Core pushes every request for the agent's credential down it the moment the request is queued, and a heartbeat every 5 seconds. A Crane counts as connected while its tunnel is open; Core calls it disconnected 15 seconds after the last heartbeat (the presence window).
- **Parallel and in order.** Requests are handed out oldest first, so a backlog that queued while the agent was offline arrives in order as soon as it connects, and the agent delivers each one in parallel. Core keeps at most 256 requests per credential out unacknowledged and sends more as acknowledgements come back. A request whose route's time to live has passed is not handed out, also not after a reconnect, and same-key requests (`orderingKey`) reach the agent one at a time, each after the previous one was answered.
- **Reconnect.** A tunnel that drops, cannot be opened or stays silent for three heartbeats is reopened with exponential backoff and full jitter, starting at `PAYLOADBAY_CRANE_RETRY_INTERVAL_MS` and capped by `PAYLOADBAY_CRANE_MAX_BACKOFF_MS`; the delay resets once a tunnel opens. A failed acknowledgement is retried until the lease ends. During an outage a Crane target becomes unhealthy after the presence window and events use the next target or queue.
- **Rejected credential.** `401` or `403` (revoked, rotated, or the creator lost access) is permanent: the agent stops with exit code 1 instead of retrying. Core checks the credential again with every heartbeat and closes the tunnel once it is no longer valid.
- **Graceful shutdown.** `SIGINT` or `SIGTERM` closes the tunnel, so no new work arrives, lets the deliveries in flight finish and report within `PAYLOADBAY_CRANE_GRACE_MS`, then exits 0. A delivery still running after the grace period is cancelled and never reported as a success; its lease expires and Core fails over or redelivers. A second signal exits immediately with code 130.

## Protocol

The protocol is two bearer-authenticated endpoints. Only the Crane token is accepted on them; sessions and ordinary API keys are not.

`GET /api/v1/crane/connect` returns `200` with a long-lived stream of newline-delimited JSON (`application/x-ndjson`). The first line is `{"type": "hello", "heartbeatMs": 5000}`, then `{"type": "ping"}` every heartbeat, and one `{"type": "http", ...}` line per request with these fields; clients ignore line types they do not know:

| Field                             | Meaning                                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `id`                              | The delivery (attempt) identifier.                                                                               |
| `url`                             | The target's local URL as set right now, when it has one. Absent for a destination and for a target without one. |
| `leaseToken`                      | Secret proof of the lease, needed to acknowledge.                                                                |
| `leaseExpiresAt`                  | When the lease ends. The agent refuses a delivery with under a second left.                                      |
| `method`, `headers`, `bodyBase64` | The request to replay. `GET` and `HEAD` carry no body.                                                           |
| `idempotencyKey`                  | A stable 64-character hexadecimal key, sent to the receiver as `x-payloadbay-delivery-id`.                       |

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

## Security

- Credentials are random, hashed at rest, scoped to one destination or to bound
  Crane targets of one project, and revocable. The tunnel and acknowledgements only
  reach targets the credential is bound to at that moment. The creator's
  permissions and any parent API-key limits are checked again on every use.
- Queued request bytes and headers are encrypted with the instance encryption key
  and cleared once the delivery ends or expires.
- Whoever may edit Crane targets (`destinations.configure`) chooses where the agent
  sends, within what the agent's host can reach. The same permission can already
  send events to any public address with an HTTP target. To keep this from reaching
  internal services: the response body of a Crane target is never reported or
  stored, only its status, so a target URL cannot be used to read a private
  service; the agent refuses cloud metadata addresses (`169.254.0.0/16`,
  `fe80::/10`, `fd00:ec2::254`, also when a name resolves to one); and
  `PAYLOADBAY_CRANE_ALLOW` limits the origins Core may name. Every target change
  is recorded in the audit log as `target.updated`.
- Delivery is at least once. If the receiver acted but the acknowledgement was lost,
  the event can arrive again; deduplicate on `x-payloadbay-delivery-id`.
