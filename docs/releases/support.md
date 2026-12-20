# Support and deprecation

This page says which Payload Bay releases get fixes, what counts as a breaking change, and how a feature is retired before it is removed. It applies from 0.1.0 on; alpha, beta and rc versions stay as described in the [release policy](policy.md).

## Versions

Payload Bay uses Semantic Versioning. Until 1.0 the first number that isn't zero counts as the major version, the way Cargo reads 0.x versions: 0.1.0 to 0.1.5 never breaks anything, 0.2.0 may. From 1.0 on it is the first number as usual.

- **Patch** (`0.1.1` to `0.1.2`, later `1.4.1` to `1.4.2`): fixes and additions. No new configuration is required, nothing a client relies on changes, and a database migration only adds.
- **Breaking** (`0.1` to `0.2`, later `1.x` to `2.0`): may remove what was deprecated and make other breaking changes. Each one is listed in the release notes with the exact replacement and what the operator has to do. A breaking release always comes with a migration path: database changes run as migrations on start, and saved data such as routes and flows is converted, never dropped.

We avoid breaking changes. When one is needed, it waits for the next breaking release.

## What is covered

These are the public contract. A change that forces their users to change something is breaking.

| Surface     | Covered                                                                                                                                                                                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP API    | Operations under `/api/v1` that the OpenAPI document lists, their request fields, response fields, status codes, error `code` and `reason` values and permissions. Adding an optional request field, a response field, an operation or a new `reason` is not breaking. |
| Ingress     | Ingress URLs of existing routes keep working and keep their answers.                                                                                                                                                                                                   |
| Delivery    | The request a target receives: method, body bytes and the documented `x-payloadbay-*` headers. At-least-once delivery stays the guarantee.                                                                                                                             |
| Flows       | Flow definition version 1, its node types and the expressions in `{{ }}`. A saved flow keeps opening, compiling and behaving the same. A published version keeps running as it was published.                                                                          |
| Code        | What a Code node, middleware and shared code can read and return, as documented.                                                                                                                                                                                       |
| Crane       | The Crane endpoints and their messages, see [Crane compatibility](#crane-compatibility).                                                                                                                                                                               |
| Operation   | Image names, documented environment variables, the documented ports and volumes, and the upgrade path in [Upgrading](../deployment/upgrades.md).                                                                                                                       |
| Permissions | The meaning of a documented permission. A role never silently gains or loses access, except to close a security hole.                                                                                                                                                  |

Not covered, and may change in any release:

- Operations the OpenAPI document leaves out (the dashboard's own operations such as bootstrap, onboarding, overview and account deletion).
- The dashboard's screens, wording, layout and addresses. Old addresses redirect where it is cheap to do so.
- Database tables, columns and SQL. Only the migrator may change the database; reading it directly is at the operator's own risk.
- The code Payload Bay generates from a flow.
- Anything under `docs/internal/`, preview deployments and test fixtures.
- Log lines and metric names unless a document lists them as stable.

## Fixes

- Fixes go into the newest release line and ship as its next patch. Upgrading to the newest patch is how you get them; a published version is never replaced.
- After a breaking release, the line before it gets security fixes for 3 months. Those come from a `release/<line>` branch (for example `release/0.1`) that is created from the line's last tag only when such a fix is needed.
- There is no uptime or response time promise for self-hosted installations.

Upgrading is supported from any stable release to any newer one in a single step: every image carries all migrations in order. Read the notes of every release in between, and back up first.

## Deprecation

A feature can be deprecated in any release and is removed only in a breaking release.

1. **Announce:** the release notes and the matching page in `docs/` name the feature, the replacement and the breaking release that removes it at the earliest.
2. **Mark:** a deprecated API operation or field is marked `deprecated` in the OpenAPI document and answers with a `Deprecation` header, and with a `Sunset` header once the removing release is planned. A deprecated environment variable still works and logs one warning at start. The dashboard shows a notice where the feature is used.
3. **Remove:** only in a breaking release, listed under breaking changes with its replacement.

A security problem can shorten this. The release notes then say why, and the change still ships as a new version.

Currently deprecated: `POST /api/v1/projects/{projectId}/forward-endpoints`, replaced by `POST /api/v1/projects/{projectId}/endpoints`.

## Crane compatibility

Payload Bay keeps working with the Crane releases that were current at the previous two release lines. A Crane release states the oldest Payload Bay version it needs. A protocol change that older Cranes can't follow is a breaking change.

## Database

Migrations only move forward, and a patch release only adds to the schema. Running an older image against a newer database is not supported; rollback means restoring the backup, as described in [Upgrading](../deployment/upgrades.md#rollback).
