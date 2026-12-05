# Single-container deployment

`deploy/compose.single.yml` runs Payload Bay as one application container plus
PostgreSQL. The container holds the web server and the worker; either process
ending stops the other, so the container restarts as a unit and never serves
requests without a worker. It builds from source with public dependencies and
needs no registry credentials, so any Docker host or a platform such as Coolify
can run it.

Read the limits below before using it.

## What works and what does not

| Feature | Single container |
| --- | --- |
| Stable ingress URL per source, raw body and headers stored before the 2xx | Yes |
| Forwarding to health-checked targets, failover, queueing, replay | Yes, see [forwarding](../api.md) |
| Attempt inspection and manual replay | Yes |
| Scripted ingress and processing (sandboxed executor) | No. The executor is not part of this image |
| Outbound runner and fan-out | Not available yet |

Scripted endpoints need the full [operator installation](README.md), which adds
the executor. Forwarding endpoints do not use it. Because no executor runs here,
there is no script runtime to harden; an instance that must run customer scripts
needs the separate executor service with a hardened runtime, see
[executor modes](executor.md#hosted-deployment-on-coolify).

## Configure

Set these as environment variables or in an env file kept outside Git.

| Setting | Purpose |
| --- | --- |
| `PUBLIC_URL` | External HTTPS origin used for links and sign-in |
| `POSTGRES_PASSWORD` | Database password |
| `BETTER_AUTH_SECRET`, `PAYLOADBAY_ENCRYPTION_KEY`, `PAYLOADBAY_BOOTSTRAP_SECRET` | Independent secrets of at least 32 characters. Keep the encryption key with your backups: stored target headers and secrets cannot be read without it |
| `EMAIL_FROM` | Sender address, on a domain you control and have verified. `SMTP_FROM` is the older name and is still accepted |
| `USESEND_BASE_URL`, `USESEND_API_KEY` | Send through a [useSend](https://usesend.com) server's HTTP API. Selected when the key is set, and takes precedence over SMTP |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` | Send through any SMTP server instead. `SMTP_SECURE` is `true` for implicit TLS (usually port 465) and `false` for STARTTLS (usually port 587) |

Configure exactly one email transport. Sign-in uses one-time codes sent by email,
so mail delivery is required. The useSend path checks that the server is reachable
but cannot check the key without sending a message; a wrong key shows up as a
failed send. A complete, commented example is in [`.env.example`](../../.env.example).

Generate each secret with `openssl rand -hex 24`.

Registration is invitation-only by default. The first owner is created with the
one-time bootstrap secret, see [Create the first owner](../get-started.md#create-the-first-owner).

## Run

```sh
docker compose --env-file /secure/payloadbay.env -f deploy/compose.single.yml up -d --build
```

Put a TLS-terminating reverse proxy in front of port 3000 of the `payload-bay`
service. On Coolify, create a Docker Compose application from this repository,
select `deploy/compose.single.yml`, set the variables above, and assign your
domain to the `payload-bay` service on port 3000. The `postgres` and `schema`
services need no domain.

The container reports healthy once the web server answers. The compose file
sets a read-only root filesystem, drops all capabilities and disables privilege
escalation.

## Schema and upgrades

The one-shot `schema` service runs the same migrator image as the operator stack.
It applies the reviewed release migrations in order: a fresh database is created,
an existing database is upgraded with its data intact, and a second run changes
nothing. It refuses, before changing anything, a database that is newer than the
image or whose migration history is inconsistent, and the application does not
start. Migrations are forward-only; rollback is a restore from backup.

Back up before every upgrade (see [backup](backup.md)) and follow
[upgrading an existing installation](upgrades.md). A database that an earlier build
initialized with the development push has no migration history; the migrator names
that condition and requires an explicit baseline, described there.

## Backup

The data lives in the `postgres` volume. Back it up with the procedure in
[backup](backup.md), together with the encryption key.

## Published image (when available)

The [single-container image workflow](../../.github/workflows/single-container-image.yml)
builds this same image for `linux/amd64` and `linux/arm64`. A maintainer publishes
it manually to `ghcr.io/payloadbay/payloadbay:<version>`, with an SBOM, provenance
attestations and OCI labels (source, version, revision, license `AGPL-3.0-only`).
No `latest` tag is created. Nothing is published until a maintainer runs the
protected publish job; until then build from source as described above. See
[single-container image publication](../releases/single-container-image.md) for the
maintainer procedure.
