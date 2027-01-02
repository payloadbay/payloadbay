# Flows

A route's behaviour is a flow: nodes on a canvas, connected in the order they run. A request enters at the **Webhook** node and goes from node to node. Each node does only what its settings say; nothing answers, refuses or stops on its own.

Open a route and choose **Flow** in the Build group of the sidebar. Older links to Scripts, Flow test and Versions open the Flow.

## The answer

The Webhook's **Respond** setting says who answers the sender:

- **Right away**: you set the status and body on the Webhook, and the sender gets that answer as soon as the request has passed any Verify signature nodes right after the Webhook. The event is stored at that point and every other node runs after the answer. Respond nodes can't be used in this mode. A request that fails a signature check also gets the Webhook's answer, but it isn't stored. This is how a new route starts.
- **With a Respond node**: Respond nodes answer. Nodes before a Respond node run while the sender waits, so keep them quick; nodes after it run once the event is stored. A Respond node can also only answer and end the path, which is how a refusal such as 401 is built. A new Verify signature node comes with a Respond 401 on its Failed path.

With Respond nodes every path has to answer, like every branch of a function has to return. A path that ends before a Respond node is shown on the node ("Add a Respond node on Failed") and blocks publishing. The draft can still be saved and tested; a test answers 500 "The flow ended without an answer" there. After the answer a path may end anywhere: when it ends without sending, the event ends as failed with "The path ended without sending", like a Stop.

A node that can't run where it is shows a warning on the node, for example a Send before the answer (the sender can't wait for a delivery) or a Respond node while the Webhook answers right away.

## Nodes

| Node                             | Where             | What it does                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webhook                          | Start             | The address requests arrive at. Choose the HTTP methods it answers (other methods get 405), whether it answers right away or a Respond node answers, and its own answer.                                                                                                                                                                           |
| Verify signature                 | Before the answer | Checks the provider's signature over the raw body with a secret: Stripe, Twitch EventSub (challenges are answered), GitHub, or HMAC-SHA256 in a header you name (with or without `sha256=` in front). Paths: Verified and Failed. A new Verify comes with a Respond 401 on Failed while a Respond node answers; change or remove it like any node. |
| If                               | Both              | Compares a value with another and takes the Yes or the No path.                                                                                                                                                                                                                                                                                    |
| Set fields                       | Both              | Picks, renames or adds values for the nodes after it.                                                                                                                                                                                                                                                                                              |
| Code                             | Both              | A few lines of TypeScript that return fields for the nodes after it. See [Code](#code).                                                                                                                                                                                                                                                            |
| Respond                          | The answer        | Sets the status, content type, body and headers the sender gets. It stores the event and the flow goes on, or it only answers and the flow ends.                                                                                                                                                                                                   |
| Send to destination              | After the answer  | Delivers the event to the route's destination, as received or with a body you write, to every target or to the ones you name.                                                                                                                                                                                                                      |
| Discord, Slack and Teams message | After the answer  | Posts a text to a channel through a connection of the project.                                                                                                                                                                                                                                                                                     |
| Stop                             | After the answer  | Ends without sending and keeps the event, with an optional reason that shows in the event.                                                                                                                                                                                                                                                         |
| Delete event                     | After the answer  | Ends without sending and deletes the event. See [Deleting events](#deleting-events).                                                                                                                                                                                                                                                               |
| Retry later                      | After the answer  | Runs the part after the answer again, with back-off or after a fixed pause.                                                                                                                                                                                                                                                                        |

Add a node with the **+** at an open end, or with the **+** that appears on a connection (on a phone the **+** on a connection always shows). Nodes arrange themselves. Drag the canvas to move around and zoom with the buttons at the bottom left; on a phone, pan with one finger and pinch with two. Sending nodes end a path, so an event goes to one place per path.

When a test or an event stops at a node, that node turns red; its Output tab says why.

Open a node to set it up. The dialog shows the data that comes in on the left, the settings in the middle and the result on the right, all with the request you picked in the test bar.

## Using values from the request

Text settings take values from the request: drag a value from Input into a field (every field that can take it gets a dashed outline, the one under the pointer turns green), or click the value to put it into the field used last (hovering a value shows "Into" and the field's name). The braces button inside a field lists the values too, also on phones. The first time you focus an empty field, a tip under it explains this; it stops once you have put a value in a field. A status is Fixed (one of the usual codes) or Expression, switched next to its label. Anything inside `{{ }}` is JavaScript, such as `{{ body.paid ? 200 : 402 }}`. Available are `body`, `headers`, `contentType` and `data` (what Set fields and Code nodes added), plus `method` before the answer and `metadata` after it.

What stands between `{{ }}` is JavaScript, worked out for each request: `{{ headers.signature ? 200 : 401 }}`, `{{ body.lines.map((line) => line.sku).join(", ") }}` or `{{ (data.total * 1.19).toFixed(2) }}`. A field that holds one expression alone keeps its value's type, so Set fields can store a number or a list; anything else becomes text. Plain paths stay safe on missing values: `{{ body.missing.deeper }}` is empty, while `{{ body.missing.deeper + 1 }}` fails the request like any JavaScript error. Header names with dashes work as paths (`{{ headers.x-shop }}`).

An expression can't assign values, create functions with `function` or `new`, or read anything but the values above and plain helpers such as `Math`, `JSON`, `Number` and `Date`. A mistake is marked on the node and blocks publishing. The Respond node's and the Webhook's status can be an expression too; it has to come out as a whole number from 200 to 599, otherwise the request fails with 500.

While you edit, each field shows a preview for the test request. The preview works out paths and common JavaScript itself; for anything it can't, such as `Date.now()`, it says the value is worked out when you test the flow.

## Code

A Code node is the body of a function. Return an object, and its fields are added to `data` for every node after it:

```ts
return {
	total: body.amount_due / 100,
	skus: body.lines.map((line) => line.sku),
};
```

It can use `body`, `headers`, `data` and `secrets`, plus `method` before the answer and `metadata` after it. It can't answer the sender or deliver anything; the nodes after it do that. Request data has no types, so callbacks don't need type annotations. **Run code** runs it with the picked request and names the line when it stops.

## Deleting events

Some senders need an address that checks the signature and answers, and nothing more. Let the path end in a **Delete event** node: the sender gets the answer, then the event is deleted with its body, headers and runs as soon as it reaches the node. Put an If in front to delete only some events, such as test events.

- A deleted event isn't in the event list, can't be replayed and can't be picked as a test request.
- It is stored for the moment between the answer and the Delete event node.
- It counts as an accepted event in the organization's usage, like any other.
- Replaying an older event through a flow that ends this way deletes that event too.
- While another run of the same event is still open, the event stays until that run has ended.

## Connections and secrets

- A message node needs a connection: the webhook URL of a Discord, Slack or Teams channel. Create it in the node, or choose one the project already has. On saving, a Discord webhook is checked with Discord and named; Slack and Teams can only be checked by posting, so **Send test message** posts once to show it arrives. Alerts use the same connections.
- Send to destination needs a destination. Create one in the node or choose one of the project's.
- Verify signature needs a secret. Create it in the node or choose one the route can read.

## Testing

The bar at the bottom holds the request you test with. **Listen for a request** waits for the next real request to the route's address, picks it up and tests the flow with it right away. Listening stops after 10 minutes without a request; the bar then says so and offers **Listen again**. The menu also lists the latest requests, with the status the route answered, and an example.

**Test flow** (Cmd Enter or Ctrl Enter on the canvas) runs the flow you see in the sandbox and marks the path the request took in green; the ways it didn't take are dashed. Each node it passed says what it did, such as "Signature valid", "Added total" or "Answered 202".

The test run opens beside the canvas (on a phone, over it). It lists the request, every node it passed and what each one received or made, with a line where the event was stored. Pointing at a row marks its node on the canvas, and clicking it brings the node into view. Nothing is delivered and nobody gets a message in a test: a Send node or a chat node shows the request or message it would have sent, marked **Mocked**. **Send for real** sends that once, so you can see it arrive.

A failed event has **Open in flow**, which opens the version that handled it with the failing node marked.

## Saving, publishing and versions

Changes are saved as a draft while you edit; "Saving…" and then "Saved" show above the undo buttons. When a save fails it says "Not saved" there (on phones in the top bar) and tries again by itself after 2, 4, 8 and 16 seconds, then every 30 seconds, or at once with **Try again**. Publishing and leaving the page wait for a save that is still running instead of asking to discard it; only a save that failed asks.

New requests keep using the published version until you choose **Publish**, which needs every node to be set up; the nodes that aren't say what is missing. Events already received keep their version. The Publish button shows the state with a dot: green when the published version is up to date, yellow when there are changes to publish, red when setup is missing or the last publish failed. A failed publish shows its reason in the publish dialog.

Versions are numbered: the status in the top bar reads "Version 4 published · 2 changes". **Versions** lists what was published. Select one to see its flow ("Version 3, read only"), and choose **Restore to draft** to bring it back; publish it to make it live again. The published version is marked **Current**.

A route that only answers and delivers publishes without the script runtime. Any other node needs the [executor](deployment/executor.md). The flow can still be designed and saved while scripts are turned off.

## Routes written as scripts

A route that was written as scripts before flows opens as a flow that does the same as its scripts. Its published version keeps running unchanged; to publish again, its flow is saved first (the dashboard does that when you publish).

- The built-in ingress templates (unverified, generic HMAC, Stripe and Twitch) become a Webhook, a Verify signature node and a Respond node, keeping the secret name, signature header, accepted methods and answer. What a failed signature got before (401 "Invalid signature" unless the template said otherwise) becomes a Respond node on the Failed path. A route with no code at all becomes the flow of a new route.
- Flows saved before the Webhook had its Respond setting open with "With a Respond node", and a Verify signature node that answered failed signatures itself gets that answer as a Respond node on Failed, so they behave as before.
- A processing script that only completes, picks targets and completes, fails or retries becomes a Send to destination, Stop or Retry later node.
- Code that runs before a plain `ctx.accept` or `ctx.complete`, without returning or answering on its own, becomes a Code node followed by that answer or delivery.
- Any other script becomes an **Earlier code** node that runs it exactly as written. It can't be added to other flows; replace it with nodes whenever you like.

A route's drafts are generated from its flow. The draft API only changes their bindings (secrets, pinned helper revisions); it takes no code.

## API

- `GET /api/v1/endpoints/{id}/flow` returns the flow (`definition`), its `version`, whether it was `converted` from scripts, its `problems`, the `compiled` stage scripts and the drafts' versions and bindings. Requires `code.read`.
- `PUT /api/v1/endpoints/{id}/flow` saves a flow with the current version in `If-Match`. The body is `{ "definition": { "version": 1, "nodes": [...], "edges": [...] } }`. Requires `code.edit`. A flow that cannot be read returns 400 `invalid_flow` with `problems`; a stale version returns 409 `version_conflict`.
- The Webhook node takes `respond`, `"immediately"` or `"node"`, and `response`, `{ "status", "body", "contentType" }`. A saved flow without `respond` is read as `"node"`; a Verify signature node with the older `failure` field is read with that answer as a Respond node on Failed.

- `POST /api/v1/endpoints/{id}/flow/test` runs a flow on one request without delivering anything. Send a `definition` or the `publicationId` of a published version, and an `eventId` of the route or an `example` request (`method`, `contentType`, `headers`, `body`). The answer lists the `steps` the request took with the fields each one added, the `answer` the sender would get and the `delivery` that would follow.
- `POST /api/v1/endpoints/{id}/flow/message-test` with `{ "connection": "...", "text": "..." }` posts a real message through a connection.

The flow definition has at most 50 nodes and 100 connections. Each node has an `id`, a `type` and an optional `label`, plus the fields of its type; each edge names `from`, `port` and `to`. See [the API guide](api.md#write-test-and-publish-a-flow) for how saving, testing and publishing fit together.
