# Flows

A route's behaviour is drawn as a flow: steps on a canvas, connected in the order they run. The flow replaces the former Scripts page. Everything a script could do is still possible, but most routes never need code: a Webhook received step, a Verify signature step and a Respond step make a verified webhook receiver, and a Deliver step forwards the accepted event.

Open a route and choose **Flow** in the Build group of the sidebar. Older links to Scripts open the Flow.

## Two lanes

A webhook is handled in two stages, and the canvas shows them as two lanes.

- **While the sender waits** starts at **Webhook received** and ends when a Respond step answers. This is where you verify signatures, answer challenges and decide what to accept. Steps here must be quick: the sender is waiting for the HTTP response.
- **After acknowledging** starts at **Event accepted** and runs once the event is stored. This is where you deliver, drop or postpone an event, with retries and without a sender waiting.

The two start steps are fixed. Every other step can be added, moved, renamed, connected and removed.

## Steps

| Step             | Lane                  | What it does                                                                                                                                                                                      |
| ---------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webhook received | While the sender waits | The request as it arrives. Choose which HTTP methods the route answers; other methods get 405.                                                                                                   |
| Verify signature | While the sender waits | Checks the provider's signature over the raw body with a secret of the route: Stripe, Twitch EventSub (challenges are answered) or a generic HMAC-SHA256 header. Outlets: Verified and Failed. When Failed is not connected, the step answers with the status and body you set. |
| Condition        | both                  | Looks at the method, a header, a body field or, after acknowledging, an event metadata field. Outlets: Yes and No.                                                                               |
| Code             | both                  | A few lines of TypeScript with the same `ctx` a script gets. Return `ctx.continue()` to follow the Next outlet, or decide on the spot with `ctx.accept`, `ctx.reject`, `ctx.respondOnly`, `ctx.complete`, `ctx.retry` or `ctx.fail`. |
| Respond          | While the sender waits | Ends the lane: accept the event and answer, reject it and answer, or answer without storing anything. Sets the status, content type, body and headers, and metadata stored with the event.         |
| Deliver          | After acknowledging    | Forwards the event to the route's destination, to every target or to the ones you name.                                                                                                          |
| Drop             | After acknowledging    | Ends processing without delivering, with a reason that shows in the event.                                                                                                                        |
| Retry later      | After acknowledging    | Puts the event back in the queue, with back-off or after a fixed pause.                                                                                                                           |
| Script file      | both                  | One script that handles the whole lane, written the way Scripts were written before. Adding it replaces the lane's other steps; the dashboard asks first.                                         |

Add a step from the **Add step** row above the canvas, by clicking it or by dragging it onto the canvas. When a step is selected, the new step is wired in after it; when the selected step's outlets are all taken, the new step is inserted between it and what followed. Connect outlets by dragging from an outlet to the left edge of another step. A step added without a selected step stays loose until you connect it, and the flow problems list says so.

Select a step to change its settings on the right. Code and Script file steps open their editor under the canvas, with the same completion, types and helper imports as before.

## Problems, saving and publishing

The canvas checks the flow as you edit: every required outlet connected, every step reachable, no cycles, no Respond step after acknowledging, and so on. Problems are listed above the canvas and on the step they belong to. A flow with problems can be saved but not published.

**Save flow** stores the flow and generates the two stage scripts from it. **Generated code** shows them read-only, with the lines each step occupies, so a compile error from a Code step points back at that step. **Review and publish** publishes the generated scripts as a new version, exactly like scripts were published; the version keeps the flow it was made from, and resetting the drafts to an older version restores that flow.

A route whose two lanes need nothing beyond Respond and Deliver publishes without the script runtime. Any other step needs the executor, like a script did. The flow can still be designed and saved while scripts are turned off.

## Secrets

A Verify signature step names the secret it reads, such as `STRIPE_WEBHOOK_SECRET`. Bind a value on the route's **Secrets** page; the step shows a shortcut when the secret is not set yet. Code and Script file steps read secrets as `ctx.secrets.NAME`, as before.

## Testing

**Flow test** runs the flow you see, saved or not, against a sample request in the sandbox. The result shows the path the request took through the steps, each with the outlet it left by, and the Flow canvas highlights that path until the next run.

## Routes written as scripts

A route that was written on the Scripts page opens as a flow with one Script file step per lane that had a script; nothing about it changes until you save the flow. Replace a Script file step with built-in steps whenever you like, or keep writing it as a script.

The drafts of a flow-managed route are generated from the flow. The draft API still accepts binding changes (secrets, pinned helper revisions) for them, but a body change is refused with `flow_managed`; change the flow instead.

## API

- `GET /api/v1/endpoints/{id}/flow` returns the flow (`definition`), its `version`, whether it was `converted` from scripts, its `problems`, the `compiled` stage scripts and the drafts' versions and bindings. Requires `code.read`.
- `PUT /api/v1/endpoints/{id}/flow` saves a flow with the current version in `If-Match`. The body is `{ "definition": { "version": 1, "nodes": [...], "edges": [...] } }`. Requires `code.edit`. A flow that cannot be read returns 400 `invalid_flow` with `problems`; a stale version returns 409 `version_conflict`.

The flow definition has at most 50 steps and 100 connections. Each step has an `id`, `type`, `lane`, `position` and optional `label`, plus the fields of its type; each edge names `from`, `port` and `to`. See [the API guide](api.md#write-test-and-publish-a-flow) for how saving, testing and publishing fit together.
