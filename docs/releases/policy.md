# Release policy

Payload Bay publishes two container images from one GitHub Release, at the same version: the application (web server, worker and migrations) and the script executor. The landing website and [Crane](https://github.com/payloadbay/crane) are released separately. A preview deployment is not a release.

## Versions and support

Payload Bay is in public beta. Use Semantic Versioning with Git tags, for example
`v0.1.1`. Release notes must identify breaking changes even before 1.0. From 0.1.0
on, [Support and deprecation](support.md) says what counts as breaking, which
releases get fixes and how a feature is retired.

A version with an `alpha`, `beta` or `rc` suffix, for example `v0.2.0-beta.1`, is a
candidate. Increment the suffix for another candidate in the same release series.
Publish candidates as GitHub **prereleases**, never as a stable release or an
unqualified `latest` image. Their APIs, configuration and schemas can change, and a
superseded candidate receives no separate maintenance or security backports.

Operators should upgrade using the documented path and keep recovery backups.
There is no uptime SLA or guaranteed response deadline during the beta.

## Source and validation

The maintainer approves the implementation PR and its exact commit checks before
merge. GitHub CI retains its existing inventory, behavior and per-file coverage
requirements, and is the required merge gate. Husky's pre-push hook runs the quick
static checks only; `bun run check:full` reproduces the complete gate locally. Do not
lower the CI gates to release.

Master CI owns append-only release SQL, including runtime database behavior.
Never use development schema push or synthetic historical test fixtures as an
operator migration. The `Generate Migrations` workflow uses the
`migration-generation` environment's `DEPLOY_KEY`; only `master` may access that
environment. Its dedicated repository write key can bypass branch protections
solely to allow the CI-owned generated SQL commit. GitHub applies this bypass to
all repository deploy keys, so do not add unrelated write keys. Keep key access
out of PR workflows. Revoke the repository key and replace the environment secret
together when rotating credentials or investigating compromise; private keys do
not belong in source, workflow artifacts or release assets.

The generated migration commit must complete its own full CI run. A release tag must
point to a commit on `master` with successful CI. A green feature branch is insufficient.

## Build and publish

Both images are built and published when a maintainer publishes a GitHub
Release. Tags are `v<semver>` with an
`alpha`, `beta` or `rc` suffix for prereleases; a
suffix requires the prerelease flag, and a prerelease never moves `latest`. The
workflow validates the tag, requires its commit to be on `master` with successful
CI, and waits for approval of the protected `release` environment before pushing.
See [single-container image publication](single-container-image.md) for the
procedure, tags and rollback.

Do not rewrite an existing version tag or silently replace its release assets. If a
release is faulty, fix the source and publish a new version.

## Operator upgrades and recovery

Follow [upgrading an existing installation](../deployment/upgrades.md) and
[database recovery](../deployment/backup.md). Take a complete backup before a
schema/image transition, stop the application, start the new images, which migrate the
database first, and verify readiness before resuming traffic. List supported upgrade
origins explicitly in each release. Release history is append-only.

A prior image is not automatically compatible with a newer schema. Roll back
only to an explicitly certified compatible image, or restore the complete prior
database into a separate target with its matching configuration and encryption
key. HTTP effects cannot be undone by database restore. At-least-once delivery
requires receiver deduplication, including after retry, replay and recovery.

## Hosted beta

Start invitation-only with trusted script publishers and operational backups.
Open registration needs the sign-up protection from the
[public instance checklist](../deployment/public-instance.md#open-sign-up) and a
completed security review with its findings fixed.
Platform administration must not grant access to customer project contents;
customer membership remains explicit. Scripts on the hosted instance run
under gVisor (`runsc`). Do not advertise an enterprise-grade sandbox or
Enterprise features that are not built.

Production SMTP, database credentials and encryption/signing secrets remain in
operator secret storage. Disposable preview data, accounts, Mailpit and preview
credentials must never be reused for the hosted instance. Publish no real
customer events in examples or release evidence.

## Security and deprecation

Report vulnerabilities through the
[private security process](https://github.com/payloadbay/.github/security/policy).
Assess affected versions privately and release the fix on the latest supported
line; coordinate disclosure and describe operator action once safe. Do not place
undisclosed exploits or credentials in public release notes.

Document removals and configuration changes in release notes with the exact
replacement and operator action. For prereleases, notice may arrive with the next
one; no compatibility or long-term support promise is implied. Stable releases
follow [Support and deprecation](support.md); changing it requires an explicit
maintainer decision.
