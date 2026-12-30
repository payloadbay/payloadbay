# Editions

Payload Bay is planned in three self-hosted editions, Free, Business and Enterprise, and this page shows what belongs to each.

> [!NOTE]
> The editions are decided but not active yet. There is no license to buy and no license check today. Existing features that are listed under Business or Enterprise still work without a license. The release notes will announce when that changes.

## Which edition fits

- **Free**, the Community Edition: you trust everyone on the instance with full access. This suits a homelab, a single developer or a small team.
- **Business**: you want to see who did what, and not everyone should be able to do everything. This suits a company where a few people run Payload Bay together.
- **Enterprise**: Payload Bay has to fit into your company's IT, with its own sign-in, custom permissions and audit requirements.

Paid licenses help finance the development of Payload Bay. Prices are not decided.

## What each edition includes

Each edition includes everything in the one before it.

| Area                                                   | Free                                     | Business                                                   | Enterprise                             |
| ------------------------------------------------------ | ---------------------------------------- | ---------------------------------------------------------- | -------------------------------------- |
| Events, routes, delivery, replay, Crane, API, projects | Included                                 | Included                                                   | Included                               |
| Roles                                                  | Everyone is Owner                        | Admin, Operator and Viewer, also per workspace and project | Custom permissions                     |
| Sign-in                                                | Email code, passkeys and OAuth providers | Require passkeys for an organization                       | Your own OIDC provider, SAML and SCIM  |
| Audit log                                              | Recorded, but not shown                  | View and filter                                            | Export and streaming to a SIEM         |
| Secrets                                                | Built-in secrets                         | Built-in secrets                                           | External secret managers               |
| Branding                                               | Payload Bay                              | Payload Bay                                                | Your own name, logo and email branding |
| Support                                                | Community                                | Email                                                      | By contract                            |

Your own OIDC provider, SAML, SCIM, audit export and streaming, external secret managers and your own branding are not available yet in any edition.

## What stays free

- No edition limits the number of events, sources, targets, projects, Cranes or users. Practical capacity depends on your server.
- API keys keep selectable permissions in every edition.
- Receiving, delivering and replaying events never depends on a license.
- Payload Bay needs no account with us and contacts no license server.

## When the editions become active

- Access that people already have stays exactly as it is. Only adding new roles that belong to a paid edition will need a license.
- The audit log is recorded in every edition, so its history is there once you can view it.

## How a license will work

- You receive a signed license key that contains the edition, the name of the license holder and the expiry date.
- An instance owner enters the key in the instance settings. Payload Bay verifies it on your server, without an internet connection.
- All editions use the same container image. Upgrading needs a key, not a new installation.
- When a license expires, events keep flowing and every member keeps their role and permissions. An active passkey requirement stays active. Adding roles from a paid edition and viewing the audit log pause until you enter a valid key.

## Hosted service

These editions describe self-hosted installations. Plans and prices for the hosted service are not decided.

## License of the source code

Payload Bay is licensed under AGPL-3.0-only. Code that is written for the paid editions will be kept in its own directory with its own license: you can read it, but using it needs a license key. Everything outside that directory stays under AGPL-3.0-only, and versions that are already released keep their license.

See the [licensing decision record](licensing-decision.md).
