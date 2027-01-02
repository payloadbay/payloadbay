<p align="center">
  <a href="https://payloadbay.dev">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/payloadbay/.github/master/profile/assets/hero-dark.svg">
      <img src="https://raw.githubusercontent.com/payloadbay/.github/master/profile/assets/hero-light.svg" alt="Payload Bay, a safe landing place for every event. Webhooks are received, verified and stored. When your app goes offline the events wait in Payload Bay, and when it is back they are delivered. Crane brings events to a private network." width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/payloadbay/payloadbay/releases"><img src="https://img.shields.io/github/v/release/payloadbay/payloadbay?style=flat-square&label=release&labelColor=09182B&color=156FDE" alt="Latest release"></a>
  <a href="https://github.com/payloadbay/payloadbay/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/payloadbay/payloadbay/ci.yml?branch=master&style=flat-square&label=tests&labelColor=09182B" alt="Tests on master"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-156FDE?style=flat-square&labelColor=09182B" alt="License: AGPL-3.0"></a>
</p>

<p align="center">
  <a href="https://payloadbay.dev"><strong>Website</strong></a>
  &nbsp;·&nbsp;
  <a href="https://docs.payloadbay.dev"><strong>Documentation</strong></a>
  &nbsp;·&nbsp;
  <a href="#quick-start"><strong>Quick start</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/orgs/payloadbay/discussions"><strong>Discussions</strong></a>
</p>

<p align="center">
  <a href="https://donate.payloadbay.dev/top/payload-bay/visit"><img src="https://donate.payloadbay.dev/readme/top.svg?project=payload-bay" alt="The top place in this README: put your logo here"></a>
</p>

# Payload Bay

**Receive webhooks without losing them, even if your app is offline or only reachable at home.**

Payload Bay is an open-source webhook gateway that you can run on your own server. It receives webhooks at a stable address, stores the original request before it answers the sender, and then delivers it to your application. If your application is down, the event waits and is delivered later.

<p align="center">
  <img src="https://raw.githubusercontent.com/payloadbay/.github/master/profile/assets/dashboard-events.png" alt="The Events page of the Payload Bay dashboard with example data: most events are delivered, one is waiting because its target is offline." width="100%">
</p>

## What it does

- **Receive:** every route has its own stable address. Your application can move, restart or be offline.
- **Verify:** check provider signatures against the unchanged request.
- **Route:** send an event to one target or several, over HTTP or through [Crane](https://github.com/payloadbay/crane) to an application without a public address.
- **Deliver:** failed deliveries are retried, and unhealthy targets are skipped. Delivery is at least once, so your application should ignore duplicates.
- **Inspect:** see every request, attempt and response in the dashboard or through the [API](docs/api.md).
- **Replay:** send a stored event again after fixing a bug or changing a target.

Signature checks, filters and transformations run as scripts and need the [setup with the script executor](docs/self-hosting.md#1-choose-a-setup). Forwarding works without it.

## Quick start

You need Docker with Compose and an email service for sign-in codes. This starts the newest [release](https://github.com/payloadbay/payloadbay/releases), without scripts.

1. Download the Compose file and the settings:

   ```sh
   VERSION=$(curl -fsSL https://api.github.com/repos/payloadbay/payloadbay/releases/latest | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p')
   curl -fsSLO "https://raw.githubusercontent.com/payloadbay/payloadbay/v$VERSION/deploy/compose.single.image.yml"
   curl -fsSL "https://raw.githubusercontent.com/payloadbay/payloadbay/v$VERSION/.env.example" -o payloadbay.env
   ```

2. Fill in `payloadbay.env`. The [setup guide](docs/deployment/single-container.md#configure) explains each setting.

3. Start it:

   ```sh
   PAYLOADBAY_IMAGE="ghcr.io/payloadbay/payloadbay:$VERSION" \
   docker compose --env-file payloadbay.env -f compose.single.image.yml up -d
   ```

4. Put a reverse proxy with HTTPS in front of port 3000, then open `/setup` to [create the first owner](docs/get-started.md#create-the-first-owner).

Next: [send your first webhook](docs/get-started.md#send-your-first-webhook), and read the [checklist for public instances](docs/deployment/public-instance.md) before you invite others. The [self-hosting guide](docs/self-hosting.md) covers backups and upgrades.

Prefer not to run it yourself? The hosted app at [app.payloadbay.dev](https://app.payloadbay.dev) is in beta and open to everyone. You can start for free.

## Editions

Receiving, delivering and replaying events is free, without limits on events, projects or users, and never depends on a license.

- **Free:** for everyone who trusts the people on their instance with full access.
- **Registered:** free as well, in return for your email address. Adds the last 7 days of the audit log and required passkeys.
- **Business:** for companies that need graded roles and the whole audit log.
- **Enterprise:** for companies that need custom permissions. Company sign-in and own branding are planned, but not built yet.

Paid licenses help finance development. [Editions](docs/editions.md) has the full comparison.

## Project status

<p align="center">
  <a href="https://github.com/payloadbay/payloadbay"><picture><source media="(prefers-color-scheme: dark)" srcset="https://widgetbee.dev/repo/payloadbay/payloadbay?layout=card&amp;about=Open-source%20webhook%20gateway%20you%20can%20self-host.%20Keeps%20every%20webhook%20while%20your%20app%20is%20offline.&amp;stars=hide&amp;forks=hide&amp;issues=hide&amp;pulls=hide&amp;accent=156fde&amp;text=ffffff&amp;background=0d1b2e&amp;border=24364f"><img src="https://widgetbee.dev/repo/payloadbay/payloadbay?layout=card&amp;about=Open-source%20webhook%20gateway%20you%20can%20self-host.%20Keeps%20every%20webhook%20while%20your%20app%20is%20offline.&amp;stars=hide&amp;forks=hide&amp;issues=hide&amp;pulls=hide&amp;accent=156fde&amp;text=09182b&amp;background=ffffff&amp;border=d3e0f0" alt="Activity of the payloadbay repository: newest release and commits of the last year" width="49%" align="top"></picture></a>
  <a href="https://github.com/payloadbay/payloadbay/releases"><picture><source media="(prefers-color-scheme: dark)" srcset="https://widgetbee.dev/releases/payloadbay/payloadbay?count=5&amp;accent=156fde&amp;text=ffffff&amp;background=0d1b2e&amp;border=24364f"><img src="https://widgetbee.dev/releases/payloadbay/payloadbay?count=5&amp;accent=156fde&amp;text=09182b&amp;background=ffffff&amp;border=d3e0f0" alt="The five newest releases of Payload Bay with their dates" width="49%" align="top"></picture></a>
</p>

Payload Bay is in public beta. Patch releases such as 0.1.1 do not break anything. APIs, configuration and the database can still change in a release such as 0.2.0, so read the release notes and take a backup before upgrading. See [Support and deprecation](docs/releases/support.md).

## Development

The dashboard and API use Next.js, React and HeroUI, the background work runs on PostgreSQL with Graphile Worker, and scripts run in a separate workerd executor. Bun manages the packages.

```text
apps/web/              Dashboard and HTTP API
apps/worker/           Background jobs
apps/executor/         Compiles and runs scripts in isolation
packages/contracts/    Public schemas, OpenAPI and shared types
packages/domain/       Permissions, storage, queue and delivery
packages/script-sdk/   Types for scripts
deploy/                Compose files and images
docs/                  The documentation, also published on docs.payloadbay.dev
```

```sh
bun install --frozen-lockfile
bun run web:dev
```

[Development setup](docs/deployment/bootstrap.md) lists what you need and how to run checks. [Testing](docs/contributing/testing.md) explains the test lanes. Database migrations are generated on `master`, never on a branch.

## Contributing

Read the [contribution guidelines](https://github.com/payloadbay/.github/blob/master/CONTRIBUTING.md) before you start something larger, and agree on the outcome in an issue or discussion first.

- **Help with installing or using it:** [Q&A](https://github.com/orgs/payloadbay/discussions/categories/q-a)
- **Ideas:** [Discussions](https://github.com/orgs/payloadbay/discussions/categories/ideas)
- **Bugs and concrete requests:** [Issues](https://github.com/payloadbay/payloadbay/issues)
- **Security problems:** [report them privately](https://github.com/payloadbay/.github/security/policy)

## Sponsors

What you give goes back into the development of Payload Bay. In return, you get a place right here: your picture from €3 a month, your logo with a link from €10 a month.

<p align="center">
  <a href="https://donate.payloadbay.dev/#sponsors"><img src="https://donate.payloadbay.dev/readme/wall.svg?who=sponsors" alt="Sponsors and backers of Payload Bay"></a>
</p>

<p align="center">
  <a href="https://donate.payloadbay.dev"><img src="https://img.shields.io/badge/Get_your_place_in_this_README-156FDE?style=for-the-badge" alt="Get your place in this README"></a>
</p>

## License

Payload Bay is licensed under the [GNU Affero General Public License v3.0](LICENSE)
(`AGPL-3.0-only`). Commercial use, modification and resale are permitted under
that license. Covered distributions must provide corresponding source, and a
modified network-served version must offer its corresponding source to remote
users as required by section 13. Independently developed applications that only
exchange webhooks with Payload Bay are not automatically covered by its license.

The one exception is the code for the paid editions in
[`packages/domain/src/ee`](packages/domain/src/ee), which has its
[own license](packages/domain/src/ee/LICENSE): you can read it, but using the paid
features needs a license key.

The AGPL text is unchanged. Dependency, font and vendored-skill notices retain
their original licenses. Donations are optional.
