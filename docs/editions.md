# Editions

Payload Bay comes in three self-hosted editions, Free, Business and Enterprise. This page shows what belongs to each and how a license works. The editions apply from v0.2.0; earlier versions have no license check.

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

## Upgrading to v0.2.0

These features worked without a license before v0.2.0 and now need one:

| Feature                                                             | Needs      |
| ------------------------------------------------------------------- | ---------- |
| Giving someone the role Admin, Operator or Viewer, or inviting them | Business   |
| Viewing the audit log, in the dashboard and through the API         | Business   |
| Turning on the passkey requirement of an organization               | Business   |
| Giving someone custom permissions                                   | Enterprise |

What you already have stays:

- Everyone keeps exactly the role and permissions they have. Invitations that were already sent can still be accepted; sending one again needs the license for its role.
- A passkey requirement that is on stays on, and you can always turn it off.
- The audit log is recorded in every edition, so its whole history is there once you can view it.
- Removing someone, or making them an Owner, never needs a license.

## Activate a license

1. Copy the whole license key you received.
2. As an instance owner, open **Administration → Installation** and choose **Enter license** on the License card.
3. Paste the key and choose **Activate**. It works immediately, without a restart.

The card then shows the edition, the license holder and the expiry date. To renew or upgrade, choose **Replace license**. Admins can see the license but not change it. The [API](api.md#license) offers the same actions.

Payload Bay checks the key on your server, without an internet connection. All editions use the same container image. The key is stored in your database and is part of your backup.

## When a license expires

Events keep flowing and every member keeps their role and permissions. An active passkey requirement stays active. Giving new roles from a paid edition and viewing the audit log pause until you enter a valid key. The same happens when you remove the license.

## Hosted service

These editions describe self-hosted installations. Plans and prices for the hosted service are not decided. An instance in hosted mode follows the same rule: its license applies to every organization on it.

## License of the source code

Payload Bay is licensed under AGPL-3.0-only. Code that is written for the paid editions is in [`packages/domain/src/ee`](../packages/domain/src/ee) with its [own license](../packages/domain/src/ee/LICENSE): you can read it, but using the paid features needs a license key. Everything outside that directory stays under AGPL-3.0-only, and versions that are already released keep their license.

See the [licensing decision record](licensing-decision.md).
