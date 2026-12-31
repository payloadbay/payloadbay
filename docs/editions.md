# Editions

Payload Bay comes in four self-hosted editions: Free, Registered, Business and Enterprise. This page shows what belongs to each and how a license works. Free, Business and Enterprise apply from v0.2.0, Registered from v0.3.0. Earlier versions have no license check.

## Which edition fits

- **Free**, the Community Edition: you trust everyone on the instance with full access. This suits a homelab, a single developer or a small team.
- **Registered**: like Free, plus a week of the audit log and the passkey requirement. It costs nothing, you only leave your email address.
- **Business**: you want to see who did what, and not everyone should be able to do everything. This suits a company where a few people run Payload Bay together.
- **Enterprise**: Payload Bay has to fit into your company's IT, with its own sign-in, custom permissions and audit requirements.

Paid licenses help finance the development of Payload Bay.

## What each edition includes

Each edition includes everything in the one before it.

| Area                                                   | Free                                     | Registered                           | Business                                                   | Enterprise                             |
| ------------------------------------------------------ | ---------------------------------------- | ------------------------------------ | ---------------------------------------------------------- | -------------------------------------- |
| Events, routes, delivery, replay, Crane, API, projects | Included                                 | Included                             | Included                                                   | Included                               |
| Roles                                                  | Everyone is Owner                        | Everyone is Owner                    | Admin, Operator and Viewer, also per workspace and project | Custom permissions                     |
| Sign-in                                                | Email code, passkeys and OAuth providers | Require passkeys for an organization | Require passkeys for an organization                       | Your own OIDC provider, SAML and SCIM  |
| Audit log                                              | Recorded, but not shown                  | View and filter the last 7 days      | View and filter the whole history                          | Export and streaming to a SIEM         |
| Secrets                                                | Built-in secrets                         | Built-in secrets                     | Built-in secrets                                           | External secret managers               |
| Branding                                               | Payload Bay                              | Payload Bay                          | Payload Bay                                                | Your own name, logo and email branding |
| Support                                                | Community                                | Community                            | Email                                                      | By contract                            |

Your own OIDC provider, SAML, SCIM, audit export and streaming, external secret managers and your own branding are not available yet in any edition.

## What stays free

- No edition limits the number of events, sources, targets, projects, Cranes or users. Practical capacity depends on your server.
- API keys keep selectable permissions in every edition.
- Receiving, delivering and replaying events never depends on a license.
- Free needs no account and no license, and never contacts a license service.

## Upgrading to v0.2.0

These features worked without a license before v0.2.0 and now need one:

| Feature                                                             | Needs                                                                |
| ------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Giving someone the role Admin, Operator or Viewer, or inviting them | Business                                                             |
| Viewing the audit log, in the dashboard and through the API         | Registered (from v0.3.0) for the last 7 days, Business for all of it |
| Turning on the passkey requirement of an organization               | Registered (from v0.3.0), Business in v0.2.0                         |
| Giving someone custom permissions                                   | Enterprise                                                           |

What you already have stays:

- Everyone keeps exactly the role and permissions they have. Invitations that were already sent can still be accepted; sending one again needs the license for its role.
- A passkey requirement that is on stays on, and you can always turn it off.
- The audit log is recorded in every edition, so its whole history is there once you can view it.
- Removing someone, or making them an Owner, never needs a license.

## Get a license

The [pricing page](https://payloadbay.dev/pricing/) has the current prices and leads to the checkout. Creem, our seller, takes the payment and shows the license key right after it, also for the free Registered license. These keys need v0.3.0 or newer, so update first.

| License    | Installations per key | Ends                       |
| ---------- | --------------------- | -------------------------- |
| Registered | 2                     | Never                      |
| Business   | 2                     | When the subscription ends |
| Enterprise | By contract           | By contract                |

The second installation is meant for testing or for moving to another server.

## Activate a license

1. Copy the whole license key you received.
2. As an instance owner, open **Administration → Installation** and choose **Enter license** on the License card.
3. Paste the key and choose **Activate**. It works immediately, without a restart.

The card then shows the edition and when the license was last confirmed. To change it, choose **Replace license**. Admins can see the license but not change it. The [API](api.md#license) offers the same actions.

All editions use the same container image. The key is stored in your database and is part of your backup.

To move to another server, restore your backup there and nothing else is needed. To free an installation you no longer use, choose **Remove license** on it first.

## How a license is checked

Your server sends the license key and the ID of your installation to `licenses.payloadbay.dev` over HTTPS: when you activate the license, every hour after that, and when you remove it. It sends no events, no names and no usage numbers. Our server asks Creem whether the key is valid and the subscription is paid, and stores nothing. Allow this connection if your server filters outgoing traffic.

If the check can't be completed, the license keeps working for 14 days after the last confirmed check, and the server asks again every ten minutes. After that, the features of the edition pause until a check succeeds. You don't need to enter the key again.

Licenses issued before this, which start with `payloadbay1.`, keep working. They are checked on your server only, without an internet connection.

## When a license ends

A Business license ends with the paid period after you cancel the subscription. Its key then stops working and can't be activated again. The installation notices at its next hourly check.

Events keep flowing and every member keeps their role and permissions. An active passkey requirement stays active. Giving new roles from a paid edition and viewing the audit log pause until you enter a valid key. The same happens when you remove the license.

## Hosted service

These editions describe self-hosted installations. The hosted service has its own [plans](https://payloadbay.dev/pricing/). An instance in hosted mode follows the same rule: its license applies to every organization on it.

## License of the source code

Payload Bay is licensed under AGPL-3.0-only. Code that is written for the paid editions is in [`packages/domain/src/ee`](../packages/domain/src/ee) with its [own license](../packages/domain/src/ee/LICENSE): you can read it, but using the paid features needs a license key. Everything outside that directory stays under AGPL-3.0-only, and versions that are already released keep their license.

See the [licensing decision record](licensing-decision.md).
