# Route request protection

Route request protection decides which incoming requests a route accepts, using conditions you build in the dashboard or the API.

## Approved expansion (2026-10-22)

The maintainer approved a visual, nested AND/OR/NOT condition builder, field-aware
operators (including negated comparisons, sets, wildcard and bounded regex),
editable templates reached through Add rule, and real handle-only touch/keyboard
ordering. A readable expression preview shares the executable condition tree;
configuration is never JavaScript evaluated on the request path.

Policies belong to organization, workspace, project or route. Parent filters and
quotas cannot be bypassed by children. Skip stops only remaining filters at its
own scope. Inherited configuration values are not exposed to child-only admins.
Counters can be shared across the scope or separate per route. Token bucket,
strict rolling window and fixed window are distinct modes. PostgreSQL serializes
reservations across application processes; all applicable quotas must admit the
request before any capacity is consumed. Blocked requests remain inspectable.

Source-IP grouping is unavailable until the HTTP transport provides a verified
client address; arbitrary forwarded headers are not trusted as sender identity.
Editable text expressions are deferred; the visual tree remains the sole source
of truth. Tests must cover precedence, missing headers, regex safety, concurrency,
tenant boundaries, inherited restrictions and real mobile drag gestures.

## Evaluation and editing

Request protection appears in the sidebar under Configure for organizations, workspaces, projects and routes, next to Secrets. Parent policies run first. Filters run before middleware and
configured ingress code; blocked requests are stored as rejected events with the
responsible policy and rule, without creating a processing execution.

Within a policy, the first enabled matching filter either blocks with HTTP 403 or skips the rest. The dashboard calls the second action **Skip the rest**: it stops checking the remaining filters at that scope only. The configured default applies when no rule matches; choosing Block as the default asks for confirmation, because it can stop every request the filters don't name. Skip the rest never bypasses ancestor policies, quotas or script validation.

A blocked request gets HTTP 403 with the body `Blocked by request protection`. The event log links the deciding filter to the Request protection page of the scope that holds it.
Rate rules have independent enabled states.

A filter or rate limit can be tried before it is saved: open **Test this filter** or **Test this rate limit** in its editor and enter an example request. The check runs against every rule here and above with the edited one as entered, and says whether it matches, what keeps it from being reached and whether the request would be blocked. A rule that is off is tested as if it were on. For a rate limit it also says how many requests arriving at once are accepted and when the next one may retry, calculated from the rule for an unused limit; current counters are not read.

The visual editor groups conditions with All (AND) or Any (OR), with optional NOT
for a whole group. Nest groups to state precedence explicitly. Fields include
headers, HTTP method, URL path, content type and body size. String comparisons
support equality, containment, prefixes/suffixes, membership, wildcard and regex,
including negated forms; body size uses numeric comparisons. Case sensitivity is
an explicit option. Header names are case-insensitive. Present includes an empty
header; Missing means absence. A negative comparison matches a missing header:
combine Present AND Does not contain when presence is required.

Wildcards match the entire field and use `*`; regex searches within the field.
Regex uses the nonbacktracking RE2JS engine, with bounded source and program
sizes. Backreferences and lookaround are unavailable. Trees have bounded depth,
node counts and value sizes. Neither expressions nor regex execute JavaScript.
One request shares a conservative two-million-state matching budget across all
ancestor filters and rate conditions. Pattern program size times field length
reserves work before matching; excessive work blocks with HTTP 403 and an
inspectable evaluation-limit outcome. Draft simulation reports the limit without
consuming quota. This bounds aggregate matching work, not wall-clock time or all
configuration parsing costs.

Add filter offers scratch or template creation. Templates open in the regular editor for changes before applying. Ready templates cover blocking browser-like clients, requiring a header, only allowing POST, only allowing JSON bodies and limiting body size. The HTTP method field offers the methods as a list. Source IP is listed but unavailable, see above. Browser templates check navigation metadata
or browser client hints/names, rather than treating Mozilla alone as proof.
These are spoofable heuristics, not authentication. Provider signatures need the raw body and a secret, so they are verified in the route's flow while the sender waits. **Verify a provider signature** in the Add filter menu of a route adds a Verify signature step (Stripe, Twitch EventSub or a generic HMAC header) to the route's [flow](flows.md); on other scopes it explains this instead.

Token bucket refills continuously with a separate burst capacity. Rolling window
counts admitted requests in the preceding interval. Fixed window starts with its
first admitted request. Database time and locked counter rows coordinate all app
processes. A request exceeding any applicable limit returns HTTP 429 with
Retry-After and consumes no other applicable quota. Editing a policy starts new
counter state. Rolling quotas cap their configured request count to bound storage.

GET/PUT `/api/v1/{organizations|workspaces|projects|endpoints}/{id}/protection`
require `endpoints.configure` at that resource. PUT includes `expectedVersion` and
`policy`; stale writes return 409. Policies are encrypted with the instance key.
Audit records contain counts, enabled state and version, never condition values.
Child-only administrators receive inherited summaries, not ancestor conditions.
POST to the corresponding `/protection/test` evaluates the draft and ancestors
without running scripts, sending requests or consuming quota. It stops at the
first blocking scope and lists matching rate rules without claiming capacity.

## Reference

The operator vocabulary was checked against Cloudflare's official
[operators](https://developers.cloudflare.com/ruleset-engine/rules-language/operators/),
[expression builder](https://developers.cloudflare.com/ruleset-engine/rules-language/expressions/edit-expressions/)
and [rate-rule parameters](https://developers.cloudflare.com/waf/rate-limiting-rules/parameters/).
This is Payload Bay's own bounded condition tree, not Cloudflare expression syntax
or a promise of Cloudflare operator/plan parity.

## Outgoing HTTP

A route's [flow](flows.md), Code nodes included, cannot make direct HTTP requests; the workerd outbound service stays denied.
A route delivers only through its destination: the flow's **Send to destination** node
sends the event as received or with a body you write, and the destination's delivery retries and fails over without running the
flow again. Discord, Slack and Teams messages and notification modules use a separate restricted HTTP transport.

**Time to live.** A route can set a time to live (`PATCH /api/v1/endpoints/{endpointId}` with `deliveryTtlSeconds`, or Delivery settings on the route overview). It counts from when Payload Bay received the event; a replay gets the full time again, counted from the replay. An event that has not been delivered when it passes is never delivered, also not on a retry or when a Crane reconnects: it fails with reason `expired`. A delivery already in flight finishes.

Instance shared-code pages are unavailable. Customer helpers and middleware
remain within their organization boundary. An instance role alone grants no
customer-code or customer-payload access.
