# Crane

Crane delivers webhooks to an app that the internet cannot reach, such as one on your laptop or in a private network. Payload Bay stays the public receiving URL. A small agent next to your app keeps one outbound HTTPS connection to Payload Bay open and sends every accepted event to a local URL. Nothing from the internet reaches your app except the events Payload Bay has accepted and queued.

The agent lives in [payloadbay/crane](https://github.com/payloadbay/crane) and has its own [releases](https://github.com/payloadbay/crane/releases). Its README names the Payload Bay version it needs.

## Terms

| Term         | Meaning                                                                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Crane        | The agent process. One running Crane uses one Crane token and can serve several Crane targets of a project.                                     |
| Crane token  | The `pabc_...` secret the Crane starts with. It is shown once. In the API it is a Crane credential.                                             |
| Crane target | A target in a destination that delivers through a Crane instead of over the internet. It has a **Local URL**: where the Crane sends its events. |
| Local URL    | The address of your app as the machine the Crane runs on sees it, for example `http://127.0.0.1:3000/webhooks`.                                 |
| Destination  | Where a route delivers: one or more targets. The API calls it a target group.                                                                   |

## Quick start

This gets one local app receiving webhooks in about five minutes.

### 1. Install Crane

On macOS or Linux with Homebrew:

```sh
brew install payloadbay/tap/crane
crane --version
```

On Windows with winget. Open a new terminal afterwards, so it finds `crane`:

```powershell
winget install PayloadBay.Crane
crane --version
```

With Docker, use the pinned image `ghcr.io/payloadbay/crane:0.1.0`; no install step is needed. Other ways to install are in the [Crane README](https://github.com/payloadbay/crane#install).

If `crane --version` prints something other than a Crane version, another program called `crane` comes first on your `PATH` (for example the container registry tool of the same name). Run the Payload Bay one by its full path, for example `$(brew --prefix)/bin/crane`.

### 2. Connect a Crane in the dashboard

1. Open your project, then **Destinations**, then **Connect a Crane**. The project overview checklist links to the same page.
2. Give the Crane a name, for example "My laptop".
3. For each app, enter a **Name** and its **Local URL**, for example `http://127.0.0.1:3000/webhooks`. Leave **Destination** on "New destination" or pick an existing one. Use **Add another app** for more apps on the same machine.
4. Select **Continue**. The page creates the destinations and Crane targets and shows the **Crane token** once. Copy it now; Payload Bay stores only a hash.

To add a single Crane target to an existing destination instead, use **Add target** on the destination, choose **Crane**, enter the **Local URL** and pick a Crane under **Crane**. "New Crane" creates a token; an existing Crane serves the new target from its next heartbeat without a restart.

### 3. Start it

The dashboard shows the exact command with your token and this instance's URL filled in. On macOS or Linux it looks like this:

```sh
export PAYLOADBAY_URL=https://payloadbay.example.com
export PAYLOADBAY_CRANE_TOKEN=pabc_...
crane
```

In PowerShell on Windows:

```powershell
$env:PAYLOADBAY_URL = 'https://payloadbay.example.com'
$env:PAYLOADBAY_CRANE_TOKEN = 'pabc_...'
crane
```

With Docker:

```sh
docker run --rm --add-host=host.docker.internal:host-gateway \
  -e PAYLOADBAY_URL=https://payloadbay.example.com \
  -e PAYLOADBAY_CRANE_TOKEN=pabc_... \
  ghcr.io/payloadbay/crane:0.1.0
```

`PAYLOADBAY_URL` is the address of your Payload Bay instance, without a path. Crane accepts plain `http` only for `127.0.0.1` or `[::1]`, so for a local instance use `http://127.0.0.1:3000`, not `http://localhost:3000`. The dashboard already writes it that way.

Inside a container, `127.0.0.1` is the container itself. A Local URL on your machine then needs `http://host.docker.internal:3000/...`, and a local Payload Bay instance is not reachable at `127.0.0.1` either; run the binary instead, or use Compose as in [Run in production](#run-in-production).

The page shows "Waiting for the Crane to connect…" and switches to "Crane connected" once the Crane is up. Its Status on the Destinations page is Connected.

### 4. Send a test event

The last step of **Connect a Crane** lists a route for each destination. Create one with **Create route** if there is none, then select **Send test event**. The result shows next to the button with a link to the event. If no Crane is connected yet, it says so instead of sending, so start the Crane first.

You can also send one yourself to the route's receiving URL, shown on the route page:

```sh
curl -X POST https://payloadbay.example.com/ingress/<ingress key> \
  -H 'content-type: application/json' \
  -d '{"test": true}'
```

Then paste the receiving URL into your provider's webhook settings.

## One Crane for several routes

One Crane with one token serves every Crane target it is connected to, each with its own Local URL. A new route or app needs no change on the Crane's machine and no restart.

- Add apps with **Connect a Crane** (several app rows), with **Add target** on a destination and an existing Crane in the **Crane** select, or with **Add targets** on the Crane's page.
- The Cranes section on the Destinations page lists every Crane with its status, the targets it serves and when it was last seen. Open one to rename it, add or remove targets, replace its token or revoke it.
- A target belongs to at most one Crane. Adding it to another Crane moves it there; a Crane left without targets is revoked.

How events reach the right app: a route delivers to one destination. The simplest setup is one destination per route, each with one Crane target. To split one route's events across apps, for example by event type or header, add **Routing rules** to its destination. Use `ctx.setTarget` in a script only when the choice needs code.

## Run in production

Pin the version, restart the Crane with its app and give it time to finish deliveries on shutdown. A Compose service next to the app:

```yaml
services:
  app:
    image: example/app
    # Listens on port 3000 and receives /payment/stripe/webhook and /twitch/eventsub.
  crane:
    image: ghcr.io/payloadbay/crane:0.1.0
    restart: unless-stopped
    stop_grace_period: 15s
    depends_on:
      - app
    environment:
      PAYLOADBAY_URL: https://payloadbay.example.com
      PAYLOADBAY_CRANE_TOKEN: ${PAYLOADBAY_CRANE_TOKEN}
      # Optional: only these origins may be named by a target's Local URL.
      PAYLOADBAY_CRANE_ALLOW: http://app:3000
```

Put the token in a `.env` file next to `compose.yaml` (`PAYLOADBAY_CRANE_TOKEN=pabc_...`) or in your secret store, never in the file itself. The Local URLs then use the service name, for example `http://app:3000/payment/stripe/webhook`.

## Configuration

Configuration comes only from environment variables. The token, the Payload Bay URL and the Local URL never appear as command line arguments or in logs.

| Variable                             | Required                         | Default | Meaning                                                                                                                                                              |
| ------------------------------------ | -------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAYLOADBAY_URL`                     | yes                              |         | The Payload Bay origin, no path. `https`, or plain `http` only for `127.0.0.1` or `[::1]` (not `localhost`).                                                         |
| `PAYLOADBAY_CRANE_TOKEN`             | yes                              |         | The `pabc_...` Crane token.                                                                                                                                          |
| `PAYLOADBAY_CRANE_TARGET`            | for a target without a Local URL |         | The local `http` or `https` URL used when a target has none.                                                                                                         |
| `PAYLOADBAY_CRANE_ALLOW`             | no                               |         | Comma separated origins (scheme, host and port, no path) that a Local URL may use, for example `http://app:3000`. Unset: any origin except cloud metadata addresses. |
| `PAYLOADBAY_CRANE_RETRY_INTERVAL_MS` | no                               | 1000    | First reconnect delay after the connection drops (250 to 10000); it doubles with every failed attempt.                                                               |
| `PAYLOADBAY_CRANE_TIMEOUT_MS`        | no                               | 15000   | Longest wait for the local app (1000 to 60000), also bounded by the lease.                                                                                           |
| `PAYLOADBAY_CRANE_MAX_BACKOFF_MS`    | no                               | 10000   | Cap on the reconnect backoff (1000 to 10000).                                                                                                                        |
| `PAYLOADBAY_CRANE_GRACE_MS`          | no                               | 10000   | How long deliveries in flight may finish after a stop signal (0 to 120000).                                                                                          |

The Crane exits with code 1 at start for a malformed configuration. Out of range values are rejected, not clamped.

## Automate with the API

Everything in the dashboard works with an API token that has `destinations.configure` and `payload.read` on the project:

1. Create a destination: `POST /api/v1/projects/{projectId}/target-groups` with `{"name": "Stripe", "mode": "single"}`.
2. Add a Crane target: `POST /api/v1/target-groups/{groupId}/targets` with `{"kind": "crane", "name": "Stripe handler", "position": 1, "deliveryUrl": "http://127.0.0.1:3000/webhooks"}`. Steps 1 and 2 can be one request: pass the target as `"target"` in the body of step 1, and the destination is only created together with it.
3. Create a Crane token: `POST /api/v1/projects/{projectId}/crane-credentials` with `{"name": "My laptop", "targetIds": ["<target id>"]}`. The response carries the `token` once. Add `"move": true` to take targets from the Crane that serves them now.
4. Create a route: `POST /api/v1/projects/{projectId}/endpoints` with `{"name": "Stripe", "slug": "stripe", "groupId": "<group id>"}`. `GET /api/v1/endpoints/{id}` returns its `ingressUrl`.
5. Follow the connection with `GET /api/v1/crane-credentials/{credentialId}`: `state` is `never_connected`, `connected` or `disconnected`, and `lastSeenAt` is the last heartbeat.

The full list of Crane requests, the rules and the error codes (`crane_target_bound`, `crane_url_required`, `crane_credential_last_target`, `invalid_target`, `stale_delivery`) are in the [Crane reference](reference.md#crane-tokens).

## Troubleshooting

| What you see                                                     | Cause and fix                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crane exits at start with `server_https_required`                | Plain `http` works only for `127.0.0.1` or `[::1]`. Use `http://127.0.0.1:<port>` for a local instance, not `localhost`.                                                                                                                          |
| Crane exits with code 1 after `401` or `403`                     | The token was revoked or replaced, or its creator lost access to the project. Open the Crane in the dashboard and use **Replace token…**, then start it with the new token.                                                                       |
| The page keeps "Waiting for the Crane to connect…"               | The Crane can't reach `PAYLOADBAY_URL`. In Docker, `127.0.0.1` is the container itself. Check the URL from the Crane's machine with `curl <PAYLOADBAY_URL>/api/v1/health`.                                                                        |
| `crane --version` prints something else                          | Another `crane` comes first on your `PATH`. Run Payload Bay's by its full path.                                                                                                                                                                   |
| Status Connected, events fail with `crane_local_delivery_failed` | The Crane can't reach the Local URL. Check that the app is running and that the URL works from the Crane's machine (inside Docker, use `host.docker.internal` or the Compose service name). The target is held out of rotation for a short while. |
| Events fail as `target_rejected_<status>`                        | Your app answered with a 4xx. Open the event to see the status and fix the app's handler; other targets are not tried for an event the app refused.                                                                                               |
| Events wait as Queued                                            | No target of the destination is healthy, for example the Crane is disconnected. They are delivered once it connects, within the destination's time limit.                                                                                         |
| `409 crane_target_bound`                                         | The target already belongs to another Crane. Send `"move": true`, or remove it from the other Crane first.                                                                                                                                        |
| `409 crane_url_required`                                         | A Crane with several targets needs a Local URL on each. Give every target one.                                                                                                                                                                    |
| Local URL refused by Crane                                       | It names a cloud metadata address, or an origin not in `PAYLOADBAY_CRANE_ALLOW`.                                                                                                                                                                  |

## Security

- Crane tokens are random, stored only as a hash, scoped to the Crane targets of one project they serve, and revocable. The creator's permissions and any API token limits are checked again on every heartbeat and delivery.
- Queued request bytes and headers are encrypted with the instance encryption key and cleared once the delivery ends or expires.
- Whoever may edit Crane targets (`destinations.configure`) chooses where the Crane sends, within what its machine can reach. Only the response status of a Crane target is kept, never its body, so a Local URL can't be used to read a private service. The Crane refuses cloud metadata addresses, and `PAYLOADBAY_CRANE_ALLOW` limits the origins a Local URL may name. Every change is in the audit log.
- Delivery is at least once. If your app acted but the acknowledgement was lost, the event can arrive again; deduplicate on `x-payloadbay-delivery-id`.

## More

- [Crane reference](reference.md): health, delivery, routing, connection behaviour, the protocol and the API.
- [Crane README](https://github.com/payloadbay/crane#install): install options and releases.
