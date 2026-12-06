# Running an invitation-only public instance

This checklist is for operators who expose a Payload Bay instance on the
internet and want sign-up limited to people they invite. It builds on the
[single-container deployment](single-container.md) or the full
[operator installation](README.md). Nothing here needs a licence or a cloud
account.

## Before you start

You need:

- A domain name whose DNS you control, pointing at your Docker host or platform.
- An SMTP account that can send from a sender address on a domain you control.
  Sign-in uses one-time codes sent by email, so mail delivery is required.
- Secrets generated for this instance only (`openssl rand -hex 24` each):
  `BETTER_AUTH_SECRET`, `PAYLOADBAY_ENCRYPTION_KEY`, `PAYLOADBAY_BOOTSTRAP_SECRET`
  and the database password. Keep them in the platform's secret store, not in Git.

## Deploy

1. Deploy `deploy/compose.single.yml` as described in the
   [single-container guide](single-container.md). Assign the domain to the
   `payload-bay` service on port 3000 and let the platform issue the HTTPS
   certificate.
2. Set `PUBLIC_URL` to the exact HTTPS origin users will visit. Links in emails
   and the sign-in flow are built from it.
3. Leave registration at its default, invitation-only. Do not enable
   organization onboarding in Installation → Configuration unless you intend
   open sign-up.

## First owner

Complete the one-time owner setup with the bootstrap secret, see
[Create the first owner](../get-started.md#create-the-first-owner). After setup is complete, remove the bootstrap secret
from anything you shared it with.

## Verify before inviting anyone

- Open `PUBLIC_URL` over HTTPS and confirm the sign-in page loads.
- Request a sign-in code for the owner address and confirm the email arrives
  from your sender address. If it does not, fix SMTP before continuing.
- Confirm an address that was never invited cannot create an account.
- Create a project, a target group and one target, add a forwarding route, send a
  test request to its ingress URL, and confirm the attempt appears with the
  target that received it. See [forwarding](../api.md).

## Invite people

Invite each person from the project or organization members page. They sign in
with an emailed code and land in the scope you assigned. Remove access the same
way when someone leaves.

## Operate

- **Backups.** Take a database backup on a schedule and test a restore, see
  [backup](backup.md). Store the encryption key with the backups: stored target
  headers and secrets cannot be read without it.
- **Upgrades.** Take a backup first, then follow
  [upgrading an existing installation](upgrades.md). The one-shot `schema` service
  applies the reviewed release migrations before the application starts.
- **Updates to secrets.** Rotating `PAYLOADBAY_ENCRYPTION_KEY` makes stored
  header values unreadable. Re-enter them afterwards.
- **Scripted endpoints** need the executor and are not part of the single
  container. A hosted instance that offers them runs
  `deploy/compose.hosted.image.yml`, which starts the executor under gVisor (`runsc`)
  and refuses scripts otherwise; install and verify gVisor on the host first, see
  [executor modes](executor.md#hosted-stack-with-gvisor-published-images). Do not
  offer scripts on ordinary Docker to people you do not trust.
- **Alpha status.** State it to your invitees. Expect rough edges, no uptime
  guarantee, and breaking changes between alpha versions.
