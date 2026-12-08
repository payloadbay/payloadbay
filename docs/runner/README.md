# Runner

The Runner delivers webhooks to an application that is not reachable from the
internet, such as one on a laptop or a private network. Payload Bay stays the
public receiving endpoint; a small agent next to your application connects
outbound, claims queued requests and replays them to a local URL. This is durable
webhook delivery, not a general reverse proxy: nothing from the internet can reach
your application except the requests Payload Bay has accepted and queued.

Both the Core transport and the agent are unreleased development software. The
agent lives in [payloadbay/runner](https://github.com/payloadbay/runner).

## Two ways to use it

| | Destination | Forwarding target |
| --- | --- | --- |
| Used by | A route with a processing script that sends to a configured destination | A forwarding route's target group |
| Selection | The script decides | The first healthy target by priority |
| Health | None; an offline Runner makes the send time out and the script retries | Derived from Runner connectivity; an offline Runner is skipped and events queue when no target is healthy |
| Guide | [Outbound private receiver Runner](outbound-delivery.md) | [Runner as a forwarding target](forwarding-target.md) |

Both use the same agent, the same two endpoints and the same token format; the
agent cannot tell them apart. A credential is scoped to one destination, or to one
or more Runner targets of one project.

## Run the agent

The agent needs Node 22.23.5 or newer. Configuration is environment-only; the
credential, the Core URL and the local URL never appear as command-line arguments
or in logs.

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `PAYLOADBAY_URL` | yes | | Core HTTPS origin, no path. Plain HTTP is accepted only on loopback. |
| `PAYLOADBAY_RUNNER_TARGET` | for a destination, or a target without a local URL | | The local HTTP(S) URL used when a delivery brings none. |
| `PAYLOADBAY_RUNNER_ALLOW` | no | | Comma separated origins a local URL from Core may use, for example `http://app:3000`. Unset: any origin except cloud metadata addresses. |
| `PAYLOADBAY_RUNNER_CONCURRENCY` | no | 4 | Claim loops side by side (1 to 16), so a slow receiver does not hold up the other targets. |
| `PAYLOADBAY_RUNNER_TOKEN` | yes | | The `pabr_...` credential from Core. |
| `PAYLOADBAY_RUNNER_POLL_INTERVAL_MS` | no | 2000 | Pause between idle polls (250 to 10000). |
| `PAYLOADBAY_RUNNER_TIMEOUT_MS` | no | 15000 | Longest wait for the local receiver (1000 to 60000), also bounded by the lease. |
| `PAYLOADBAY_RUNNER_MAX_BACKOFF_MS` | no | 10000 | Cap on the reconnect backoff (1000 to 10000). |
| `PAYLOADBAY_RUNNER_GRACE_MS` | no | 10000 | How long a delivery in flight may finish after a stop signal (0 to 120000). |

```sh
export PAYLOADBAY_URL=https://payloadbay.example.test
export PAYLOADBAY_RUNNER_TARGET=http://localhost:3000/webhooks
export PAYLOADBAY_RUNNER_TOKEN=...   # from your secret store
node src/cli.mjs
```

A [Runner target](forwarding-target.md) can carry its own **local URL**, set in the
dashboard or as `deliveryUrl` in the API. Core sends it with each delivery, so one
agent serves every target its token is bound to and a new route needs no change on
the agent's host. `PAYLOADBAY_RUNNER_TARGET` is then only the fallback for a target
without one.

The agent fails at start-up for a malformed configuration and exits with code 1.
Out-of-range values are rejected, not clamped. The poll interval and the backoff
cap stop at 10000 ms because Core calls a Runner disconnected after 20 seconds
without a poll (the presence window): the longest pause must stay well inside it,
or a healthy Runner would flap between connected and disconnected.

## Connection behavior

- **Polling is the connection.** The agent calls `POST /api/v1/runner/claim` in a
  loop. An idle poll returns `204` and tells Core the Runner is alive. After a
  delivery the agent polls again at once, so a backlog drains without the idle
  pause.
- **Reconnect.** A failed poll or acknowledgement is retried with exponential
  backoff and full jitter, capped by `PAYLOADBAY_RUNNER_MAX_BACKOFF_MS`; the delay
  resets after any success. During an outage a Runner target becomes unhealthy
  after the presence window and events use the next target or queue.
- **Rejected credential.** `401` or `403` (revoked, rotated, or the creator lost
  access) is permanent: the agent stops with exit code 1 instead of retrying.
- **Graceful shutdown.** `SIGINT` or `SIGTERM` stops claiming new work, lets the
  delivery in flight finish and report within `PAYLOADBAY_RUNNER_GRACE_MS`, then
  exits 0. A delivery still running after the grace period is cancelled and never
  reported as a success; its lease expires and Core fails over or redelivers. A
  second signal exits immediately with code 130.

## Protocol

The protocol is two bearer-authenticated JSON endpoints. Only the Runner token is
accepted on them; sessions and ordinary API keys are not.

`POST /api/v1/runner/claim` takes no body. It returns `204` when nothing is
waiting, or `200` with one delivery. A credential bound to Runner targets refreshes
the presence of all of them with each claim; one whose targets were all removed
answers `403 runner_no_targets`.

| Field | Meaning |
| --- | --- |
| `id` | The delivery (attempt) identifier. |
| `url` | The target's local URL as set right now, when it has one. Absent for a destination and for a target without one. |
| `leaseToken` | Secret proof of the lease, needed to acknowledge. |
| `leaseExpiresAt` | When the lease ends. The agent refuses a delivery with under a second left. |
| `method`, `headers`, `bodyBase64` | The request to replay. `GET` and `HEAD` carry no body. |
| `idempotencyKey` | A stable 64-character hexadecimal key, sent to the receiver as `x-payloadbay-delivery-id`. |

`POST /api/v1/runner/deliveries/{id}/complete` takes
`{"leaseToken": "...", "result": ...}` where `result` is
`{"status": 200, "bodyBase64": "...", "contentType": "..."}` (at most 64 KiB of
response; for a Runner target Core keeps only the status) or `{"networkError": "local_delivery_failed"}`, and returns `204`. A
second identical report is accepted; a different one, or an expired, superseded,
foreign or revoked lease, gets `409 stale_delivery` or `409
delivery_result_changed` and cannot finalize anything.

The agent sends the bytes to the local URL, drops `host` and hop-by-hop headers and
never follows redirects. For a URL from Core it reports only the status; for
`PAYLOADBAY_RUNNER_TARGET` it reports up to 64 KiB of the response and treats a
larger one as a failed delivery.

## Security

- Credentials are random, hashed at rest, scoped to one destination or to bound
  Runner targets of one project, and revocable. A claim or acknowledgement only
  reaches targets the credential is bound to at that moment. The creator's
  permissions and any parent API-key limits are checked again on every use.
- Queued request bytes and headers are encrypted with the instance encryption key
  and cleared once the delivery ends or expires.
- Whoever may edit Runner targets (`destinations.configure`) chooses where the agent
  sends, within what the agent's host can reach. The same permission can already
  send events to any public address with an HTTP target. To keep this from reaching
  internal services: the response body of a Runner target is never reported or
  stored, only its status, so a target URL cannot be used to read a private
  service; the agent refuses cloud metadata addresses (`169.254.0.0/16`,
  `fe80::/10`, `fd00:ec2::254`, also when a name resolves to one); and
  `PAYLOADBAY_RUNNER_ALLOW` limits the origins Core may name. Every target change
  is recorded in the audit log as `target.updated`.
- Delivery is at least once. If the receiver acted but the acknowledgement was lost,
  the event can arrive again; deduplicate on `x-payloadbay-delivery-id`.
