# Installation-local API

Payload Bay serves the machine-readable OpenAPI 3.1 document at
`/api/openapi.json` and the interactive Scalar reference at `/docs/api`.
Open **Account menu → API documentation**, or visit the reference URL directly.
The reference renderer, fonts and specification are bundled or served locally.
The same relative URLs work on self-hosted and disposable preview installations.
No external documentation proxy is required.

The reference describes the versioned `/api/v1` product API. Better Auth owns
identity/passkey endpoints under `/api/auth`; receiving URLs under `/ingress`
follow the published ingress script's method, verification and response logic.
They are separate interfaces, not assumed JSON CRUD endpoints.

## Authentication and real effects

Enter a scoped API token in Scalar's Bearer authentication control. Token rights
are intersected with current membership and admission; revocation, expiry and
ancestor access still apply. Documentation does not grant additional rights.
The browser console does not persist entered credentials in local storage.

Create personal keys in account settings; they act as your user with optionally
reduced permissions. Organization, workspace and project keys stay inside their
creation resource. Organization keys may additionally restrict workspaces. No
instance-scoped keys can be created; the creation contract excludes that scope
and the HTTP handler explicitly rejects it.

A first request with a project key:

```sh
curl -H "Authorization: Bearer pb_..." https://payloadbay.example.com/api/v1/projects/<project-id>/endpoints
```

### Errors

Every rejected request returns `{ "error": { "code", "message", "correlationId", ... } }`. `code` is stable; `reason` refines it where it helps a client decide what to do:

| Status | `code`             | `reason`             | Meaning and next step                                                                                               |
| ------ | ------------------ | -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 400    | `invalid_input`    |                      | The body did not match the contract; `fieldErrors` maps each field path to its messages.                            |
| 401    | `unauthenticated`  | `token_revoked`      | The key was revoked. Create a new key.                                                                              |
| 401    | `unauthenticated`  | `token_expired`      | The key expired. Create a new key.                                                                                  |
| 401    | `unauthenticated`  |                      | No credentials, a malformed or unknown key, or inactive instance access.                                            |
| 403    | `forbidden`        | `missing_permission` | The key or person lacks a permission here. `permission` names it and `scope` names the place it was checked in.     |
| 403    | `forbidden`        | `out_of_scope`       | The key belongs to another organization, workspace or project. Use a key created for this place, or a personal key. |
| 404    | `not_found`        |                      | The resource does not exist or is not visible to you.                                                               |
| 409    | `version_conflict` |                      | Someone changed the resource; read it again and retry with the current `If-Match` version.                          |

### Members and invitations

`DELETE /api/v1/members` with `{ "scope", "userId" }` removes a person's direct access to one scope; send `If-Match` with the membership version to avoid removing a grant that changed meanwhile. It needs `members.manage`, or it is your own `userId` (leaving, from a signed-in session only). Removing an owner needs `ownership.transfer`, and the last owner cannot be removed (`409 last_owner`). Access inherited from a parent stays.

`PUT /api/v1/members` changes a person's access to one scope. On the hosted service it can't add somebody who has no access inside the organization yet (`409 invitation_required`): send an invitation, and they join when they accept.

One person can have 5 requests running at the same time. More wait for their turn, and beyond 100 waiting requests the answer is `429 too_many_requests`.

`GET /api/v1/members` is readable with `metadata.read`; inviting, changing and removing still need `members.manage`. Each member carries `inherited_role` and `inherited_from` when a parent scope grants access.

`POST /api/v1/invitations` returns the invitation `url` to the inviter. `POST /api/v1/invitations/{id}/resend` sends a pending or expired invitation again with a new link and a 7 day expiry; the earlier link stops working.

`GET /api/v1/tokens` for an organization, workspace or project lists every key of that scope with `created_by`; `DELETE /api/v1/tokens` revokes any of them for holders of `tokens.manage`. Each key carries `key_prefix` and `key_last_four`, the only readable parts that are stored, and `last_used_at`, which is updated at most every 5 minutes. Keys created before these fields existed return `null` for the first two, and a `last_used_at` of `null` then means that no use has been recorded since.

`PATCH /api/v1/{organizations|workspaces|projects}/{id}` with `{ "name" }` renames; `DELETE` on the same path archives.

### Failure alerts

A new project starts with one notification rule: 5 failed deliveries within 15 minutes, by email to the person who created it. With an API key that is the key's owner. `GET /api/v1/projects/{projectId}/notification-rules` lists it, `PATCH /api/v1/notification-rules/{ruleId}` changes or pauses it and `DELETE` on the same path removes it. Projects in `GET /api/v1/projects` carry `has_alert_rule`, true when an active rule of the project or its workspace covers them.

`GET` and `POST /api/v1/projects/{projectId}/alert-channels` (and the same under `/workspaces/{workspaceId}`) list and add channels. Adding takes `{ "preset", "name", "url" }` with `preset` one of `slack`, `discord`, `teams` or `webhook`. `PATCH /api/v1/alert-channels/{alertChannelId}` takes a new `name`, a new `url` or both. `DELETE` removes the channel, takes it off every rule and returns those `rules`; the rules stay on. Responses never contain the URL, only its `host` for people who manage the channel. A rule posts to the channels in its `alertChannelIds`.

`POST /api/v1/alert-channels/{alertChannelId}/test` sends a sample to one channel. `POST /api/v1/projects/{projectId}/notification-rules/test` (or `/workspaces/{workspaceId}`) sends one through every channel in `channels` (`smtp` for your own email, or a module ID) and `alertChannelIds`, for the thresholds in the body, so it also works before a rule is saved. Both answer with `status` `sent` or `failed` and a `message` per channel. Tests create no incident. They are limited to 5 a minute per person and 15 a minute per project or workspace (`429 test_limit`). Changes and tests need `notifications.rules.manage`.

`POST /api/v1/notifications/{incidentId}/snooze` accepts `minutes` of 15, 60 or 1440. Snoozing hides that incident from your account inbox until expiry. It does
not resolve the incident, change another recipient's inbox, suppress email
subscriptions or mute a later incident. Dismissal remains a separate action.

An existing browser session can also authenticate product API calls. Mutating
cookie requests require a matching `Origin` and `x-payloadbay-csrf: 1`; the local
console supplies the CSRF header, and the browser supplies its origin normally.
The console sends requests only to this installation and rejects redirects. It
does not forward credentials through a hosted proxy or to another server.

**Try request runs the actual API.** It is not the effect-free script test.
Use synthetic data in a disposable preview. Never connect production secrets,
payloads or provider subscriptions to a shared demo.

## Versions, replay and filters

Optimistic updates that require a version use `If-Match: "1"` with the current
quoted positive version. Membership creation has no previous version; an edit
supplies its version. Some commands, such as policy/publication updates, carry
`expectedVersion` in their JSON body instead. Follow the operation's contract.

Replay requires a stable `idempotency-key` of 1–128 characters without control
characters. Repeating the same key/input reuses the operation; changing input
under that key conflicts. A deliberate replay creates new execution history.
It does not overwrite the original request or promise exactly-once HTTP effects.

Event status filters repeat the query key, for example
`state=failed_terminal&state=succeeded`. `delivering` selects events whose
processing script finished while its accepted sends are still being delivered.

`GET /api/v1/events` and `GET /api/v1/projects/{projectId}/events` filter on the server: `q` matches the start of an event ID or execution ID, part of a route name or URL name, or an exact HTTP method (up to 200 characters); `method` keeps one HTTP method; `from` and `to` are ISO timestamps with an offset and bound `receivedAt`; `tab=attention` or `tab=progress` keeps the events the dashboard lists under "Needs attention" or "In progress". `counts=true` adds `counts: { all, attention, progress, capped }` for the same filters without the tab; `capped` is true once more than 10,000 events match, and `all` then stops at 10,000. `POST /api/v1/events/replay-selection` accepts the same filters.

Each listed event carries `status`, the one status the dashboard shows for its latest run: `queued`, `held` (the route is paused), `waiting` (an open run that has not sent anything because no target can take it yet), `retry_wait` (sent, failed and retried automatically), `pending`, `delivered`, `partial`, `failed` (broadcast), `delivery_failed`, `succeeded` (nothing to deliver), `failed_terminal` (the processing script failed), or the ingress outcome for requests that were not accepted. A run that was given up in delivery before any attempt, for example because no target could take it within the destination's time limit, is `delivery_failed`, and `deliveryFailure` carries the reason code (`delivery_time_limit`, `expired`, `target_removed` and so on); it is `null` otherwise. Event details carry the same code per run as `delivery_failure` in `executions`. `nextAttemptAt` is the time of the next try for open runs. `deliveryAttempts`, `failedAttempts` and `deliveredAttempts` count primary attempts over every run, `latestRunAttempts` those of the latest run, and `runs` the number of runs, so a replayed event reports its history and its current result separately. Usage reads require explicit increasing
UTC `from`/`to` bounds. The window includes its start and excludes its end.
Returned counts are decimal strings to retain integer precision.

## Maintaining the contract

`packages/contracts/src/api-operations.ts` explicitly lists the public versioned
HTTP surface. `api-request-schemas.ts` maps commands to the same Zod definitions
used by handlers. `api-query-schemas.ts` uses shared scope, pagination and usage
primitives for recognized filters. `openapi.ts` generates the document without
reading environment credentials, installation configuration or tenant records.

When adding an operation, update its contract and the handler together. The
owning `live-api.test.ts` checks the actual route exports, required path fields,
JSON commands, version/replay headers and GET filters. The API-docs browser owner
checks the local renderer and real console behavior. Register new test owners
in `tests/config/inventory.json`; use scoped runs during development.

JSON Schema cannot express every runtime rule, including permissions,
installation state, cross-field relationships, byte budgets and immutable
publication dependencies. The server still enforces them. Successful response
fields depend on the caller's permissions; the document does not expose internal
tables as an automatically generated public SDK. Private errors use the shared
safe envelope and correlation ID.

A body that does not match the schema returns `400 invalid_input` with `error.fieldErrors`, a map from the field path to the schema's messages, for example `{ "groupId": ["Invalid input: expected string, received undefined"] }`. Submitted values are never echoed.

## Jobs and queues

`GET /api/v1/jobs` requires `jobs.read` at instance scope. A project-level grant
with that name does not grant instance administration. The local API reference
publishes the response schema. The dashboard entry is under Administration and
is hidden without that instance permission.

The response is an operational snapshot: up to 100 platform jobs with active work first, then due-time
order, plus counts of queued/retrying processing executions that are due now,
grouped by numeric priority. Paused routes and future-due retries are excluded
from that backlog. The oldest queued age starts at execution creation; oldest
overdue age starts at its due timestamp. Neither is provider acknowledgement
latency; that unmeasured field is explicitly null. The screen currently refreshes
on request, rather than claiming a live feed. Job payloads and raw upstream
errors are excluded. This read-only view does not cancel, rerun or delete jobs;
event replay/pause remain in their existing event/route flows.

### Editions

Some actions belong to an [edition](editions.md) other than Free. Without a matching license they return `403 edition_required` and `edition` names the one that is needed (`registered`, `business` or `enterprise`):

- giving or inviting with a role other than `owner` (Business), or with `custom` permissions (Enterprise). A preset role sent with other permissions than its own counts as custom. Sending a pending invitation again follows the same rule. Saving a membership unchanged, removing one and accepting an invitation always work.
- `GET /api/v1/audit` (Registered for the last 7 days, Business for the whole history)
- turning on `requirePasskey` for an organization (Registered)

Permissions are checked first, so a caller without access gets the usual `403 forbidden`. `GET /api/v1/me` returns the active `edition`. API keys keep selectable permissions in every edition.

### License

`GET /api/v1/installation/license` needs instance-level `settings.manage` and returns `{ "edition", "license" }`. `edition` is what works right now; `license` is `null` or holds `edition`, `expired`, `holder` and `expiresAt` (both only for an offline license, otherwise `null`) and `online`. For a license that is [checked online](editions.md#how-a-license-is-checked), `online` holds `checkedAt`, `worksUntil` and `ended`; otherwise it is `null`. The key itself is never returned.

`PUT` with `{ "key" }` activates a license and `DELETE` removes it. Both need instance-level `ownership.transfer`. An unreadable or foreign key returns `400 invalid_license`, an expired or ended one `400 license_expired`, a key that is already used on as many installations as it allows `409 license_in_use`, and `503 license_unavailable` means that the license service could not be reached; the current license then stays. Changes are recorded as `license.activated` and `license.removed`.

### Instance audit history

`GET /api/v1/audit` requires current instance-level `audit.read` and at least
the Registered edition, which shows the last 7 days. It returns
newest-first action metadata (actor identifier, operation, scope, resource
identifier and timestamp), never stored diffs or secret values. Project or
workspace audit rights do not grant instance administration. Use `limit` (1–200,
default 50) and the opaque `nextCursor` to page through history. Cursors preserve
timestamp precision and use the record identifier to order simultaneous actions.
The dashboard exposes the same read-only collection under Administration → Audit log.

Filters run on the server, so a match on an older page is found as well, and they combine with paging (send the same filters with `cursor`):

| Parameter              | Meaning                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `scopeType`, `scopeId` | The organization, workspace or project whose log to read (with its children); instance when omitted.                                   |
| `q`                    | Text in the action key (`membership.removed` or "membership removed"), the actor's name or email, or the recorded resource name or ID. |
| `actor`                | One user ID, or `system`.                                                                                                              |
| `operation`            | One action key.                                                                                                                        |
| `scope`                | Only entries recorded on one scope, written `type:id`, for example `project:<id>`.                                                     |
| `from`, `to`           | ISO 8601 times; `from` is inclusive and `to` exclusive.                                                                                |
| `facets`               | `true` adds `facets: { actors, operations, scopes }`, every value in the unfiltered log of the scope, for building filter options.     |

Invalid filters return `400 invalid_input` with `fieldErrors`. The dashboard keeps these filters in the page URL (`q`, `actor`, `operation`, `scope`, `range`).

### Installation configuration and service checks

`GET /api/v1/installation/settings` and `GET /api/v1/health` require current
instance-level `settings.manage`. The operational projection reports
SMTP configured state, enabled OAuth provider names, registration policy,
configured executor mode and request/deadline limits. Credentials, database and
SMTP connection details are excluded. Instance customization (including future app-wide white-labeling) is hidden and
branding writes are disabled until verified enterprise licensing is available.
Installation policy and OAuth editing are documented below; SMTP and infrastructure settings remain deployment-managed. These endpoints do not rewrite deployment environment variables.

Health checks query the installation schema and probe the configured executor's
`/health` with a three-second deadline, a 16KiB response limit and redirects
blocked. The snapshot distinguishes ready, not-ready and unavailable executor
states, and never returns raw upstream errors. Worker health reports whether a heartbeat was recorded within 60 seconds.
SMTP health verifies a connection and authentication, without sending an email;
it does not establish mailbox delivery. Configured `runc`/`runsc` modes are
reported separately for the app and executor, without claiming host attestation.
This administrative snapshot is not an end-to-end readiness or delivery test.

### Readiness for uptime monitors

`GET /api/v1/health/ready` needs no credential, so an external uptime monitor can
watch the parts it cannot reach itself. It answers `200` when the database answers,
a worker heartbeat is from the last 60 seconds and the executor is `ready` or
`disabled`, and `503` otherwise:

```json
{ "ready": true, "checkedAt": "2026-12-20T00:00:00.000Z", "database": "available", "worker": "recent", "executor": "ready" }
```

`database` is `available` or `unavailable`; `worker` is `recent`, `not_seen`, or
`unknown` when the database could not be read; `executor` uses the states above.
On a hosted instance the executor must be observed running under gVisor: one that
answers ready without it is reported `degraded`, and the answer is `503`. The body carries no versions, hosts, errors or configuration;
if the server configuration cannot be read it is only `{"ready":false}`. Answers are
reused for up to five seconds, so frequent requests do not reach the database or
the executor each time.

The dashboard calls publications **Versions** (route sidebar, Build group; older `?section=history` links redirect there). The version that handles new events is the **current** one. Middleware for a route is edited on its own page, linked from the route sidebar and from the Flow.

## Write, test and publish a flow

A route is built as a [flow](flows.md), in the dashboard and through the API alike. Payload Bay generates the code that runs from the flow; there is no API to write that code yourself.

1. Read the flow with `GET /api/v1/endpoints/{id}/flow` and save it with `PUT /api/v1/endpoints/{id}/flow`, with the flow's version in `If-Match` and a JSON body `{ "definition": ... }`. A route whose flow was never saved reports version 0, so its first save sends `If-Match: "0"`. Saving compiles the flow into the two drafts (unchanged drafts keep their version) and returns the new `version`, the flow's `problems`, the `compiled` stage scripts and the drafts' versions and bindings. A flow that cannot be read returns 400 `invalid_flow` with `problems` (`nodeId`, `port`, `message`); a stale version returns 409 `version_conflict`.
   To test a flow, send `POST /api/v1/endpoints/{id}/flow/test` with the `definition` to run (leave it out, or name a `publicationId`, to run a version) and either a stored `eventId` of the route or an `example` request (`method`, `contentType`, `headers`, `body`; its signature isn't checked). Nothing is stored or delivered and code can't reach the network; the response lists the steps the request took, what every node added, the answer the sender would get and what would be delivered. A flow that is broken beyond missing settings returns 422 `flow_invalid`; a flow whose code runs with secrets also needs `code.publish`. `POST /api/v1/endpoints/{id}/flow/message-test` with `{ connection, text }` posts one real message through a chat connection and returns `sent`, the service's `status` and a `message` when it failed. Before saving a connection, `POST /api/v1/projects/{id}/alert-channels/check` with `{ preset, url }` returns `state` (`ok`, `unchecked` when the service can't be asked without posting, or `failed`) and the webhook's `name`; it needs `notifications.rules.manage`.
2. The flow is compiled into two drafts, one per stage. `GET /api/v1/endpoints/{id}/drafts/{ingress|processing}` reads one. `PATCH` on the same address changes only its bindings, with the draft's version in `If-Match` and a JSON body with `sharedBindings` (helper name to shared version id) and `secretBindings` (secret name to secret version id); this is how the Secrets page works. A stale version returns 409. A `body` field is refused with 400 `invalid_input`.
3. When the installation can't run code, testing and publishing a flow that needs it fail with `executor_disabled` or `executor_isolation_required`; `GET /api/v1/me` reports this up front as `scripts: "enabled" | "disabled"`.
4. Publish both drafts as one new version with `POST /api/v1/endpoints/{id}/publications`, sending the route's `expectedVersion`, the `draftVersions` you saved and optionally a `note` (up to 500 characters). `GET /api/v1/endpoints/{id}/publications` lists the versions with `created_at`, `created_by_name` and `note`. Publishing fails with the same executor errors or with compile `diagnostics`; nothing changes then. It fails with 422 `flow_required` on a route whose flow was never saved (a route from before flows: save the flow it opens with once), with 422 `flow_invalid` while the flow has problems, and with 409 `flow_out_of_date` when the drafts no longer match the saved flow (save the flow again). The version stores the flow as `flow_definition`. `GET /api/v1/endpoints/{id}/publications?id=...` returns one version with its code and its `flow_definition`, and needs `code.read`.
5. To roll back, make an older version current with `PATCH /api/v1/endpoints/{id}/publications` and `{ publicationId, expectedVersion }`. If a secret was rotated on the route since that version was published, its old value does not come back: the same scripts and flow go live as a new version that reads the newer secret. The response then carries the new version's `id` and the `secrets` it uses, and `GET /api/v1/endpoints/{id}/publications?id=...` lists them beforehand in `replaced_secrets`. Rolling back does not change the drafts. The dashboard offers to reset both drafts to the version it makes current (on by default), by reading `GET /api/v1/endpoints/{id}/publications?id=...` and saving its flow, or its bodies and bindings as the drafts for a version without one, and shows Undo, which makes the previous version current again and restores the drafts.

## Secrets

`GET /api/v1/secrets?scopeType=...&scopeId=...` lists secret versions visible at that scope. Each version carries `used_by`: the routes whose draft (`draft: true`) or current version (`current: true`) binds it, limited to projects the caller can read; `accepts_until` is set while a route still accepts the version after a rotation. `created_at`, `created_by_name` and `note` say when, by whom and for what a version was stored, `can_manage` whether the caller may rotate and revoke it, and `overlap` until when any route still accepts it and when it was last used. `POST /api/v1/secrets` takes an optional `note` of up to 200 characters, which is stored in readable form, so never put the value in it. `DELETE /api/v1/secrets/{secretId}` revokes one version; the dashboard blocks revoking a version that a current version of a route still uses, and its **Delete secret** action revokes every version owned by that scope. Values are never returned after saving.

### Rotate a secret

`POST /api/v1/secrets/{secretId}/rotate` stores a new version and switches routes to it in one step, without a publish per route:

```json
{
	"value": "the new value",
	"note": "Stripe dashboard, live mode",
	"expectedVersion": 1,
	"endpointIds": ["00000000-0000-4000-8000-000000000000"],
	"overlapSeconds": 86400
}
```

- `secretId` is any version of the secret and `expectedVersion` its newest version number; 409 `version_conflict` means someone else rotated it first. It needs `secrets.manage` where the secret is stored.
- `endpointIds` (up to 200) are the routes to switch. `GET /api/v1/secrets/{secretId}/routes` lists the routes that read the secret with their `version`, whether their `current` version or only their `draft` reads it, and `can_switch`. Routes the caller can't see are only counted in `hidden`.
- Each route gets a new current version with the same scripts, middleware and helpers; only the secret differs. Unpublished script changes stay in the draft, whose binding moves along, so the next publish doesn't bring the old value back. A route whose draft alone reads the secret changes only its draft. Events received before the switch keep the version they arrived with.
- Switching needs `secrets.use` where the secret is stored and `code.publish` on the route's project (`code.edit` if only the draft reads it). Every route switches on its own: `routes` in the response reports `switched`, `draft`, `unchanged` or `failed` with a `code` and `message` for each, and a failed route stays as it was. `POST /api/v1/secrets/{secretId}/switch` with `endpointIds` and `overlapSeconds` moves further routes to a stored version.
- `overlapSeconds` is how long the old value stays valid on those routes: `0`, `3600` or `86400`.

During the overlap a request runs with the new value first. Only if ingress turns it down (a `reject`, an answer with status 400 or above, or an error) it runs again with the old value, and that outcome counts if it is not turned down too. This works for every ingress script and ingress middleware that reads the secret through `ctx.secrets`, without changing the script. A request is stored, rate limited and answered once, and can take up to twice the ingress time limit. The overlap ends by the server's clock. `DELETE /api/v1/secrets/{secretId}/overlap` (needs `secrets.manage`) ends it early for that version on all routes, and revoking the old version ends it as well. A later rotation never extends it.

Limits: a script that accepts a request despite a wrong signature never asks for the old value. Processing scripts always read only the new value. At most four old values are tried per request, newest first.

Publication history supports activation and reversible archival through the same
version-checked PATCH command. Supply `archived: true` to archive, `false` to
restore, or omit it to activate. Active and latest versions cannot be archived;
an archived version must be restored before activation. Archival changes separate
metadata, never the published code or event references. Permanent deletion is not
supported: retained versions are part of recovery and explicit replay history.

### Unused configuration deletion and route overview

`DELETE /api/v1/endpoints/{endpointId}` requires the route's configuration
permission, current admission and `If-Match` expected version. It removes an unused
route only. Event, script publication and related-setting references return 409
`resource_in_use`, stale versions return 409 `version_conflict`, and history is
never cascaded away. Publications whose stages are all native hold no code, so a
route that never published a script can still be deleted. The operator should
pause a used route rather than delete its retained history.

Every route delivers through a target group. `POST /api/v1/projects/{projectId}/endpoints`
needs `groupId` next to `name` and `slug`, and publishes the route at once with empty
(native) stages. A route that has no group yet (created before every route needed one) fails each event with `no_target_group` until a group is chosen.

The create response keeps its snake case keys (`id`, `slug`, `forward_group_id`, ...) and adds `version` (send it as `If-Match` on the next change), `ingressKey` and `ingressUrl`, the receiving URL to give the webhook provider. When the group has no enabled target yet, `warnings` contains `group_has_no_targets`: the route is created, but its events wait until a target is added. `GET /api/v1/endpoints/{endpointId}` also returns `slug` and, for people who may configure the route, `deletable` (false once the route has events or other history, so it can only be paused).

Changes: the earlier script-based destinations (the `/destinations` API and `ctx.destinations`) were removed. They are unrelated to the dashboard's **Destinations**, which are target groups.

`PATCH /api/v1/endpoints/{endpointId}` with `If-Match` renames the route and sets its delivery options: `name` (1 to 100 characters; the slug and receiving URL stay the same), `deliveryTtlSeconds` (1 to 2,592,000, or `null` for no time to live) and `groupId`, the target group the route delivers to. Send any of them. It needs `endpoints.configure`, returns `{ id, name, deliveryTtlSeconds, groupId, version }` and is audited as `endpoint.renamed` and `endpoint.delivery_options`. `GET /api/v1/endpoints/{endpointId}` returns `deliveryTtlSeconds`. An event older than the time to live is never delivered: it fails with reason `expired`. A replay counts from the moment of the replay.

`GET /api/v1/overview?endpointId=<uuid>` applies the same current metadata and token
checks as endpoint access before returning exact route-filtered traffic buckets
and recent executions. `organizationId` or `workspaceId` narrows the numbers to the projects you can read in that organization or workspace; someone with access to a single project there gets the numbers of that project, and a place you have no access to answers `403`. Send at most one of the three filters, otherwise the answer is `400`. Without a filter the
overview covers every project you can read. The filter never broadens access through an instance role.

`GET /api/v1/events` and `GET /api/v1/events/replay-selection` accept `organizationId` next to `workspaceId` and `projectId`. The narrowest of them applies.

## Forwarding to healthy targets

By default (`mode` `single`) a forwarding route delivers each accepted request to
exactly one currently healthy target, which is either an HTTP target or a [Crane target](crane/reference.md)
for a private receiver. It suits an application that runs as several instances at once, such
as a developer machine behind a tunnel plus preview deployments sharing one
database, where instances come and go. A new forwarding route's flow only answers and delivers, so it
needs no executor: every request is accepted with `200 ok` and delivered as
received.

Its [flow](flows.md) can check each request before anything is delivered: verify a
signature, answer a provider's challenge, or refuse it with a Respond node. Only
what the flow accepts is delivered to the group. Nodes after the answer run once
per execution after the event is stored; a **Send to destination** node delivers
the event as received or with a body you write, and **Stop**, **Delete event**
and **Retry later** deliver nothing. Delivery retries and failover reuse that result and do not run
the flow again; a replay runs it again.

By default the group's routing rules decide where an accepted event goes, evaluated
on the request as received. A Send to destination node can name targets instead,
and the event then goes only to the group's targets with that name (several names
are tried in the given order, like failover). The stored routing decision then has
`source` `script`. A named target that is unhealthy or does not exist yet makes the
event wait and retry until the group's time limit; it is never sent to another
target. Routes published before flows that chose targets in their code keep doing
so until their flow is published.

To try a route without an application, use the instance's own test receiver as the `deliveryUrl`: `<PUBLIC_URL>/api/test-receiver` answers every request with `200` and keeps nothing. It works on every installation, see [target addresses](deployment/README.md). The request that was sent shows in the event's delivery attempt, as for any target.

Configuration uses the `destinations.configure` permission; reading uses
`metadata.read`.

In the dashboard a target group is called a **destination**. The names map one to one:

| Dashboard name | API resource | Path                                                                       |
| -------------- | ------------ | -------------------------------------------------------------------------- |
| Destination    | target group | `/api/v1/projects/{projectId}/target-groups`, `/api/v1/target-groups/{id}` |
| Target         | target       | `/api/v1/target-groups/{groupId}/targets`, `/api/v1/targets/{id}`          |
| Route          | endpoint     | `/api/v1/projects/{projectId}/endpoints`, `/api/v1/endpoints/{id}`         |

The dashboard manages the same resources under **Destinations** in a project: create, edit and delete destinations and targets, choose between delivering to the first healthy target or to every target, edit a destination's routing rules (**Routing rules** in the destination's ⋯ menu: conditions, one-target, every-target, random, primary-plus-copy and Crane-first actions, and a default), see each target's state, last check and last status, and connect Crane targets to a Crane (**Connect a Crane**, or **Crane** when adding a target). Each Crane has its own page to rename it, add or remove targets, and replace or revoke its token, which is shown once with a copy button. A route is created from **New route** by choosing its destination under "Delivers to"; a destination that a route uses lists that route. `GET /api/v1/projects/{projectId}/endpoints` and `GET /api/v1/endpoints/{endpointId}` carry `forward_group_id` / `forwardGroupId` (and the group name) for such routes.

| Operation                                                                                                            | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/projects/{projectId}/target-groups`                                                                    | Create a group with an optional `maxWaitSeconds` (60 to 2,592,000, default 86,400), `mode` (`single`, the default, or `broadcast`), `routingRules` and `defaultAction` (see [Routing rules](#routing-rules)). An optional `target` (the body of `POST /api/v1/target-groups/{groupId}/targets`) creates the first target in the same transaction: if it is refused, no group is created.                                      |
| `GET /api/v1/projects/{projectId}/target-groups`                                                                     | List groups with their targets and health state.                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`/`PATCH`/`DELETE /api/v1/target-groups/{groupId}`                                                               | Read, rename or change the time limit, `mode`, `routingRules` or `defaultAction` of, and delete a group. A group that a route uses cannot be deleted.                                                                                                                                                                                                                                                                         |
| `POST /api/v1/target-groups/{groupId}/targets`                                                                       | Add a target. `kind` is `http` (the default) or `crane`.                                                                                                                                                                                                                                                                                                                                                                      |
| `PATCH`/`DELETE /api/v1/targets/{targetId}`                                                                          | Change or remove a target. A target's kind cannot change. A target that a routing rule names cannot be removed (`409 target_in_routing`).                                                                                                                                                                                                                                                                                     |
| `POST /api/v1/targets/{targetId}/test`                                                                               | Send one test event to an HTTP target now, without a route: a JSON body `{"type":"payloadbay.test",...}` with the target's delivery headers and `x-payloadbay-test: true`. Send `{ body, contentType }` to deliver that body instead of the sample. Returns `{ delivered, status, durationMs, body }`, or `{ delivered: false, status: null, error }` with `error` `timeout` or `unreachable`. Nothing is stored as an event. |
| `POST /api/v1/targets/{targetId}/check`                                                                              | Run the target's health check now and return the target with its new health. HTTP targets only; a Crane target answers `409 unsupported_target`.                                                                                                                                                                                                                                                                              |
| `POST`/`DELETE /api/v1/targets/{targetId}/crane`                                                                     | Create (or rotate) and revoke the credential of a Crane target. The token is returned once.                                                                                                                                                                                                                                                                                                                                   |
| `GET`/`POST /api/v1/projects/{projectId}/crane-credentials`                                                          | List, or create one credential for several Crane targets of the project. See [Crane tokens](crane/reference.md#crane-tokens).                                                                                                                                                                                                                                                                                                 |
| `GET`/`PATCH`/`DELETE /api/v1/crane-credentials/{credentialId}`, `POST .../targets`, `DELETE .../targets/{targetId}` | Read, rename or revoke a credential, and add or remove targets without a new token.                                                                                                                                                                                                                                                                                                                                           |
| `POST /api/v1/projects/{projectId}/forward-endpoints`                                                                | Deprecated, use `POST /api/v1/projects/{projectId}/endpoints`. Creates a route that forwards to a group. The response carries `ingressKey`, the stable ingress URL segment.                                                                                                                                                                                                                                                   |

An HTTP target has a `deliveryUrl` (where events are sent), a `healthUrl` (checked with
`GET`), optional `deliveryHeaders` and `healthHeaders` (for example an
authorization header), `position` (priority, lowest first), `healthIntervalSeconds`
(2 to 3600, default 15), `healthTimeoutMs` and `deliveryTimeoutMs`. Header values
are encrypted at rest and never returned; responses only say whether headers
exist. Changing a health check marks the target unhealthy until it passes again.

`healthUrl` is optional: without it the delivery URL is checked, and it keeps following the delivery URL when that changes while both were the same. A check of a separate health URL passes on `2xx`. A check of the delivery URL itself passes on any answer below `500`, since a webhook URL usually refuses a `GET` with `404` or `405` while the application is up.

A Crane target (`"kind": "crane"`) has no health check to configure. It takes
`name`, `position`, `enabled`, an optional `deliveryUrl` (its local URL, the address
its Crane sends to as the Crane's host sees it; `null` removes it),
`deliveryHeaders`, `deliveryTimeoutMs` and `healthIntervalSeconds`, which for this kind is how long the target stays out of
rotation after a failed delivery. Its health is derived from whether its Crane is
connected; every target in `GET` responses carries its `kind`, and a Crane target
adds `crane.state`, `crane.lastSeenAt`, `crane.hasCredential` and
`crane.credentialId`. Only the status of a Crane target's response is kept, never
its body. See
[Crane reference](crane/reference.md).

**Ingress.** The request body bytes and headers are stored in one transaction
before the provider receives `200`. Request protection policies still apply first.

**Delivery.** The first healthy target by `position` receives the stored body
bytes and request headers unchanged (hop-by-hop headers are dropped), so the
receiving application verifies the provider's signature itself. Payload Bay adds
`x-payloadbay-event-id`, `x-payloadbay-delivery-id` (stable for one execution) and
`x-payloadbay-attempt`. Delivery is at least once; receivers deduplicate by the
provider's event id.

| Outcome of a delivery                                                                                                                        | Result                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `2xx`                                                                                                                                        | The event succeeds.                                                                                                               |
| Network error, timeout (for a Crane target: no Crane took the delivery, or it dropped before reporting), `3xx`, `408`, `425`, `429` or `5xx` | The target is marked unhealthy and the next healthy target is tried.                                                              |
| Any other `4xx`                                                                                                                              | The application refused the event. It fails as `target_rejected_<status>`, the target stays healthy and no other target is tried. |

**Waiting.** With no healthy target the event is parked: it waits for delivery
without spending the execution attempt limit, and nothing retries it in the
meantime. As soon as a target it may use is healthy again (a health check passes,
a Crane connects, a delivery hold ends, or a target is added or enabled), every
parked event of that group is resumed, oldest first, in batches. Resuming is not a
replay: the time limits below still count from when the event was received. While
parked, an event has no `nextAttemptAt`. An event that names targets which do not
exist yet is looked up again every few seconds instead. When `maxWaitSeconds` has passed since
it was received, the execution fails with reason `delivery_time_limit`; the event
itself is always kept. A route's time to live (`deliveryTtlSeconds`) also applies: once it has passed the execution fails with reason `expired` instead, even if `maxWaitSeconds` is longer. A replay gets both limits in full again, counted from the moment of the replay, however old the event is; the event's `receivedAt` does not change.

**Inspection and replay.** `GET /api/v1/events/{eventId}` lists every delivery
attempt with its target (name, id and `target_kind`), status and time, and
`POST /api/v1/events/{eventId}/replay` replays the event through the same group, to the targets chosen when it arrived unless `reevaluate` is set (see [Routing rules](#routing-rules)).
The event also returns `routePaused`, `destination` (`{ id, name }` of the group the route delivers to), `nextAttemptAt` and `givesUpAt`, the time after which an open run stops retrying (the shorter of the group's `maxWaitSeconds` and the route's time to live, counted from `receivedAt`, or from the replay when the latest run is one), and `processingScripted`, false when the run's processing stage has no script.

`GET /api/v1/delivery-attempts/{attemptId}` returns the attempt with `targetId` and `url`, the target's current delivery URL (HTTP targets). With `payload.read` it also returns `responseBody` and `request`: `{ method, contentType, headers, body }`, the request as sent with the forwarding headers Payload Bay adds; `body` is base64. Headers configured on the target itself, such as credentials, are never returned.

An attempt that got no HTTP response stores one of these `network_error` codes: `delivery_connection_refused`, `delivery_connection_reset`, `delivery_dns_failed`, `delivery_timeout`, `delivery_host_unreachable`, `delivery_tls_failed`, `delivery_aborted`, or `delivery_network_error` for any other failure and for addresses that are blocked by policy. Crane targets add `crane_unclaimed`, `crane_lease_expired` and `crane_local_delivery_failed`.

**Pause and resume.** `POST /api/v1/endpoints/{endpointId}/pause` and `/resume` with `If-Match` and an empty JSON body need `endpoints.pause` and return `{ paused, version }`. A paused route still receives and accepts requests; its open executions are held and sent when delivery resumes, so they keep their place and are not counted as failed.

### Broadcast mode

A group with `"mode": "broadcast"` delivers every accepted request to **every
enabled target** of the group instead of one, so one provider event can feed, for
example, a staging receiver, a production receiver and a private receiver behind a
Crane. HTTP and Crane targets can be mixed. The default `single` mode is
unchanged.

Each target is its own state machine for the execution, kept in a per-target row
that is created the first time the execution runs (targets added later do not join
an execution already started):

| Target state | Meaning                                                                                                                                                                                                                                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pending`    | Not attempted yet, or waiting for the target to be healthy (an HTTP health check passing, or its Crane connected).                                                                                                                                                                                         |
| `retry_wait` | An attempt failed; the target is retried after an exponential backoff (1 s, 2 s, 4 s, up to 60 s) and once healthy again.                                                                                                                                                                                  |
| `delivered`  | The target answered `2xx`. It is never sent this execution's event again.                                                                                                                                                                                                                                  |
| `failed`     | Final. `final_reason` is `target_rejected_<status>` (a `4xx` other than `408`, `425` or `429`, never retried), `attempts_exhausted` (the execution's attempt limit, counted per target), `delivery_time_limit` (`maxWaitSeconds` passed), `expired` (the route's time to live passed) or `target_removed`. |

Targets are attempted concurrently and retried independently: a failing target
never causes a target that already succeeded to receive the event again, and it
does not delay them. While any target is open, the execution waits (as in single
mode, without spending its processing attempts). The event-level result is
aggregated from the targets:

| Event status | When                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------- |
| `delivered`  | Every target was delivered. The execution is `succeeded`.                                                           |
| `partial`    | Some targets were delivered and the rest failed. The execution is `failed_terminal` with reason `partial_delivery`. |
| `failed`     | No target was delivered. The execution is `failed_terminal` with reason `delivery_failed`.                          |
| `pending`    | At least one target is still open.                                                                                  |

`GET /api/v1/events/{eventId}` adds `deliveryTargets` (one entry per execution and
target, with `state`, `attempts`, `last_status`, `last_error` and `final_reason`) and
`delivery` (`mode`, `status` and target counts for the latest execution; `null`
for single-mode events). Event list items report the aggregate as `deliveryState`
(`delivered`, `partial`, `failed` or `pending`). Every attempt is still listed in
`attempts`, tagged with its target.

**Replay.** `POST /api/v1/events/{eventId}/replay` creates a new execution with
fresh per-target state, so the event is sent to every target again, including
targets that had already received it; the original execution's result is kept.
Replay of only the failed targets is not available. Delivery remains at least
once, so each receiver must deduplicate, for example by the provider's event id.

The replay body takes `publicationPolicy`: `original` runs the version that first ran the event, `current` the route's active version, and `selected` the version named in `publicationId`. The single event replay may omit it and pass `publicationId` alone. `sourceExecutionId` replays a specific earlier run. `POST /api/v1/events/replay` takes `eventIds` (1 to 1,000) and needs `publicationPolicy`; both need an `idempotency-key` and the `events.replay` permission, and both answer once the runs are queued.

Changing a group's `mode` applies to executions that start afterwards; an execution
that already kept per-target state finishes in broadcast mode.

### Routing rules

A group can carry an ordered list of **routing rules** and a **default action**.
They are declarative (no script runs, so they work in hosted mode too) and decide,
for each event, which targets receive it. Without rules a group behaves exactly as
described above: `single` delivers to the first healthy target, `broadcast` to every
target.

`routingRules` is an array of up to 20 rules; the first rule whose condition matches
the event wins. `defaultAction` applies when no rule matches; `null` or omitted
means the group `mode` decides. Both are sent on create (`POST`) and update
(`PATCH`) and returned on every read, and every write that changes them increments
the group `version`. A `PATCH` that omits them keeps them.

```json
{
	"routingRules": [
		{
			"name": "Preview 42",
			"when": { "source": "header", "field": "x-preview", "operator": "equals", "value": "42" },
			"then": { "type": "target", "target": "<target id>" }
		},
		{
			"when": { "source": "body", "field": "pull_request.number", "operator": "exists" },
			"then": { "type": "primary_copy", "primary": "<production id>", "copies": ["<crane id>"] }
		}
	],
	"defaultAction": { "type": "first_healthy", "preferKind": "crane" }
}
```

**Conditions** (`when`, one per rule):

| `source` | `field`                                                     | Meaning                                                                                    |
| -------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `header` | A header name (case-insensitive).                           | The request header of the stored event.                                                    |
| `route`  | Not used.                                                   | The route's slug, the `slug` of the ingress route that received the event.                 |
| `body`   | A JSON path such as `pull_request.number` or `items[0].id`. | A field of the stored request body, parsed as JSON. A body that is not JSON has no fields. |

`operator` is `equals`, `not_equals`, `contains` or `exists` (`exists` takes no
`value` and is not available for `route`). Comparisons are case-sensitive text
comparisons: numbers and booleans compare as their JSON text, and a JSON array
`equals` or `contains` when one of its items does. A missing header or field never
`equals` or `contains` anything, `not_equals` is true for it, and `exists` is false
for it and for JSON `null`.

**Actions** (`then` and `defaultAction`):

| `type`           | Effect                                                                                                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `first_healthy`  | The first healthy target by `position`, with failover (the `single` behaviour). `preferKind` (`crane` or `http`) tries targets of that kind first, so `"preferKind": "crane"` means "the connected Crane, otherwise the next healthy target". |
| `target`         | Exactly one named target (`target` is its id). The event waits for that target; it never moves to another one.                                                                                                                                |
| `all`            | Every enabled target, each with its own state and retries (the `broadcast` behaviour).                                                                                                                                                        |
| `random_healthy` | One target picked at random among the healthy enabled targets (optionally only among `targets`, a list of ids).                                                                                                                               |
| `primary_copy`   | `primary` receives the event like a single target. Each of `copies` (1 to 5 other targets) also receives it as an independent copy.                                                                                                           |

**Prefer a connected Crane.** Targets are tried in `position` order, so a Crane
target with the lowest position is already preferred while it is connected (its
health is its presence). To say it explicitly, independent of positions, use
`{ "type": "first_healthy", "preferKind": "crane" }`; in the dashboard this is
**Try first: Crane targets, when connected** under the group's routing.

**Copies.** A copy is a separate execution of the same event, with its own queue
entry, delivery attempts, retries and result, labelled `role: "copy"` and sent with
an extra `x-payloadbay-delivery-role: copy` header. It follows the group's
`maxWaitSeconds` and the execution attempt limit, like any delivery. A copy never
affects the event: the event status, `deliveryState`, delivery counts, the
`executions` that decide it and the provider's response come from the primary only,
so a copy that fails, retries or hangs cannot delay or fail the primary. A copy to a
disabled target is skipped. Copies are still delivered at least once, and each copy
counts as an execution in usage, like a replay.

**The decision is made once.** When an event is accepted, the group's rules are
evaluated and the result is stored with the event as `routing_decision`
(returned as `routing` by `GET /api/v1/events/{eventId}`): which rule matched
(`ruleIndex`, `ruleName`, or `source` `default`/`mode`), the `action`, the chosen
`targets` and `copies`, and the group `version` it was made under. Later changes to
the rules never move an event that already arrived. `GET /api/v1/events/{eventId}`
also returns `copies` (each copy's execution and state), tags every execution and
attempt with `role` (`primary` or `copy`), and attempt lists carry `role` too.

- Targets are chosen when the event arrives, using the health at that moment. For
  `random_healthy` with no healthy target, the pick is made by the worker the first
  time a target is healthy, then kept.
- A `target`, `random_healthy` or `primary_copy` primary that becomes unhealthy
  waits (up to `maxWaitSeconds`); it does not fall back to another target.
- `all` lists the enabled targets at accept time. `first_healthy` is evaluated when
  the delivery runs, like `single` mode.

**Replay.** `POST /api/v1/events/{eventId}/replay` and `POST /api/v1/events/replay`
re-use the stored decision, including its copies, by default, so a replay goes to
the same targets as the original. Send `"reevaluate": true` to apply the group's
current rules to the stored event instead; the new decision is stored with the new
execution (the event keeps its original one). `reevaluate` is part of the replay's
idempotency check, and `409 routing_unavailable` is returned for a route that does
not forward to a group. The ingress script does not run again on replay, so a
re-evaluated replay of an event whose target the script chose follows the group's
rules instead.

**Validation.** Writes are rejected with `400 invalid_routing` or a validation error
when: there are more than 20 rules; a header name is not a valid HTTP token; a body
path is longer than 200 characters, has more than 10 parts or contains characters
other than letters, digits, `_`, `$`, `@`, `-` and `[n]` indices; a `value` is empty
or longer than 1000 characters; `exists` has a `value` or another operator has none;
`copies` is empty, has more than 5 entries, repeats a target or contains the
primary; a referenced target is not in the group; or an unknown field is present.
A new group has no targets yet, so rules that name targets are added with `PATCH`
after the targets exist. Rules are not scripts and read only the stored headers and
body; they never run user code.

## Installation configuration

`GET /api/v1/installation/settings` returns public operational settings and a
versioned `configuration` containing OAuth client IDs and `secretConfigured`
flags. It never returns saved client secrets. Instance `settings.manage` is
required for both reading and updating this configuration.

`PUT /api/v1/installation/settings` accepts a versioned partial settings update.
Supported policy keys are `registrationPolicy`, `eventRetentionDays`, `bodyLimit`,
`headerLimit`, `ingressDeadlineMs`, `processingDeadlineMs`, `httpTimeoutMs`,
`maxAttempts`, and `otpRequestLimit`; OAuth updates use `settings.oauth`.
Omitted policy keys keep their current values. All values are validated against
shared Zod bounds; unknown keys (including SMTP/infrastructure) are rejected.
Default retry counts apply to newly received executions. Existing executions and
replays retain their pinned retry count. Sign-in request limits apply per email
in a five-minute window. Defaults are safe constants until saved; legacy policy
environment variables do not override database values. Every web request and new
worker task reads the saved policy; retention producers recheck it each minute.

For example: `{version: 0, settings: {registrationPolicy: "organization"}}`.
A provider update uses `{version, settings: {oauth}}`.
Provider keys come from the shared `oauthProviderNames` catalog. Supply `clientId` and
`clientSecret` when adding an application. For the same client ID, omitting the
secret preserves its stored value. Omit a provider from `oauth` to disable it.
A stale version returns 409. OAuth configuration is encrypted with the existing
instance encryption key and reloaded by each web process when its revision
changes. Existing sessions remain valid. Client IDs/secrets are managed only in
the database; legacy `GOOGLE_CLIENT_*`/`GITHUB_CLIENT_*` environment settings do
not configure runtime providers.

SMTP has one separate source: deployment environment variables. Its host,
credentials and sender cannot be overwritten through this API. Keep the instance
encryption key outside the database and include it in the operator backup plan.

## Organization passkey policy

`GET`/`PUT /api/v1/organizations/{organizationId}/security` require that
organization's `members.manage` permission. Updates carry `{version,
requirePasskey}`. Enabling it needs at least the Registered edition; an enabled policy
stays without one and can always be disabled. An administrator must register their own passkey before
enabling the policy. Members without one receive no permissions in that
organization or its descendant workspaces/projects, but can still reach account
settings to enroll. Instance administration does not bypass the policy or grant
customer membership. The database prevents deletion of a member's last required
key; disable the policy or register another key first.

This policy requires enrollment; it is not session-level two-factor or a
passkey challenge after each email login. Passkey registration requires HTTPS
outside local development. It depends on the relying-party hostname and the
server-side credential record. Disposable previews reset those records on clean
rebuild, so an authenticator's saved credential cannot sign in after that reset.

The dashboard provider catalog matches all 36 built-in providers in the pinned
Better Auth version. Provider labels are shared with sign-in. Cognito requires
its AWS hosted domain, region and user-pool ID; Microsoft optionally accepts a
tenant ID; PayPal and Salesforce expose their environment selection. TikTok's
client key maps to the runtime's clientKey option. Custom OIDC issuers and
provider-specific advanced options are not implicitly accepted as arbitrary
JSON. Actual provider sign-in still requires a valid provider application and
callback registration. SMTP remains environment-only.

### Sign-in code throttling

`POST /api/auth/email-otp/send-verification-otp` has a durable per-email
30-second cooldown in addition to the configured request limit per five minutes
(default5). Concurrent requests across web instances share the same PostgreSQL
reservation. A blocked request returns HTTP429 with `Retry-After` in seconds and
a generic `rate_limited` error. Known and unknown addresses follow the same
response policy. Initial owner-code requests share the quota and cooldown.
Addresses without access additionally share a budget of 200 per five minutes;
people who have access are never refused because of it. With a
[client address header](deployment/public-instance.md#open-sign-up) one network
can request 20 codes per five minutes. With a security check configured, the
request needs a solved token in `x-captcha-token`; without one it returns HTTP403
`captcha_required` or `captcha_failed`, or HTTP503 `captcha_unavailable`.
The login UI disables code requests/resends until the deadline, retains the
countdown across same-tab reloads, and still allows verification of a received
code. Browser countdowns are feedback; server enforcement is authoritative.
