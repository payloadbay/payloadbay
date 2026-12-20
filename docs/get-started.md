# Get started

Payload Bay receives webhooks for you, keeps a durable copy of every request, and delivers it to your application, retrying until it arrives or you stop it.

## What Payload Bay is

Many services notify your application by sending it a webhook: an HTTP request that says something happened. If your application is offline or slow when that request arrives, the message can be lost. Payload Bay sits in front of your application. It accepts each request, stores it, answers the sender, and then delivers it to your application in the background. You can look at every request, see whether it was delivered, and replay it.

Delivery is at least once. In rare cases your application can receive the same request twice, so it should ignore duplicates. Each delivery carries an `x-payloadbay-delivery-id` header you can use for that.

Payload Bay is open source and runs on your own server. Your data stays with you.

## Run it with Docker

You need Docker with Compose, a PostgreSQL password and a few secrets. The single-container setup is the quickest way to try Payload Bay.

1. Copy `.env.example` from the repository to a private file outside Git and fill it in. Generate each secret with `openssl rand -hex 24`.
2. Start it:

   ```sh
   docker compose --env-file /secure/payloadbay.env -f deploy/compose.single.yml up -d --build
   ```

3. Put a reverse proxy with HTTPS in front of port 3000, and set `PUBLIC_URL` to the address people will use.
4. Create the first owner account, as described below.

## Create the first owner

The first owner proves they control the server with `PAYLOADBAY_BOOTSTRAP_SECRET` from your env file, and signs in with an emailed code. The server must be able to send email, so configure SMTP first. This is available only until setup completes.

In the dashboard, open `/setup` and follow the four steps: your name, the setup secret, your email address, then the six-digit code (valid for five minutes). The last button creates the owner and signs you in.

Through the API, send the same three requests. Browser-style requests need an `Origin` header equal to `PUBLIC_URL` and `x-payloadbay-csrf: 1`; `GET /api/v1/bootstrap` returns `{"configured": false}` while setup is pending.

1. Request a code:

   ```sh
   curl -c cookies.txt -X POST "$PUBLIC_URL/api/v1/bootstrap" \
     -H "origin: $PUBLIC_URL" -H "x-payloadbay-csrf: 1" -H "content-type: application/json" \
     -d '{"action":"request-code","secret":"<setup secret>","email":"you@example.com","name":"Your Name"}'
   ```

2. Sign in with the emailed code, keeping the session cookie:

   ```sh
   curl -b cookies.txt -c cookies.txt -X POST "$PUBLIC_URL/api/auth/sign-in/email-otp" \
     -H "origin: $PUBLIC_URL" -H "content-type: application/json" \
     -d '{"email":"you@example.com","otp":"123456"}'
   ```

3. Complete setup with the same secret:

   ```sh
   curl -b cookies.txt -X POST "$PUBLIC_URL/api/v1/bootstrap" \
     -H "origin: $PUBLIC_URL" -H "x-payloadbay-csrf: 1" -H "content-type: application/json" \
     -d '{"action":"complete","secret":"<setup secret>"}'
   ```

For all settings, upgrades and backups, see [Single-container deployment](deployment/single-container.md). To verify signatures, filter or transform what a route receives, draw its [flow](flows.md); steps beyond Respond and Deliver need the [self-hosted stack with scripts](deployment/executor.md#self-hosted-stack-with-scripts-published-images).

## Send your first webhook

1. Sign in and create a project.
2. In the project, follow the checklist "Get your first event through":
   - **Add a destination**: paste your app's webhook URL. A destination is where events go; it holds one or more targets (your app's URLs or a [Crane](crane/README.md) for an app on a private network). No app yet? Choose **Use a test receiver**: it fills in an address of your own instance that answers every event with `200` and keeps nothing. You see what was sent in the event's delivery details. Targets that use it are marked **Test only**; change the URL to your app's before you go live.
   - **Create a route**: name it and pick the destination under "Delivers to". The route shows its receiving URL.
   - **Send a test event**: press **Send test event**, or copy the curl command and run it:

   ```sh
   curl -X POST "https://your-payloadbay.example/ingress/<ingress-key>" \
     -H "content-type: application/json" \
     -d '{"type":"payloadbay.test","message":"Test event from Payload Bay"}'
   ```

3. The checklist completes when the event reaches your app. Open the route's events to see it and whether it was delivered. If your application was unavailable, the event waits and is delivered when it returns. You can also replay it by hand.
4. Give the route's receiving URL to the service that sends you webhooks.

### With the API

The dashboard names map to API resources: a route is an `endpoint`, a destination is a `target group`, and a target is a `target`. With an API token in `$TOKEN`:

```sh
# 1. A destination (target group) and its first target
curl -X POST "$PUBLIC_URL/api/v1/projects/$PROJECT_ID/target-groups" \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"name":"My app"}'
curl -X POST "$PUBLIC_URL/api/v1/target-groups/$GROUP_ID/targets" \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"name":"My app","deliveryUrl":"https://app.example.com/webhooks"}'

# 2. A route (endpoint) that delivers to it; the answer carries ingressUrl
curl -X POST "$PUBLIC_URL/api/v1/projects/$PROJECT_ID/endpoints" \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"name":"Stripe","slug":"stripe","groupId":"'"$GROUP_ID"'"}'

# 3. A test event to the receiving URL
curl -X POST "$INGRESS_URL" -H "content-type: application/json" -d '{"type":"payloadbay.test"}'
```

`POST /api/v1/targets/{targetId}/test` sends a test event straight to a target, without a route. See the [API reference](api.md#forwarding-to-healthy-targets) for every field.

## Next steps

- Verify signatures from providers such as Stripe or Twitch with the [integration examples](integrations/examples.md).
- Decide who can do what with [permissions](permissions.md).
- Reject unwanted requests with [request protection](request-protection.md).
- Reach an application on a private network with the [Crane](crane/README.md).
- Automate everything through the [API](api.md).
