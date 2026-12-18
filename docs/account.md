# Your account and sessions

The Account page in the dashboard lets you manage your profile, see where you have access, and manage sign-in methods, passkeys and the devices where you are signed in, and delete your account.

## Access

The **Access** section lists every organization, workspace and project where you were given access directly, with your role there. **Leave** in a row's menu removes that access after a confirmation. Access you have through a parent stays: leaving a project you also reach through its workspace keeps the workspace access. The last owner of an organization, workspace or project cannot leave; make someone else an owner first. To come back after leaving, someone has to invite you again.

## Sessions

Each browser or device where you sign in has its own session, which stays valid for 30 days and is renewed while you use it. The **Sessions** section of the Account page lists your signed-in devices with their browser, system, address and last activity, marks **This device**, and ends sessions you no longer need. **Sign out** in a device's menu ends that one session.

| Action                            | What happens                                                              |
| --------------------------------- | ------------------------------------------------------------------------- |
| **Sign out of all other devices** | Every other session ends. You stay signed in on the device you are using. |
| **Sign out everywhere**           | Every session ends, including this one. You return to the sign-in page.   |

Both actions ask for confirmation first. If the request fails, nothing is signed out: the dialog stays open and you can try again.

A device that was signed out is rejected on its next request, so it must sign in again with an email code, passkey or connected provider. Signing out does not delete personal API keys; revoke those separately under **Manage personal API keys**.

## Delete your account

**Delete account** at the end of the Account page removes you from Payload Bay. It happens right away, there is no grace period and it can't be undone. The dialog needs a sign-in from the last 10 minutes; if yours is older it offers **Sign in again** and brings you back.

While you are the only owner of an organization, or the only owner of the instance, the account can't be deleted. The dialog names these places and links to their members, where you can make someone else an owner. Archiving an organization nobody needs works too.

| What                                                                                     | What happens                                                                                                              |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Name, email, passkeys, connected sign-in methods, sessions                               | Deleted.                                                                                                                  |
| Memberships, notification settings, personal API keys                                    | Removed or revoked.                                                                                                       |
| Invitations you sent or received that are still open                                     | Cancelled. Your address is removed from older invitations too.                                                            |
| API keys of an organization, workspace or project that you created, and Cranes you added | They act with your access, so they stop working. The dialog lists them; ask a colleague to create replacements first.     |
| Routes, flows, versions and audit entries                                                | Stay. Where your name was shown, people see **Deleted user**.                                                             |
| Workspaces and projects you own                                                          | Stay. Another owner of the place, or else an owner of the workspace or organization above it, becomes the recorded owner. |

Your email address is free again afterwards. If you are invited or register later, you start as a new person without your former access. Backups of the database keep older data until the operator removes them.

## For operators and integrators

The dashboard uses Better Auth's session endpoints on the same origin as the dashboard:

- `POST /api/auth/revoke-other-sessions` ends every session of the signed-in user except the one making the request.
- `POST /api/auth/revoke-sessions` ends every session of the signed-in user, including the current one.
- `GET /api/auth/list-sessions` lists the signed-in user's active sessions, and `POST /api/auth/revoke-session` ends one of them by its token.

Both require the session cookie and an `Origin` header that matches the public URL of the installation; other origins receive `403`. They are part of the authentication service rather than the versioned `/api/v1` API, so they do not use the `x-payloadbay-csrf` header.
