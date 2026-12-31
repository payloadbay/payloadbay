# Payload Bay documentation

Payload Bay is an open-source, self-hosted webhook gateway; this index lists every user-facing guide, grouped by what you want to do.

This directory is the single source of truth for Payload Bay documentation. The public documentation site is built from it automatically, so edit the files here, not a copy elsewhere.

## Get started

- [Get started](get-started.md): what Payload Bay is, how to run it with Docker and how to send a first webhook

## Self-hosting

- [Self-hosting Payload Bay](self-hosting.md): the steps in order, from choosing a setup to backups and upgrades
- [Single-container deployment](deployment/single-container.md)
- [Configuration and operation](deployment/README.md)
- [Public instance checklist](deployment/public-instance.md)
- [Authentication](deployment/authentication.md)
- [Backup and database recovery](deployment/backup.md)
- [Upgrading an existing installation](deployment/upgrades.md)
- [Event retention](deployment/retention.md)
- [Selling plans](deployment/billing.md)
- [Executor](deployment/executor.md)
- [Diagnostic recording](deployment/diagnostic-recording.md)

## Using Payload Bay

- [API](api.md)
- [Flows](flows.md): how a route's behaviour is drawn as steps, saved, tested and published
- [Integration examples](integrations/examples.md)
- [Failure alerts](integrations/alerts.md): rules, Slack, Discord, Microsoft Teams and webhook channels, test alerts
- [Permissions](permissions.md)
- [Your account and sessions](account.md)
- [Organization usage](organization-usage.md)
- [Request protection](request-protection.md)
- [Request tools](request-client.md)

## Crane

- [Crane guide](crane/README.md): quick start, production setup, troubleshooting
- [Crane reference](crane/reference.md): health, delivery, API and protocol

## Releases

- [Release policy](releases/policy.md)
- [Support and deprecation](releases/support.md): what counts as breaking, which releases get fixes, how features are retired
- [Image publication](releases/single-container-image.md)

## Project

- [Editions](editions.md): what belongs to Free, Registered, Business and Enterprise, and how to get a license
- [Licensing decision record](licensing-decision.md)
- [Brand usage](brand-usage.md)
- [Contributing](../CONTRIBUTING.md)

## Internal and contributor material

The `internal/` and `contributing/` directories hold engineering notes, audits, dated reviews, instance-specific setup and contributor rules. They are excluded from the public documentation site. Public pages must not link into them.

- [UI and UX rules](contributing/ui-ux-rules.md)
- [Development bootstrap and verification](deployment/bootstrap.md) (lives in `deployment/` but is also excluded from the site)
- [Dashboard navigation](internal/dashboard-navigation.md)
- [Performance](internal/performance.md)
- [Coolify previews](internal/coolify-previews.md)
- [Landing page and website](internal/landing-page.md)
- [Pre-merge audit](internal/pre-merge-audit.md)
- [Preview hardening plan](internal/preview-hardening-plan.md)
- [UX audit](internal/ux-audit.md)
- Dated reviews: [2026-10-18](internal/review-2026-10-18.md), [UX 2026-10-16](internal/ux-review-2026-10-16.md), [UX 2026-10-17](internal/ux-review-2026-10-17.md)

## Writing and maintaining docs

- Change the matching document in the same pull request as any change to behaviour, API, configuration, deployment or permissions.
- Every page starts with exactly one H1 title, followed by a one-sentence summary of what the page covers. Use H2 and below for everything else.
- Pages carry no front matter. The title and summary are the page metadata.
- Write for the reader of that group: plain language in Get started and Using Payload Bay, operator detail in Self-hosting.
- Use relative links between pages and keep user-facing pages free of dates, internal issue discussion and instance-specific hostnames.
- Put new user-facing pages in the matching group directory and add them to this index. Put dated or contributor-only material in `internal/` or `contributing/`.
- The documentation site rebuilds from `master` every 30 minutes, so a merged change appears within about half an hour. There is nothing to trigger and no token to maintain.
- Every public page has an "Edit this page" link that opens its file here; GitHub offers a fork and pull request to contributors.
