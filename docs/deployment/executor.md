# Executor deployment modes

Payload Bay runs configured scripts in an executor whose runtime is chosen at deployment time.

PAYLOADBAY_EXECUTOR_RUNTIME defaults to runc (Standard Docker isolation). runsc selects gVisor and kata selects Kata Containers for the executor container only; a hosted deployment requires one of the two. Compose/Coolify chooses the runtime before the container starts. Set the optional variable before first deployment, or after installing/registering runsc on the Docker host and then recreate/redeploy. Installing a runtime alone or restarting an existing container does not change its runtime. No required host setup for default deployment and no Docker socket inside the app.

Verified 2026-10-14: default `bun run sandbox:check` starts the runtime image as non-root under ordinary Docker. Explicit runsc on this host fails the host-side preflight with instructions to install/register it or set the variable back to runc. Direct Compose creation independently returns `unknown or invalid runtime name: runsc` before the executor starts. No fallback or delayed first-event container provisioning. Actual gVisor execution/resource guarantees remain unverified on this host; that is not a blocker for the approved trusted-publisher standard mode.

Instance settings expose executor readiness separately from configured mode. The notification inbox provides a dismissible standard-mode notice for instance administrators. Configured runsc is not host attestation and does not produce a verified-security badge. Additional gVisor isolation remains optional.

The executor image contains the supervisor, bounded compiler and workerd. Route scripts cannot fetch; a route delivers only through its target group, after its processing script returns. Notification modules use a separate restricted HTTP transport. User code controls complete/retry/fail.

Default executor protections remain non-root/read-only base filesystem, dropped capabilities, no-new-privileges, bounded resources/scratch, no host mounts or app credentials, separate executor process/container and scoped broker access. All publishers must be trusted by the instance operator; standard Docker is not advertised for hostile tenants, and a hosted instance refuses to run scripts on it. Hardened runtimes need their own deployment/compatibility tests on the real host.

References: https://docs.docker.com/reference/compose-file/services/#runtime and https://gvisor.dev/docs/user_guide/quick_start/docker/ .

## What isolates a script today

User scripts do not get a container each. The executor is one long-lived service
container; inside it, every execution runs in its own short-lived `workerd`
process (a V8 isolate runtime). Layers, from the inside out:

| Layer                          | Where it is set                                                                            | What it does                                                                                                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Isolate and no ambient network | `apps/executor/src/workerd-config.ts`, `supervisor.ts`                                     | `globalOutbound` is `deny`. The only way out is a loopback bridge run by the supervisor. Direct `fetch` is refused outside the notification stage; notification fetches pin DNS and block private, link-local and special addresses |
| Per-execution limits           | `supervisor.ts`                                                                            | Deadline (100 ms to 60 s), memory watchdog (256 MiB default), request, response, log and result byte limits, fetch quota, concurrency of 2 for ingress and for processing                                                           |
| Non-root user                  | `deploy/Dockerfile.executor`                                                               | Runs as `node`                                                                                                                                                                                                                      |
| Container hardening            | `x-restricted` in `deploy/compose.scripts.image.yml` and `deploy/compose.hosted.image.yml` | Read-only root filesystem, `cap_drop: ALL`, `no-new-privileges`, 128 MiB tmpfs, `pids_limit: 256`, `mem_limit: 1g`. Docker's default seccomp and AppArmor profiles apply; no custom profile is shipped                              |
| No secrets or mounts           | The same files                                                                             | No host mounts and no Docker socket. The executor holds only its own bearer token; the broker token is supplied per request                                                                                                         |
| Service boundary               | The same files                                                                             | Separate service, not published on a host port. It shares a network only with `payload-bay` and has no route to PostgreSQL                                                                                                          |

The container runtime (`runc` unless changed) is the last layer. With `runc`, a V8
or `workerd` escape reaches the host kernel through the syscall interface. gVisor
and Kata put a user-space kernel or a microVM in between; this page calls those
hardened runtimes.

## Executor runtime setting

`PAYLOADBAY_EXECUTOR_RUNTIME` selects the Docker runtime the executor container
starts with. These are the only accepted values:

| Value            | Meaning                     |
| ---------------- | --------------------------- |
| `runc` (default) | Ordinary Docker containment |
| `runsc`          | gVisor                      |
| `kata`           | Kata Containers             |

The app, worker and executor all validate the value, and an unknown value stops
startup; it is never passed through to Docker. The same variable feeds the Compose
`runtime:` key and the executor's reported `configuredMode`. The name must match a
runtime registered in the Docker host's `daemon.json`, so register Kata under the
name `kata`. This reports configuration, not attestation.

`PAYLOADBAY_DEPLOYMENT_MODE` decides whether `runc` is acceptable:

| Mode                                 | `runc`                                      | `runsc` or `kata`                                |
| ------------------------------------ | ------------------------------------------- | ------------------------------------------------ |
| `self-hosted`                        | Allowed. Warning notice, health `standard`  | Allowed. Informational notice, health `hardened` |
| `hosted` (also the value when unset) | Refused. Critical notice, health `degraded` | Allowed. Informational notice, health `hardened` |

A hosted instance without a hardened runtime fails closed. The worker refuses to
start, the web app returns `executor_isolation_required` (503) for compile, test,
publish and ingress script calls, the executor refuses to start when it is given
`PAYLOADBAY_DEPLOYMENT_MODE=hosted`, and the installation health page shows the
executor as degraded. Nothing falls back to `runc`.

The "Scripts use ordinary Docker containment" notification stays in the inbox for
instance administrators in every mode. It states the configured mode. It is a
warning on `runc` when self-hosted, critical on hosted `runc`, and informational
with a hardened runtime (subject "Scripts run under gVisor (runsc) containment").
A change of mode starts a fresh notice, so an old dismissal does not hide a new
state.

## Installing gVisor on a Docker host

This is a host change made by the host administrator. Registering a runtime adds
the name `runsc` and leaves the default runtime (`runc`) unchanged, so existing
containers are not touched; only a container that asks for `runtime: runsc` uses
gVisor. Nothing in Payload Bay needs a Docker socket.

1. Record the current state and keep a rollback copy:

   ```sh
   docker info --format 'runtimes={{json .Runtimes}} default={{.DefaultRuntime}} live-restore={{.LiveRestoreEnabled}}'
   sudo cat /etc/docker/daemon.json
   sudo cp -a /etc/docker/daemon.json /etc/docker/daemon.json.pre-runsc 2>/dev/null || true
   ```

2. Download a dated gVisor release (not `latest`, so the install is reproducible;
   find the current one on https://gvisor.dev/docs/user_guide/install/) into an
   empty directory and verify its checksum before extracting. The `.bz2` archive
   needs no extra package; the `.zstd` archive needs `zstd`.

   ```sh
   set -euo pipefail
   GVISOR_RELEASE=20261130.0   # example: use the release you reviewed
   URL=https://storage.googleapis.com/gvisor/releases/release/${GVISOR_RELEASE}/$(uname -m)
   WORK=$(mktemp -d) && cd "$WORK"
   curl -fsSLO "${URL}/gvisor.tar.bz2" -O "${URL}/gvisor.tar.bz2.sha512"
   sha512sum -c gvisor.tar.bz2.sha512          # must print: gvisor.tar.bz2: OK
   tar -tvjf gvisor.tar.bz2                     # runsc, containerd-shim-runsc-v1 and gvisor-bin/
   ```

   The checksum file comes from the same server as the archive. Also compare it
   with a value you recorded from a second source, or use the signed APT
   repository from the vendor page instead.

3. Install the binaries together and register the runtime:

   ```sh
   sudo tar -xjf gvisor.tar.bz2 -C /usr/local/bin
   runsc --version
   sudo /usr/local/bin/runsc install            # merges the runtime into /etc/docker/daemon.json
   sudo systemctl reload docker                 # re-reads runtimes without restarting containers
   docker info --format '{{json .Runtimes}}'    # must list runsc
   ```

   `runsc install` adds this entry; write it by hand if you manage `daemon.json`
   yourself, and validate the JSON before reloading:

   ```json
   { "runtimes": { "runsc": { "path": "/usr/local/bin/runsc" } } }
   ```

   If `runsc` is not listed after the reload, restart Docker. That is the
   disruptive step. Check `docker info` for `LiveRestoreEnabled`; if it is
   false, a Docker restart restarts every container on the host, so schedule it.
   Containers with a restart policy come back by themselves.

4. Verify without sudo. From a checkout, `scripts/deploy/verify-gvisor-host.sh`
   runs read-only host checks, one `docker run --runtime=runsc` smoke and
   escape-attempt sanity checks (no Docker socket visible, `mount` refused, read-only
   root, no host processes or `/proc/kcore`). With
   `PAYLOADBAY_EXECUTOR_IMAGE=<published executor image>` it also starts the real
   executor under runsc in hosted mode and requires it to report that it observed
   gVisor. These are sanity checks, not a security audit.

5. Roll back by restoring the `daemon.json` copy, reloading (or restarting)
   Docker and removing `/usr/local/bin/runsc`, `containerd-shim-runsc-v1` and
   `gvisor-bin`. Stop any stack that uses `runtime: runsc` first; Docker refuses
   to create it afterwards, with no fallback.

Then set `PAYLOADBAY_EXECUTOR_RUNTIME=runsc` and recreate the executor service
(`docker compose up -d --force-recreate executor`). Installing a runtime or
restarting an existing container does not change its runtime. `bun run
sandbox:check` runs the preflight for the selected runtime on a build host.
gVisor needs a Linux host that supports one of its platforms; some VPS images and
nested-virtualisation setups cannot run `runsc`, and Kata also needs hardware
virtualisation. Run the checks on the real host.

The executor runs a real script at startup and answers readiness only afterwards,
so a runtime that cannot run `workerd` fails the health check instead of serving.
Expect extra CPU cost on syscall-heavy work, and load test before opening a hosted
instance. Real behavior under gVisor (the `workerd` run, resource limits,
performance) is verified only by running the stack on a host with `runsc`; the
repository's automated tests run under ordinary Docker.

## Self-hosted stack with scripts (published images)

`deploy/compose.scripts.image.yml` runs the application, the script executor and
PostgreSQL from released images on ordinary Docker. The host needs nothing besides
Docker. Set the two image variables to the same release, together with the secrets used
by the single-container stack plus `PAYLOADBAY_EXECUTOR_TOKEN` and
`PAYLOADBAY_BROKER_SECRET` (`openssl rand -hex 24`):

```sh
PAYLOADBAY_IMAGE=ghcr.io/payloadbay/payloadbay:<version>@sha256:<digest> \
PAYLOADBAY_EXECUTOR_IMAGE=ghcr.io/payloadbay/payloadbay-executor:<version>@sha256:<digest> \
docker compose --env-file /secure/payloadbay.env -f deploy/compose.scripts.image.yml up -d
```

Instance administrators see a warning notice that scripts use ordinary Docker. It can be
dismissed and blocks nothing. Run only scripts of people you trust in this setup.

gVisor is optional here. To use it, [install it on the host](#installing-gvisor-on-a-docker-host),
set `PAYLOADBAY_EXECUTOR_RUNTIME=runsc` and run the command again. If Docker does not know
`runsc`, the executor is not created.

The file always runs in self-hosted mode. The containers, networks and restrictions are
otherwise the same as in the hosted stack below. For a service with customers you do not
know, use the hosted stack.

## Hosted stack with gVisor (published images)

`deploy/compose.hosted.image.yml` runs three containers from released images:

| Service       | Image                                                                                | Runtime | Networks          |
| ------------- | ------------------------------------------------------------------------------------ | ------- | ----------------- |
| `postgres`    | pinned PostgreSQL                                                                    | default | `data`            |
| `payload-bay` | `ghcr.io/payloadbay/payloadbay` (web server and worker, applies migrations on start) | default | `data`, `scripts` |
| `executor`    | `ghcr.io/payloadbay/payloadbay-executor`                                             | `runsc` | `scripts`         |

How the parts reach each other: the app and worker call `http://executor:8080`
with the bearer token `PAYLOADBAY_EXECUTOR_TOKEN`; the executor makes no calls back into the app
(`PAYLOADBAY_BROKER_SECRET` is still required but no longer used). The `scripts` network joins only those two containers,
so the executor has no route to PostgreSQL and holds no database or auth secret.
Neither port is published on the host. The executor keeps outbound internet access
for script and notification fetches (the executor itself refuses private,
link-local and special addresses); add host firewall rules for the executor's
network if you need a stricter egress policy.

No container holds a Docker socket, and none is needed: the executor does not
start containers. Each execution is a `workerd` process inside the one executor
container, which is what runs under gVisor.

The isolation properties are fixed in the file, not variables: hosted mode, the
`runsc` runtime on the executor, a read-only root filesystem, dropped capabilities
and `no-new-privileges`. Set the two image variables to the same release, by digest
where possible, together with the secrets used by the single-container stack plus
`PAYLOADBAY_EXECUTOR_TOKEN` and `PAYLOADBAY_BROKER_SECRET` (`openssl rand -hex 24`):

```sh
PAYLOADBAY_IMAGE=ghcr.io/payloadbay/payloadbay:<version>@sha256:<digest> \
PAYLOADBAY_EXECUTOR_IMAGE=ghcr.io/payloadbay/payloadbay-executor:<version>@sha256:<digest> \
docker compose --env-file /secure/payloadbay.env -f deploy/compose.hosted.image.yml up -d
```

On Coolify, select this file for a Docker Compose application and assign the domain
to `payload-bay` on port 3000.

### How the runtime is proven

`runtime: runsc` is a request to Docker, and a platform could drop it. The executor
therefore checks its own environment at startup: gVisor reports a fixed identity in
`/proc/version` (`Linux version 4.19.0-gvisor #1 SMP Sun Jan 10 15:06:54 PST 2016`
in the pinned release; any kernel release ending in `-gvisor` with that build date is
accepted, anything else is not) and starts its kernel log with "Starting gVisor". The
health response carries `observedRuntime` (`gvisor`, `none` or `unverified`), and the
Installation page shows it as the runtime check. Rules:

- Hosted with `PAYLOADBAY_EXECUTOR_RUNTIME=runc`: the executor refuses to start.
- Hosted with `runsc` but no gVisor observed: the executor refuses to start
  ("not running under gVisor"). The worker then fails its startup probe, the app
  returns `executor_unavailable`, and the Compose health check, which also requires
  `observedRuntime` to be `gvisor`, keeps the app from starting.
- Kata is accepted as configured and reported as `unverified`; it is not probed.
- Self-hosted instances are told what was observed and are not refused.

This guards against a runtime setting that was not applied. It is not host
attestation: a process that has already escaped the sandbox could lie, and
`hostAttestation` stays `false`. CI proves the refusal paths under ordinary Docker
(`scripts/release/smoke-executor.sh`); it cannot prove isolation under real gVisor.

## Hosted deployment on Coolify

What the shipped Compose files do:

- `deploy/compose.hosted.image.yml` is the hosted stack from published images and
  is the supported way to run scripts on a hosted instance (see
  [Hosted stack with gVisor](#hosted-stack-with-gvisor-published-images)).
- `deploy/compose.single.yml`, the single-container stack without scripts,
  sets `PAYLOADBAY_EXECUTOR: disabled`. The web server and worker share one
  container and **no executor runs at all**, in any runtime. There is no Docker
  socket in the app and no per-script container to harden. A hosted
  single-container instance therefore runs no user scripts: forwarding endpoints
  work and scripted endpoints return `executor_disabled`. That is safe, and the
  containment advice does not apply.
- `deploy/compose.preview.yml` builds disposable previews from source and takes the
  executor's `runtime:` from `PAYLOADBAY_EXECUTOR_RUNTIME`. It is not for installations.

Realistic options for a Coolify-hosted instance that must run customer scripts:

1. **Executor on the same Coolify server.** Install gVisor on that server (above),
   deploy `deploy/compose.hosted.image.yml` as a Docker Compose resource. Hosted mode and
   the `runsc` runtime are fixed in the file. Coolify runs the stack with that host's Docker, so the `runtime:`
   key applies to the executor container only. Registering the runtime needs only a
   Docker reload; if a restart is needed it restarts everything on that server, so
   schedule it. Confirm on a
   staging resource that `docker inspect` shows `HostConfig.Runtime` as `runsc`;
   this has not been verified against every Coolify version.
2. **Executor on a dedicated server.** If the Coolify host cannot or should not run
   gVisor (shared host, no ptrace or KVM, many unrelated apps), run only the
   executor on a separate Docker host that has `runsc`, and point the app and
   worker at it with `EXECUTOR_URL`. The repository does not ship this today. It
   needs (a) a Compose file with only the `executor` service (copy the block from
   `deploy/compose.hosted.image.yml`) on a TLS-protected port, and (b) a private
   network (WireGuard or the provider's private network) between the app and the
   executor, not the public internet. Set
   `PAYLOADBAY_EXECUTOR_RUNTIME=runsc` on app, worker and executor so all three
   agree. This split is a proposal and has not been built or tested.
3. **Do not offer scripts.** Keep the single-container stack. This needs no new
   infrastructure and is the only option available on a host without gVisor.

The app, worker and executor must receive the same two variables. If the executor
starts with `runc` while the app was told `runsc`, the worker's startup probe reads
the executor's own reported mode and the instance is reported degraded.

Nothing here attests the host. Confirm `HostConfig.Runtime` on the running executor
container whenever the deployment changes.

## Coordinated startup compatibility

The executor health response declares protocol version, SDK version and workerd
compatibility date from the same constants used by compiled-stage validation and
runtime configuration. The worker validates that bounded response before starting
recovery, queue consumers or notification/retention producers. Missing, malformed,
unsupported or not-ready responses stop worker startup with a safe configuration
error; an HTTP 200 by itself is insufficient. Docker restart policy can retry startup
after the deployment is corrected.

Deploy the app, worker and executor from the same release. This startup check is
not per-request version negotiation or support for replacing an executor under
already-running workers. Pending-job upgrades and published-release restore remain
separate acceptance gates. A compatible response also does not attest the Docker
host runtime or certify hostile-tenant isolation.

## What the Installation page shows

The Installation page for administrators reports status in plain terms and leaves
the technical detail to this document.

- Script execution: Ready, Not ready, Disabled or Needs hardened isolation. The last
  value means the instance is hosted and its configured runtime is the standard
  one (runc); hosted instances refuse to run scripts there. The isolation mode shows
  Standard for runc and Hardened for runsc or kata. It is the configured mode, not a
  host attestation; the executor reports its configuration only.
- Runtime check: whether the executor itself confirmed gVisor from inside
  ("Confirmed from inside the script runner (gVisor)"), "Not confirmed" on ordinary
  Docker, or "Set, but not checked from inside" for Kata. It is an in-container
  observation, not host attestation.
- Background delivery: Active when a delivery worker has checked in within the last
  60 seconds, otherwise Not seen recently.
- Email delivery: reports whether the SMTP connection and authentication verify.
  A passing check does not prove mailbox delivery; only a real email flow does.
- Email delivery settings (SMTP) come from the deployment environment and cannot be
  edited in the dashboard. The runtime advisory is carried by the notification inbox.
