# Organization usage and local policy

Usage is collected locally in self-hosted installations as well as future hosted
installations. No external billing, licensing or telemetry service is required.
Only a service that [sells plans](deployment/billing.md) connects to a payment provider.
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

The response includes `organizationId`, `from`, `to`, `metrics`, `compute`, `months`,
`resources`, `admission` and `currentMonth`. Each metric has `window` and `lifetime` decimal strings so
JavaScript does not lose integer precision. Missing activity is represented by
zero, not a missing metric. `resources` holds the current number of workspaces
and projects that are not archived, the same counts that the limits below are
checked against. `admission` is `null` without a configured acceptance window;
otherwise it repeats the window's `from` and `to` and gives `used`, a decimal
string with the accepted requests counted in that window. `currentMonth` has the same
shape and always counts the accepted requests of the current calendar month in UTC.
Its `extra` is `null` unless requests beyond the plan are accepted and charged; then
`extra.limit` is the most of them in a month as a decimal string, or `null` without a limit.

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
remote receipt across a network or process crash. A route's flow cannot make direct HTTP requests; outgoing requests must use configured
destinations and are tracked as managed delivery attempts. Older event history is not automatically
backfilled into a verified usage ledger.

On the **Usage and limits** page, every finite limit (workspaces, projects and
the acceptance window, and the monthly events of a plan) is shown as a meter with "used of limit". The meter turns
to a warning colour from 80% and to an error colour once the limit is reached;
the text states the same, so colour is never the only signal. A plan whose extra events
are charged stays in the warning colour, because requests are still accepted. A limit that is
unlimited stays plain text without a meter.

## Script compute

Every script a route runs is measured: its CPU time, its memory time and how long
it ran. This is information only. No edition limits compute, and nothing is sent
anywhere.

| Value         | Meaning                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `runs`        | Scripts that ran. Middleware counts separately from the route's own script                                               |
| `cpuMs`       | CPU time in milliseconds, including starting the script runtime. The kernel counts it in steps of 10 ms                  |
| `wallMs`      | Time from starting the script runtime to the script's answer, in milliseconds. Waiting for a free executor isn't counted |
| `memoryMibMs` | Memory multiplied by time: 64 MiB held for 100 ms is 6400. The dashboard shows it as GB-seconds or GB-hours              |

Scripts that fail, time out or run again on a retry are measured like any other.
Testing a flow in the editor counts too, because it runs the same scripts.
A route without a script or middleware uses no compute.

Not measured: compiling code, notification channel scripts (they belong to the
instance, not to an organization), and a run whose connection to the executor
broke before it could report. Usage recorded before this measurement existed isn't
filled in afterwards.

In the usage response, `compute` holds these values for the requested `window` and
for the `lifetime`. `months` lists the last twelve calendar months with activity,
newest first, with all metrics and compute of each month. Months are counted in
UTC and don't depend on the requested window.

An event shows what its own scripts used, on the Ingress and Processing stages of
its page and as `compute` in `GET /api/v1/events/{eventId}`. Each entry names the
`executor` that ran it; today that is always `built-in`. The monthly numbers stay
when the event itself is removed by retention.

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

## Plans

An instance that hosts other people's organizations can give each one a plan. An
organization without a plan has only the limits above, which is the default everywhere;
nothing about a self-hosted installation changes.

`plan` in the policy is `null` or `{id, monthlyEvents, retentionDays}`:

| Field           | Meaning                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `id`            | `free`, `starter`, `business` or `enterprise`                                                  |
| `monthlyEvents` | Accepted requests per calendar month in UTC; `null` is unlimited                               |
| `retentionDays` | Days completed events are kept, whatever the instance setting says; `null` follows the setting |

A write that leaves `plan` out keeps the current one; `null` removes it.

The count starts again on the first day of every month. Once it is used up, new
requests are answered with status 429 and stay visible with the reason
`organization_plan_limit`; events that were already accepted are still delivered. A
bigger plan takes effect with the next request.

Where a paid plan has a [price for extra events](deployment/billing.md#charge-extra-events),
requests beyond it are accepted and charged instead. Only a limit the owners set
themselves, or a failed payment, leads to status 429 then.

At 80% and again at 100% the organization gets a notification in the inbox, and every
owner of the organization gets an email.

The plan also decides which edition's features the organization can use: `free` and
`starter` have those of Free, the other two those of the edition with their name. It
never opens more than the license of the instance does.

### Shared instance limits

An organization with a plan also has limits that normal use does not reach. They
keep one organization from filling or slowing down an instance it shares with
others. Without a plan none of them applies.

| Limit         | Value                                                        | When it is reached                                                   |
| ------------- | ------------------------------------------------------------ | -------------------------------------------------------------------- |
| Stored events | 64 KiB for each event of the plan's month, across all events | New requests get status 429 with reason `organization_storage_limit` |
| Targets       | 200                                                          | Adding another answers `409 organization_limit_reached`              |
| Replays       | 10,000 per hour                                              | Replaying answers `429 replay_limit` until the next full hour        |

Stored events are measured about every five minutes, so deleting events or
retention makes room again after a short while.

## Processing and destination capacity

Forwarding shares its worker slots between organizations: when an instance has
more than one, a busy organization leaves a quarter of the slots to the others.
Health checks run up to 20 at a time per organization, and one organization can
use at most two of the three slots for request scripts.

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

Deliveries to a route's destination run outside the flow, on the worker's
forwarding lane (`PAYLOADBAY_DELIVERY_CONCURRENCY` parallel deliveries per worker,
16 by default).

An attempt occupies capacity only while its delivery holds a live lease. Success,
failure or lease expiry frees the slot without deleting attempt history; recovery
retries a delivery whose worker died mid-send, and a stale worker cannot record a
result for a delivery recovery took over. This does not make external HTTP exactly
once: a response lost in a crash may be sent again, and an already-issued request
cannot be withdrawn by a database fence.

A destination at capacity does not run the flow again: the delivery waits in the
queue and starts as soon as a slot frees. Forwarding routes run in the same
delivery lane and are not limited by the organization's processing concurrency,
because they run no code after the answer.
