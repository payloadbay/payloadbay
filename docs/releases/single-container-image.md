# Single-container image publication

`.github/workflows/single-container-image.yml` builds `deploy/Dockerfile.single`
(the application, which also applies the schema migrations on start) and
publishes it to the public GitHub Container Registry when a GitHub Release is
published. There is no separate migrator image. The same workflow also publishes the
script executor image (`deploy/Dockerfile.executor`, target `runner`) at the same
version, which the [stacks with scripts](../deployment/executor.md#self-hosted-stack-with-scripts-published-images) use. The [release policy](policy.md) describes what a release promises.

## Naming

The naming is inspired by [Uptime Kuma](https://github.com/louislam/uptime-kuma):
the release title equals the tag, the GitHub prerelease flag follows the version
suffix, and images carry the exact version, a major tag and a channel tag.

| Item                      | Format                                                                                                  | Example                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Git tag and release title | `v<major>.<minor>.<patch>` or `v<major>.<minor>.<patch>-<channel>.<n>`, channel `alpha`, `beta` or `rc` | `v0.1.0-alpha.1`                   |
| Image tag                 | the tag without `v`                                                                                     | `0.1.0-alpha.1`                    |
| GitHub release            | prerelease if and only if the tag has a suffix                                                          | alpha, beta and rc are prereleases |

The workflow accepts only
`^v\d+\.\d+\.\d+(-[a-z]+\.\d+)?$` with the channel restricted to `alpha`, `beta`
and `rc`, and refuses a release whose prerelease flag disagrees with the suffix.

The application image is `ghcr.io/payloadbay/payloadbay` and the executor image is
`ghcr.io/payloadbay/payloadbay-executor`. Both get these tags, computed once and
applied to each image:

| Release          | Tags pushed                   |
| ---------------- | ----------------------------- |
| `v0.1.0-alpha.1` | `0.1.0-alpha.1`, `alpha`      |
| `v0.1.0-beta.2`  | `0.1.0-beta.2`, `beta`        |
| `v1.0.0-rc.1`    | `1.0.0-rc.1`, `rc`            |
| `v1.4.2`         | `1.4.2`, `1.4`, `1`, `latest` |

- A prerelease never gets `latest`, a `<major>` or a `<major>.<minor>` tag.
- A floating tag moves only when the release is the newest in its line: a patch
  for an older line (`v1.3.9` after `v2.0.0`) does not move `latest` or `1`, and an
  older prerelease does not move its channel tag.
- An exact version tag is never overwritten. The publish job checks both images
  before pushing either and stops if one version already exists; publish a new
  version instead.
- There is no `nightly` image.

Operators should pin the exact version, preferably with its digest. Floating tags
(`alpha`, `1`, `latest`) can change under a running installation.

## What runs automatically

On pull requests that touch the image inputs, and on manual runs of the workflow
(Actions, "Single-container image", "Run workflow", which is a dry run and has no
option to publish), the `build-test` job runs once per architecture on a native
runner (`linux/amd64` on pull requests; `linux/amd64` and `linux/arm64` on a
release or a manual run, with no emulation). Each run:

1. builds the image for its architecture and loads it locally, never pushing;
   it builds the executor image the same way and runs
   `scripts/release/smoke-executor.sh` against it under ordinary Docker: the executor
   must start in self-hosted mode, and in hosted mode it must refuse to start on
   `runc` and when `runsc` is configured but gVisor is not observed. It then starts
   `deploy/compose.scripts.image.yml` with both images and waits until all services are healthy;
2. starts it with `deploy/compose.single.yml` and a throwaway PostgreSQL with
   generated secrets, and waits for the container to report healthy;
3. runs `scripts/release/smoke-single.sh`, which requires the setup page to
   answer 200 and `/api/v1/health` to answer with a JSON body (200, or 401 for an
   anonymous caller);
4. caches the built layers per architecture, so the `publish` job of the same
   release does not build them again.

These checks do not run gVisor and do not prove isolation. After the images are
published, the hosted instance's host is checked with
`scripts/deploy/verify-gvisor-host.sh`, see
[installing gVisor](../deployment/executor.md#installing-gvisor-on-a-docker-host).

A pull request, a tag push or a manual run never publishes.

## Release procedure (maintainer only)

1. Merge the change to `master` and wait for CI on that exact commit to succeed.
   Confirm the changelog, known limitations and any breaking change.
2. Create the release from a new tag on that commit: in GitHub, Releases, "Draft
   a new release", choose "Create new tag on publish" with target `master` (or a
   tag you already created on the commit), tag `v<version>`, title equal to
   the tag, "Generate release notes" (categories come from `.github/release.yml`),
   edit the notes, and tick "Set as a pre-release" for any tag with a suffix.
   With the CLI:
   `gh release create v<version> --target <full-sha> --title v<version> --generate-notes --prerelease`
   (leave out `--prerelease` for a stable version).
3. Publishing the release starts the workflow. The `validate` job requires the
   tag format, a matching prerelease flag, a tagged commit that is on `master`,
   and a successful `CI validation` check run for that commit. In parallel the
   `build-test` job builds and smoke-tests the images without pushing.
4. The `publish` job then waits for approval of the protected `release`
   environment. Review the run and approve it in the run page ("Review
   deployments"). Nothing is pushed before this approval.
5. After approval the job assembles the application and executor images for
   `linux/amd64` and `linux/arm64` from the layers the build jobs cached (a cache
   miss rebuilds that layer, arm64 through QEMU), pushes the tags above with a BuildKit SBOM and
   `mode=max` provenance, adds a GitHub build-provenance attestation for each
   digest, and writes both pushed digests to the run summary.
6. The first time only: GHCR creates each package as private. In the organization's
   packages, open the `payloadbay` and `payloadbay-executor` packages, link each to the
   repository if it is not already, and set the visibility to public (Package
   settings, Danger Zone, Change visibility). This cannot be done from the
   workflow and stays public afterwards.
7. Verify the images (below), then pin the hosted instance to both digests from the
   run summary (`PAYLOADBAY_IMAGE` and `PAYLOADBAY_EXECUTOR_IMAGE` of
   `deploy/compose.hosted.image.yml`) and redeploy; see the
   [hosted stack](../deployment/executor.md#hosted-stack-with-gvisor-published-images).
   A stack without scripts uses
   [deploying a published image](../deployment/single-container.md#deploy-a-published-image).

If validation or the build fails, nothing is published. Delete the release and its
tag, fix the cause on `master` and release a new version; never reuse a version
whose images were pushed.

The workflow only publishes images. It does not edit the release, create tags or
upload assets.

## Verify

```sh
gh attestation verify oci://ghcr.io/payloadbay/payloadbay:<version> --repo payloadbay/payloadbay
gh attestation verify oci://ghcr.io/payloadbay/payloadbay-executor:<version> --repo payloadbay/payloadbay
docker buildx imagetools inspect ghcr.io/payloadbay/payloadbay:<version>
docker buildx imagetools inspect ghcr.io/payloadbay/payloadbay-executor:<version>
```

The image labels carry the source repository, version, revision and the license
`AGPL-3.0-only`.

## Pin a version or a digest

Operators set `PAYLOADBAY_IMAGE` for
`deploy/compose.single.image.yml` to a release, either by version or by
version and digest:

```text
ghcr.io/payloadbay/payloadbay:<version>
ghcr.io/payloadbay/payloadbay:<version>@sha256:<digest>
```

The digest form cannot change under a running installation, even if a tag were
moved. Take the digests from the publish run summary. The hosted stack also takes
`PAYLOADBAY_EXECUTOR_IMAGE` (`ghcr.io/payloadbay/payloadbay-executor:<version>@sha256:<digest>`);
always pin the application and executor images to the same release.

## Rollback

Images are immutable per version, so a rollback is a redeploy of an earlier one.

1. Back up first. Migrations are forward-only and a database that is newer than
   the image is refused, so an older image works only against a database the older
   version created or one restored from a backup taken before the upgrade
   (see [upgrades](../deployment/upgrades.md) and [backup](../deployment/backup.md)).
2. Set `PAYLOADBAY_IMAGE` (and, for the hosted stack, `PAYLOADBAY_EXECUTOR_IMAGE`)
   to the earlier version (or its digest) and redeploy.
3. A bad release stays published for history. Mark the GitHub release as a
   prerelease or edit its notes with the problem and the version to use instead,
   and publish a fixed new version. Do not move or delete an image tag that
   operators may have pinned.

If a floating tag (`latest`, `1`, `alpha`) points at a bad release, publish the
fixed version; it moves the tag. Pinned operators are unaffected.

## One-time maintainer setup

These settings live in GitHub and are not enforced by the repository files:

1. Create the `release` environment with the maintainers as required reviewers
   and deployment tags limited to `v*`. With a single maintainer, leave "Prevent
   self-review" off: the person who publishes the release is the only possible
   approver, and enabling it would block every release. The gate then protects
   against an accidental or unexpected publish, not against a compromised
   maintainer account. Add a second reviewer and enable "Prevent self-review"
   once there is one.
2. Add a tag ruleset so only maintainers can create or delete `v*` tags.
3. After the first publish, make both GHCR packages (`payloadbay` and `payloadbay-executor`) public once (procedure step 6: set each package public and link it to the repository).
