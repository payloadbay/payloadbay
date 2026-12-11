# Organization usage and local policy

Usage is collected locally in self-hosted installations as well as future hosted
installations. No external billing, licensing or telemetry service is required.
These operational metrics are not a price list or a definition of billable work.

## Reading usage

Organization navigation exposes **Usage and limits** under Observe and
troubleshoot. It shows the selected time window in the viewer’s browser timezone, lifetime counts and the current
organization policy. A project-only member cannot inspect its parent
organization's aggregate usage.

`GET /api/v1/organizations/{organizationId}/usage?from=...&to=...` requires
`metadata.read` on the organization. Both bounds must be UTC ISO timestamps
ending in `Z`, and the end must follow the start. The start is included and the
end is excluded. No implicit billing period is selected by the API.

The response includes `organizationId`, `from`, `to`, `metrics`, `resources` and
`admission`. Each metric has `window` and `lifetime` decimal strings so
JavaScript does not lose integer precision. Missing activity is represented by
zero, not a missing metric. `resources` holds the current number of workspaces
and projects that are not archived, the same counts that the limits below are
checked against. `admission` is `null` without a configured acceptance window;
otherwise it repeats the window's `from` and `to` and gives `used`, a decimal
string with the accepted requests counted in that window.

| Metric                       | Meaning                                                                           |
| ---------------------------- | --------------------------------------------------------------------------------- |
| `ingress.recorded`           | A durably recorded incoming request, including rejected or response-only requests |
| `ingress.accepted`           | An accepted request committed with its receipt and execution                      |
| `execution.created`          | A new logical execution, including a deliberate replay                            |
| `execution.replayed`         | The replay subset of created executions                                           |
| `processing.attempt.started` | A successful fenced worker claim                                                  |
| `delivery.attempt.started`   | An actual managed HTTP attempt recorded before sending                            |
| `execution.succeeded`        | An execution committed as successful                                              |
| `execution.failed`           | An execution committed as terminally failed                                       |

Retries do not create another logical execution. A cached successful managed
operation does not create another HTTP attempt. A recorded attempt cannot prove
remote receipt across a network or process crash. Route scripts cannot use direct `fetch`; outgoing requests must use configured
destinations and are tracked as managed delivery attempts. Older event history is not automatically
backfilled into a verified usage ledger.

On the **Usage and limits** page, every finite limit (workspaces, projects and
the acceptance window) is shown as a meter with "used of limit". The meter turns
to a warning colour from 80% and to an error colour once the limit is reached;
the text states the same, so colour is never the only signal. A limit that is
unlimited stays plain text without a meter.

## Local limits

`GET /api/v1/organizations/{organizationId}/policy` requires the same organization
visibility. `PUT` requires instance-level `settings.manage`, even when the caller
owns the organization. Cookie requests also pass the normal origin/CSRF checks.
The write body contains `expectedVersion`, `limits` and `processingConcurrency`;
the route supplies the organization ID. Stale writes return a version conflict.
Each successful write appends an immutable policy revision and audit record.

`limits.workspaces` and `limits.projects` are integer ceilings or `null` for
unlimited. `limits.admission` is `null` or an explicit `{limit, from, to}` UTC
window. It does not reset itself. A future or expired configured window does not
silently become unlimited. Clearing then reapplying the same window preserves
accepted usage from that window.

Self-hosted defaults have no commercial resource/admission ceilings and use four
organization processing slots. Zero processing slots pauses new claims. Missing
or malformed policy in persisted hosted mode fails closed; hosted commercial
activation and policy provisioning are later work.

Resource creation and acceptance serialize under the organization transaction
lock. A rejected over-limit request remains visible as ingress, but creates no
receipt, execution or dispatch. Already accepted work is retained when a limit
changes. Processing capacity is separate from acceptance limits: a saturated
organization gets a delayed fresh offer without spending a processing attempt.
This claim gate alone is not a guarantee of scheduling fairness.

The behavior inventory and cycle log track remaining fairness, destination
capacity, retention and release verification. Do not treat these controls as
certification for running mutually hostile public tenants.

## Processing and destination capacity

New queue offers carry a server-derived organization flag. Critical and bulk
worker lanes select eligible organizations in durable turn order before asking
Graphile for a job. Current execution leases still enforce capacity atomically
at claim time, so concurrent workers cannot use a scheduling turn as authority.
Idle selection uses the worker's bounded polling cadence. The selector uses the
supported public job view and flags API; local job batching remains disabled by
the pinned Graphile default. The policy selector reads the organization flag set
per turn; large hosted fleets need separate load validation.

Existing unflagged offers remain eligible without rewriting job IDs, payloads or
generations. They do not acquire a retroactive fairness guarantee. New offers and
recovery generations receive organization flags through the same enqueue path.

Managed sends are delivered outside the script, by the worker's delivery lane
(`PAYLOADBAY_DELIVERY_CONCURRENCY` parallel deliveries per worker, 16 by default,
shared with forwarding routes). Each delivery reserves destination capacity before
creating its attempt or starting HTTP. The current configured destination
concurrency applies when the same project still owns that destination; the pinned
publication value is the fallback for retained targets. Custom managed HTTP
targets use four slots per project and normalized URL. A reused operation returns
its existing delivery without reserving another slot or incrementing attempts.

An attempt occupies capacity only while its delivery holds a live lease. Success,
failure or lease expiry frees the slot without deleting attempt history; recovery
retries a delivery whose worker died mid-send, and a stale worker cannot record a
result for a delivery recovery took over. This does not make external HTTP exactly
once: a response lost in a crash may be sent again, and an already-issued request
cannot be withdrawn by a database fence.

A destination at capacity does not reach the script: the delivery waits in the
queue and starts as soon as a slot frees. Forwarding routes run in the same
delivery lane and are not limited by the organization's processing concurrency,
because they run no processing script.
