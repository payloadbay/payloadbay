# Permissions

Payload Bay admits users to an instance separately from granting resource access. Admission by itself grants no global role. Every API request checks current admission and the relevant grants; neither session caching nor a token snapshot preserves removed rights.

## Roles and access

Pick a role when you invite someone or change their access. Each role is a preset of permissions:

- **Owner**: everything, including transferring ownership and removing other owners.
- **Admin**: everything except transferring ownership.
- **Operator**: reads events and payloads, replays events, pauses routes, reads and tests code. Operators cannot edit or publish code, change routes or destinations, or manage members.
- **Viewer**: sees routes, events and alerts, but not payloads or code.
- **Custom**: exactly the permissions you tick.

Owner works in every edition. Giving someone Admin, Operator or Viewer needs a Business license, Custom needs Enterprise. Access that people already have stays as it is, also after a license expires. See [Editions](editions.md).

Access flows down: a role in an organization applies to all its workspaces and projects, and a role in a workspace applies to all its projects. For example, a Viewer of the Acme organization is a Viewer in every Acme project. To give someone a single project, invite them from that project's Members page, or choose "Selected projects" when inviting from a workspace or organization.

Members pages list everyone with access to a place, with their role and where it is set ("Viewer, set in Acme"). Anyone who can see a place can see its members; only people with Manage members can invite, change roles or remove someone. Removing a person takes away their direct access to that place only; access inherited from a parent stays and is changed where it is set. Anyone can leave a place where they have direct access. The last owner of a place cannot be removed or leave; make someone else an owner first. Removing an owner needs Transfer ownership. Every removal is recorded in the audit log as `membership.removed`. At the instance level, removing a member takes away their instance role only; their access to organizations, workspaces and projects stays.

Your account page lists your own direct access with a Leave action. It also deletes your account, unless you are the only owner of an organization or the instance; see [Your account and sessions](account.md#delete-your-account).

Admins (Manage members) can rename an organization, workspace or project; its URL name stays. Only owners (Transfer ownership) can archive one. An archived place leaves every list and stops accepting webhooks at once; deliveries already queued still finish, its data is kept, and restoring it needs an instance operator.

Some permissions only mean something at a higher level and are left out of grants and API keys below it: creating organizations, managing instance settings and platform jobs exist only on the instance; admitting people works on the instance or an organization; creating workspaces needs an organization or the instance; creating projects needs a workspace or above.

## Deployment modes

`PAYLOADBAY_DEPLOYMENT_MODE` selects who the instance owner is relative to organizations. Valid values are `hosted` and `self-hosted`; any other value is a configuration error. When unset the mode is `hosted`, the least-privileged choice, so a missing setting can never widen access. The self-hosted stack with scripts (`deploy/compose.scripts.image.yml`) always runs in `self-hosted` mode. The single-container Compose files (`deploy/compose.single.yml`, `deploy/compose.single.image.yml`) and the preview Compose file set `self-hosted` as the default; override with `PAYLOADBAY_DEPLOYMENT_MODE=hosted` for a multi-customer service. The hosted stack (`deploy/compose.hosted.image.yml`) always runs in `hosted` mode. Web and worker processes must receive the same value.

- **hosted**: instance grants stop at the platform boundary. Instance administration alone grants no customer resource visibility, self-membership, secret access or customer audit access, and customer-identifying data (customer emails, organization, workspace and project names, member lists, audit rows of customer scopes, invitations) is never returned to instance-level reads. Instance member lists contain only people holding an instance grant. Instance audit contains platform actions only. Instance job administration returns platform job metadata and aggregate queue figures only. Customer authority starts with an explicit organization, workspace or project grant.
- **self-hosted**: the instance owner is the operator of the whole installation. Instance grants cascade to every organization, workspace and project, so the owner can list and manage them, read events, members, invitations and notifications, and the instance audit includes every scope. A grant is still limited to the permissions it contains, and API tokens stay capped by their stored permissions.

In both modes organization grants inherit into its workspaces/projects, and workspace grants inherit into its projects. There is no child deny rule: use separate owners and scoped memberships for departments that must be private from each other. An organization owner intentionally has organization-wide authority. Customer invitations may explicitly grant staff ordinary scoped membership; acceptance and later revocation are enforced normally. An account holding both platform and organization ownership retains the latter authority independently. Setup explicitly creates both memberships for the first owner; in hosted mode, transfer organization ownership and remove that membership when separating infrastructure operators from business owners.

API keys are created for an organization, workspace or project, or as personal keys; instance-scoped keys cannot be created. Personal keys act as your user with your current access everywhere and cannot yet be narrowed to one place. Organization keys can be limited to selected workspaces. Resource lists, direct IDs, membership lists, live updates and tokens use the same current boundary for the active deployment mode. In hosted mode instance audit contains platform actions only. A customer audit query requires audit.read on its requested organization, workspace or project and includes only its descendants; private diffs and event/secret content are excluded.

Configured customer middleware and helper/secret dependencies start at the organization boundary. Instance middleware is not executed for customer events, including old snapshots. Old compiled helpers outside that boundary block execution until the customer owner republishes; no immutable history is rewritten. Old instance-secret bindings must be replaced with customer-scoped secrets before republishing. Pending work and event history are retained.

Authentication emails always use trusted SMTP handling; editable notification code never receives real login codes or invitation links. Custom alert subscriptions pin the exact version accepted by the recipient. Later platform module changes do not update an existing subscription; legacy subscriptions without a pin require renewed opt-in. Runtime checks also protect already queued authentication and alert jobs. SMTP deployment credentials remain outside dashboard control.

Alert channels (Slack, Discord, Microsoft Teams and webhook URLs) belong to a project or workspace. Adding, renaming, testing and removing them, replacing their URL and choosing them in a rule all need `notifications.rules.manage` on that project or workspace, the same permission that changes its rules. Owners and admins hold it. Rules of a project can also use the channels of its workspace; changing those needs the permission on the workspace. People with `notifications.read` see the name and service of a channel. The webhook URL is stored encrypted and is never shown again, not even to the person who added it; only its host is shown to people who manage the channel. Alerts go out under the same [address rules as destinations](deployment/README.md). Code modules stay with instance administrators.

Platform notification adapters may fetch public HTTP/HTTPS destinations only.
DNS answers are checked and pinned to the actual connection; redirects are not
followed. Loopback, link-local and metadata destinations stay blocked. Operators
who deliberately need an internal notification service can configure exact
hostnames using `PAYLOADBAY_NOTIFICATION_ALLOWED_HOSTS` on the executor process.
This deployment-only allowlist is not editable through an instance administrator
account. Customer destination routing keeps its separately configured private
network behavior; this is not a substitute for hosted executor network isolation.

The boundary protects against a compromised application administrator account.
It does not protect against an operator controlling the database, host, deployed
code, SMTP service or encryption keys. A hosted release still needs independent
security review and deployment network/sandbox validation. Self-hosted setup
creates one person with two explicit roles; those roles must be separated when
that person should administer infrastructure without customer access.

| Preset   | Default permissions                                                            |
| -------- | ------------------------------------------------------------------------------ |
| Owner    | All permissions, including ownership transfer                                  |
| Admin    | All permissions except ownership transfer                                      |
| Operator | Metadata, payloads, replay, pause, code read and test, job read, notifications |
| Viewer   | Metadata and notifications (no payloads, no code)                              |
| Custom   | Explicit selected permissions                                                  |

Preset selection supplies initial permissions; saved permissions are authoritative. Owners retain all permissions so a nominal owner cannot accidentally lose the ability to maintain ownership. Reading metadata does not imply reading payloads, code, secrets, or job details. Testing code does not imply permission to enable real effects.

Rotating a secret needs Manage secrets where it is stored. Switching a route to the new version also needs Use secrets there and Publish code in the route's project, or Edit code if only the route's draft reads it. Routes a person may not switch are listed and stay on their version; routes they can't see are only counted.

A member administrator can grant only rights they currently hold at the selected scope. Ownership changes also require `ownership.transfer`. Membership writes serialize per scope and use the current membership version. The last active local owner cannot be demoted. Changing an organization, workspace or project owner updates its owner reference and writes append-only audit history in the same transaction.

Creating an organization, workspace or project establishes full local ownership. The current service therefore requires both the corresponding create permission and ownership-transfer authority on its parent. This is separate from inviting an already admitted user into a project.

API tokens have an explicit scope, selected permissions, and expiry. The secret is returned once; the database stores only its SHA-256 hash and, so that a key can be recognized, its `pb_` prefix and last four characters. API key lists show that identifier and when the key was last used, accurate to about 5 minutes; keys created before this was recorded show "Not recorded" instead. Authorization intersects the stored token permissions with the user's current inherited rights. Token scope applies downward only. Revocation, expiry, or inactive admission invalidates access immediately. A supplied invalid bearer token does not fall back to a browser cookie. Token listing never returns the secret or hash. Everyone with Manage API keys in a place sees and can revoke every key of that place, with the name of the person who created it.

Browser sessions expire after 30 days without renewal. Authenticated API use renews the session at most once per day and forwards the refreshed HTTP-only cookie to the browser. Admission and permission checks still run on each request, so renewal does not preserve revoked access. Signing out invalidates the session. Disposable preview rebuilds reset the database and therefore invalidate existing sessions regardless of this lifetime.

Cookie-authenticated commands require the installation's configured origin and the `x-payloadbay-csrf: 1` header. Tokens are intended for external API clients and do not depend on a browser origin. All commands still pass through the same domain permission checks.

Implementation status: inherited authorization, membership demotion protection, scoped creation, token handling, and their database tests exist. Public routes and dashboard administration are being implemented; this document is not a release-completion claim.

## Customer onboarding and invitations

Installation registration defaults to invitation-only and is managed in the dashboard. Public email login
does not provision unknown identities in that mode. An operator can explicitly
select `organization` to allow verified customers to create their first
organization/default workspace. Before provisioning, their verified session can
use only the narrow onboarding endpoint; ordinary domain APIs require admission.
Concurrent/repeated provisioning returns the same organization and workspace and
never grants an instance role. Before you open an instance to everybody, set up
what [open sign-up](deployment/public-instance.md#open-sign-up) needs.

Organization administrators with `members.admit` can invite a new identity to
their authorized scope. Existing inactive instance admission cannot be restored
by invitation. Invitations grant no resource access until verified acceptance;
project-only invitees are not forced to create another organization. With open
registration, somebody who has no access to anything yet can create one from the
start page. Cancelling an invitation takes back only the access it gave: the
person is not blocked and can be invited again or register.

In an organization with a plan one person can send 50 invitations a day, and one
address gets at most 5 a day. More answer `429 invitation_limit`. Names that
contain a web address are left out of the email.

An invitation link shows the places it opens, the roles and who sent it while it is pending; once it is expired, cancelled or accepted it says which, and only an accepted link names its places again so the person can open them. Expired invitations stay on the Members page for 30 days marked Expired. "Resend invitation" sends a new link that works for 7 days; the earlier link stops working. After sending an invitation, the inviter can copy its link to share it directly.

## Optional sign-in information

Operators may set `PAYLOADBAY_LOGIN_HINT` at container runtime to show a short,
public plain-text note on the email-entry step of `/login`. Newlines are preserved;
HTML and Markdown are not interpreted. An unset, empty or whitespace-only value
renders nothing. This setting works independently of preview mode and does not
create identities, choose an account, enable registration, change roles or bypass
OTP. Do not put secrets in public sign-in information.

For a demo, the note can list existing example accounts and what they can access.
Use only the roles/scopes actually configured on those identities. For example:

```yaml
environment:
  PAYLOADBAY_LOGIN_HINT: |-
    Try this demo using a sign-in code from its public test mailbox.
    Instance owner: owner@example.test
    Project viewer: viewer@example.test
```

Normal installations leave this unset. A future hosted product can use the same
login flow and optionally supply its own text; this setting is not a separate
deployment mode or billing feature. Changing the runtime setting requires
recreating the app container, but not rebuilding its image.
