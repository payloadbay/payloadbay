# Outbound private receiver Crane

Core issue [#18](https://github.com/payloadbay/payloadbay/issues/18) tracks this
separate product. This branch adds the Core transport; the agent is maintained
in [payloadbay/crane](https://github.com/payloadbay/crane). Neither is a published release yet.

This page covers a Crane used by a configured destination. For the agent
settings and protocol see the [Crane guide](README.md); to use a Crane as a
target in a forwarding group see [Crane as a forwarding target](forwarding-target.md).

Payload Bay remains the public receiving endpoint. A local agent keeps a permanent outbound tunnel open and delivers every request pushed down it to a fixed local HTTP(S) URL chosen by its operator. Your local app
needs no public port. This is durable webhook delivery, not a general-purpose
ngrok reverse proxy: provider challenges are answered by the Core ingress script.

## Configuration flow

1. Create a project destination. Its HTTP URL remains required by the current
   destination editor; use `http://crane.invalid` as a placeholder. A Crane
   publication never fetches that URL.
2. Using a signed-in account or project API key with `destinations.configure`
   and `payload.read`, POST `/api/v1/destinations/:id/crane`. Keep the returned
   token in the local agent's secret environment; it is returned once and only
   its hash is stored in Core. This rotates any previous Crane credential.
3. Publish the route again so its immutable destination snapshot selects Crane
   transport. Existing publications deliberately keep their previous transport.
4. Start the separately installed Crane with `PAYLOADBAY_URL` set to the Core
   HTTPS origin, `PAYLOADBAY_CRANE_TARGET` set to the local receiver URL and
   `PAYLOADBAY_CRANE_TOKEN` set through local secret storage. Deliveries to a
   destination never carry a local URL, so the agent always uses its own.
5. DELETE `/api/v1/destinations/:id/crane` to revoke credentials. Rotation,
   creator membership removal, parent API-key expiry/revocation and organization
   passkey policy are rechecked on every heartbeat and acknowledgement.

The HTTP URL editor does not yet offer a dedicated Crane mode selector; this
initial developer flow uses the documented API. Do not promise a polished
end-user connection wizard until that interface has been designed and tested.

## Protocol and failure semantics

`GET /api/v1/crane/connect` uses only the destination-scoped Crane bearer token. It streams each queued delivery to that credential the moment it is queued, decoded from its encrypted-at-rest form, with `id`, `idempotencyKey`, `method`, `headers`, `bodyBase64`, `leaseToken` and `leaseExpiresAt`. A delivery attempt is pushed once; when no agent is connected the attempt times out (`crane_unclaimed`), and the delivery is retried like any other failed attempt. The normal delivery-attempt history records the outcome.

`POST /api/v1/crane/deliveries/:id/complete` accepts the lease and a bounded HTTP
response or `local_delivery_failed`. Expired, wrong-destination, revoked and
superseded-generation acknowledgements cannot finalize a delivery. Request
payloads are encrypted with the instance encryption key and cleared after the
attempt finishes. Trusted recovery also clears expired request/response
envelopes in bounded batches if the worker died before its cleanup ran. Never
replace that key as a recovery shortcut.

A receiver may act before its response or acknowledgement is lost. Retries can
therefore duplicate effects. `x-payloadbay-delivery-id` carries a stable
idempotency key for the execution and logical operation across retry attempts;
receivers must persistently deduplicate if effects must happen only once. An
explicit replay creates a new execution and a new key. The transport never claims
exactly-once delivery and does not follow local redirects.

## Checks

`tests/integration/crane.test.ts` exercises encrypted storage, private HTTP bytes, single pushes, backlog order, timeouts, replay fencing, platform-admin exclusion and credential revocation on the stream. `tests/deployment/crane.test.ts` runs the real Next APIs with an inline tunnel client. Set `PAB_CRANE_BINARY` to a built Crane binary to run the same API acceptance against the actual agent. The CI deployment lane builds the public agent at [`4095afb`](https://github.com/payloadbay/crane/commit/4095afb0093deae20cb055558f5f42851a948a91) and sets that binary explicitly; it refuses to silently fall back to the inline client in CI. The checkout is ignored source, not a release artifact. Update the pin alongside protocol changes. Local Core checks still need no sibling checkout or Go toolchain unless testing the standalone agent.

These tests use disposable development databases. The first ordinary release
migration remains master-CI-owned; no local release SQL is generated.
