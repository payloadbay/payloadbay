# Configuration and operation

Settings and behavior that apply to every Payload Bay installation. To install, start with one of these:

- [Single container](single-container.md): the web server and worker in one container plus PostgreSQL. Forwards requests to your applications, without scripts.
- [Self-hosted stack with scripts](executor.md#self-hosted-stack-with-scripts-published-images): the same application container plus the script executor, on ordinary Docker. gVisor is optional.
- [Hosted stack with gVisor](executor.md#hosted-stack-with-gvisor-published-images): for a service with several customers. Scripts always run under gVisor.

Images are published with each GitHub Release. Pin the version, ideally by digest, and use the same release for the application and the executor. The migrations in the application image are the only supported way to change an installation's database; do not use the development schema push for it.

To expose an instance publicly with invitation-only sign-up, follow the
[public instance checklist](public-instance.md).

## Configuration

Use one operator-owned environment file with Docker Compose's `--env-file` flag.
Store it outside Git with permissions limited to the operator. Configure:

| Setting                                                                          | Purpose                                                                                                                             |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `PAYLOADBAY_IMAGE`                                                               | Application image of one release                                                                                                    |
| `PAYLOADBAY_EXECUTOR_IMAGE`                                                      | Executor image of the same release; only for the stacks with scripts                                                                |
| `PUBLIC_URL`                                                                     | The externally reachable HTTPS origin used for links and sign-in                                                                    |
| `POSTGRES_PASSWORD`                                                              | Database credential of the application container                                                                                    |
| `BETTER_AUTH_SECRET`, `PAYLOADBAY_ENCRYPTION_KEY`, `PAYLOADBAY_BOOTSTRAP_SECRET` | Independent secrets of at least 32 characters; keep the encryption key with your recovery configuration                             |
| `PAYLOADBAY_EXECUTOR_TOKEN`                                                      | Independent internal credential of at least 32 characters; only for the stacks with scripts                                         |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`                                            | SMTP transport for sign-in codes and notification email. For useSend instead, see [single container](single-container.md#configure) |
| `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_SECURE`                                      | Optional SMTP authentication and implicit TLS selection                                                                             |

The executor receives neither a database login nor authentication or SMTP secrets.

`SMTP_SECURE=true` selects implicit TLS, typically port 465. With port 587,
`SMTP_SECURE=false` uses the SMTP transport's STARTTLS negotiation. The
development mail catcher (Mailpit) is not part of an installation.

Application policy is managed in Installation → Configuration and saved in the
database. Registration defaults to invitation-only; organization onboarding allows
verified customers to create their own organization without instance administration.
Retention defaults to keeping history indefinitely. Request limits, deadlines,
default retries and sign-in request limits use the same database source. Changes
apply to new requests and worker attempts; retention is checked every minute.
The Installation page shows these settings in plain units. The table maps each
label to the stored value and what it controls.

| Label                           | Stored as                                               | What it controls                                                                               |
| ------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Maximum request size            | `bodyLimit`, bytes (shown in KB)                        | Largest request body ingress accepts; larger requests are rejected with HTTP 413               |
| Maximum size of request details | `headerLimit`, bytes (shown in KB)                      | Largest combined size of incoming request headers                                              |
| Time to accept a request        | `ingressDeadlineMs`, milliseconds (shown in seconds)    | Ingress deadline: how long ingress may take to accept a request                                |
| Time to process an event        | `processingDeadlineMs`, milliseconds (shown in seconds) | Processing deadline for one event                                                              |
| Time to wait for a reply        | `httpTimeoutMs`, milliseconds (shown in seconds)        | HTTP timeout for outgoing requests                                                             |
| Default delivery attempts       | `maxAttempts`                                           | Attempts for new events; replays keep the limit they started with                              |
| Keep completed events           | `eventRetentionDays`                                    | Days before completed events are deleted; 0 keeps them forever                                 |
| Protection level                | executor runtime                                        | Standard (`runc`) or Hardened (`runsc`, `kata`); see [executor](executor.md)                   |
| Service health: Email delivery  | SMTP connection check                                   | Working means the SMTP server accepted a connection; it does not prove a message was delivered |

SMTP, database connections, encryption/signing keys, service credentials and
runtime selection remain deployment environment settings. `PAYLOADBAY_DEPLOYMENT_MODE` (`hosted` or `self-hosted`) decides whether the instance owner can see customer organizations; the single-container file and the self-hosted stack with scripts set `self-hosted`, the hosted stack sets `hosted`, and an unset value means `hosted` (see `docs/permissions.md`). `PAYLOADBAY_LOGIN_HINT`
is optional plain sign-in information and grants no privileges or bypass.

## Startup and access

The application container waits for PostgreSQL, applies its migrations and then starts
the web server and the worker. A failed migration stops the container instead of serving
an unsupported state. With scripts, the worker also checks that the executor is
compatible and ready before it starts jobs.

Port 3000 binds to loopback by default for a local reverse proxy. Set
`PAYLOADBAY_BIND_ADDRESS`/`PAYLOADBAY_PORT` for a different published binding;
Coolify can proxy the app's exposed port 3000 on the service network. Configure the
proxy for the public URL, forwarded request headers and long-lived SSE responses.
The executor, the worker health port and the database have no published host ports.
To watch them from outside, point an uptime monitor at `GET /api/v1/health/ready`: it
needs no credential and answers `503` when the database, the worker or the executor
is not ready (see [readiness for uptime monitors](../api.md#readiness-for-uptime-monitors)).

Open `/setup` for the one-time owner flow and supply the bootstrap secret. Email
codes must arrive through the configured SMTP transport. After verification, the
instance creates its default organization/workspace; public signup remains off
unless organization onboarding was explicitly selected.

Destinations are reached from the application container's network. A destination's
`localhost` refers to that container, not the Docker host or another application. Use a
reachable service DNS name, LAN address or host routing configured by the
operator. Ingress data cannot choose a configured destination's URL and redirects
remain disabled.

The worker delivers outgoing requests and forwarding routes in a lane of its own, apart
from script processing. `PAYLOADBAY_DELIVERY_CONCURRENCY` (1 to 128, default 16) sets how
many it sends in parallel per worker process; each destination's own concurrency setting
still applies. Raise it when receivers are slow and many events arrive at once.

Destination and target URLs, including health checks, must not point at private-network
addresses (RFC 1918, carrier-grade NAT, loopback, unique-local IPv6) unless
`PAYLOADBAY_ALLOW_PRIVATE_TARGETS=true` is set. It is off by default in every
deployment mode, so a URL such as `http://192.168.1.20/hook`, `http://localhost:3000`
or `http://receiver:8080` is refused when saved and again when a request is sent.
Link-local and cloud metadata addresses (for example `169.254.169.254`), multicast and
reserved ranges are refused even with the setting on. Hostnames are resolved when a
request is sent, every resolved address must pass, the connection uses the address that
was checked, and proxy environment variables are not used for these requests. A public address on your own infrastructure is still a
valid target, so keep internal services off public addresses or behind authentication.

The only exception is the instance's built-in test receiver: the exact address `<PUBLIC_URL>/api/test-receiver`. It is accepted on every installation, also when `PUBLIC_URL` is `localhost` or a private address, because no connection is made for it: the instance answers its own deliveries and health checks to that address with `200` itself. Any other path, port, host or a query string follows the rules above. Opened from outside, the address answers every `GET`, `POST`, `PUT`, `PATCH` and `DELETE` with `200`, without reading or storing the request. If you change `PUBLIC_URL`, update targets that still use the old address.

### Reaching private receivers

[Crane](../crane/README.md) is the preferred way to deliver to a private receiver: it
needs no inbound access and no allowance on the instance. The local URL of a Crane target
may be private by default, because only the Crane's host connects to it.

If the instance itself runs next to a few local applications, list just those with
`PAYLOADBAY_ALLOWED_TARGET_HOSTS` instead of turning on every private address. It is a
comma-separated list of host names (exact match, case-insensitive), IP addresses or CIDR
networks, each with an optional `:port` (no port means any port):

```
PAYLOADBAY_ALLOWED_TARGET_HOSTS=receiver:8080,billing.internal,192.168.1.0/24:443
```

- `receiver:8080` is the service name of a container on the same Docker network, port 8080 only.
- `billing.internal` allows that name on any port; every address it resolves to must be acceptable.
- `192.168.1.0/24:443` allows any target in that network on port 443. Put IPv6 in brackets, for example `[fd00::/8]:443`.

Listed targets are checked when saved and again when a request is sent, with the same
resolve-once, check-every-address and pin-the-connection rules. The ranges that are
refused even with `PAYLOADBAY_ALLOW_PRIVATE_TARGETS=true` (cloud metadata, link-local,
multicast, reserved, scoped IPv6, SIIT, Teredo and `100::/64`) are refused for listed
entries too, so a listed name can never resolve into them. Network entries match
addresses, so a host name that resolves into a listed network is allowed at connect
time, but saving a single-label or internal-looking name still needs the name itself
on the list. A malformed entry stops the server from starting and names the entry.
`PAYLOADBAY_ALLOW_PRIVATE_TARGETS=true` keeps working and allows all private addresses.

Upgrading from an earlier build: destinations and targets that point at private
addresses stop delivering and show as unreachable. Set
`PAYLOADBAY_ALLOW_PRIVATE_TARGETS=true` in the environment if you
rely on them, then recreate the stack.

## Updates and recovery

Take a complete backup before every upgrade, then change the image references to the new
release and recreate the containers. The application container migrates the database before
it serves requests. Do not start an older image against a newer database. At-least-once
delivery and receiver deduplication still apply after a replay or restore.

See [upgrading an existing installation](upgrades.md), [database recovery](backup.md),
[executor modes](executor.md) and [retention](retention.md).
