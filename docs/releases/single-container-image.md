# Single-container image publication

`.github/workflows/single-container-image.yml` builds `deploy/Dockerfile.single`.
It is separate from the [release-candidate workflow](policy.md) and does not
change its gates.

## What runs automatically

On pull requests that touch the image inputs, and on pushed `v*` tags, the
`build-test` job:

1. builds the `linux/amd64` image and loads it locally, never pushing;
2. starts it with `deploy/compose.single.yml` and a throwaway PostgreSQL with
   generated secrets, and waits for the container to report healthy;
3. runs `scripts/release/smoke-single.sh`, which requires the setup page to
   answer 200 and `/api/v1/health` to answer with a JSON body (200, or 401 for an
   anonymous caller);
4. on tags only, also builds `linux/amd64,linux/arm64` (arm64 through QEMU)
   without pushing.

A tag push or pull request never publishes.

## Publishing (maintainer only)

Publishing is manual and protected. The `publish` job runs only when all of the
following hold:

- the workflow was started with `workflow_dispatch` (Actions tab, "Single-container
  image", "Run workflow"), choosing a `v<major>.<minor>.<patch>` tag as the ref;
- the `publish` input is set to `true` (it defaults to `false`);
- the tagged commit is reachable from `master`;
- `build-test` passed for that ref;
- a required reviewer approves the deployment to the `release` environment.

The job pushes `ghcr.io/payloadbay/payloadbay:<version>` (the tag without `v`) for
both architectures with a BuildKit SBOM, `mode=max` provenance, and a GitHub
build-provenance attestation for the pushed digest. It creates no GitHub release
and no floating tag. Only this job holds `packages: write`, `id-token: write` and
`attestations: write`.

## One-time maintainer setup

These settings live in GitHub and are not enforced by the repository files:

1. Create the `release` environment (Settings, Environments).
2. Add required reviewers (at least one maintainer who is not the person
   triggering the run, and enable "Prevent self-review"), and restrict deployment
   branches and tags to `v*` tags.
3. Optionally add a tag ruleset so only maintainers can create `v*` tags.
4. After the first publish, set the `ghcr.io/payloadbay/payloadbay` package
   visibility to public and link it to the repository.

Verify a published image with `gh attestation verify
oci://ghcr.io/payloadbay/payloadbay:<version> --repo payloadbay/payloadbay`.
