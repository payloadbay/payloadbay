# Runner

The Runner is a separate, outbound-only delivery agent that lets Payload Bay
deliver events to a receiver on a private network, such as localhost or a LAN,
without opening an incoming public port. Source:
[payloadbay/runner](https://github.com/payloadbay/runner).

> **Status: unreleased.** The Runner is a development agent. The server side
> (Runner as a target kind, [#30](https://github.com/payloadbay/payloadbay/issues/30);
> transport draft [#19](https://github.com/payloadbay/payloadbay/pull/19)) is not part
> of a published release. Do not point it at production and do not treat it as a
> general-purpose tunnel.

## How it works

Payload Bay remains the public, durable ingress: it acknowledges a webhook after
storing it. The Runner connects outbound over HTTPS and claims work.

1. The Runner calls `POST /api/v1/runner/claim` with a revocable,
   destination-scoped credential. The server answers `204` when idle, or with a
   bounded JSON delivery: `id`, `leaseToken`, `leaseExpiresAt`, `method`,
   `headers`, `bodyBase64` and a stable `idempotencyKey`.
2. The Runner forwards the original bytes to its configured local target.
3. The Runner reports the result with
   `POST /api/v1/runner/deliveries/:id/complete`, including the lease and a
   bounded response or network failure.

The protocol is proposed and may change before release.

## Security properties

- The local target URL is set only by the local operator. The server cannot
  choose a target, and a delivery envelope cannot carry one.
- Local redirects are not followed.
- Credentials are scoped to one destination within one organization and can be
  revoked.
- Payloads, durations, response size (64 KiB reported) and concurrency are
  bounded. Larger responses are reported as a delivery failure.
- Secrets and raw payloads are not written to normal logs.
- Plain HTTP to the server is accepted only on loopback, for development.

## Delivery semantics

Delivery is at-least-once, never exactly-once. If the receiver acted but the
acknowledgement was lost, a later lease may deliver again. Receivers should
deduplicate using the `x-payloadbay-delivery-id` header. Shutdown cancels work
without claiming success.

## Configuration

Set these in the environment (never as command-line arguments):

| Variable                   | Meaning                                |
| -------------------------- | -------------------------------------- |
| `PAYLOADBAY_URL`           | HTTPS origin of the Payload Bay server |
| `PAYLOADBAY_RUNNER_TARGET` | Operator-approved local HTTP(S) URL    |
| `PAYLOADBAY_RUNNER_TOKEN`  | Destination-scoped credential          |

Requires Node 22.23.5 or newer. See the Runner repository README for the
development commands.

## Related

- [#18 Plan outbound delivery Runner](https://github.com/payloadbay/payloadbay/issues/18)
- [#30 Runner as a target kind for forwarding](https://github.com/payloadbay/payloadbay/issues/30)
