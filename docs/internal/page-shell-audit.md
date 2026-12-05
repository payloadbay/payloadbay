# Page shell audit

Audit of every signed-in and signed-out page against the shared dashboard shell
(`components/shell`) and page primitives (`components/ui/page-header`,
`page-section`, `page-state`). "Before" describes the state after the first shell
change; "After" is the state in the change that adds this file.

Common findings that applied to most pages:

- Each page wrote its own `h1` block (`text-3xl`, description, actions) with slightly
  different spacing and action alignment.
- Section blocks were hand-built (`h2`, card, dashed empty frame) instead of
  `PageSection`; empty and error states were bare paragraphs or ad hoc `div`s.
- A failed first load was shown inline and also raised a toast.
- Restricted pages used a bare `h1` or a plain paragraph, with no consistent state.
- Several pages explained internals in end-user copy (service heartbeats, container
  runtimes, transport names, script API calls). That text now lives in `docs/`.

| Route                                           | Before                                                                              | Duplication or inconsistency                                           | After                                                                           |
| ----------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `/`                                             | `Page`, `PageSection`, states                                                       | none (migrated earlier)                                                | unchanged                                                                       |
| `/projects`                                     | `Page`, `EmptyState`                                                                | none (migrated earlier)                                                | unchanged                                                                       |
| `/workspaces`                                   | Hand-written header, search row, bare empty paragraph                               | Header and create button laid out differently from `/projects`         | `Page` with the create button as header action, `EmptyState`                    |
| `/organizations`                                | Same as workspaces list                                                             | Same                                                                   | `Page`, `EmptyState`                                                            |
| `/organizations/[id]`                           | Header with type preheader, search row, empty paragraph, name fallback in the title | "Organization unavailable" rendered as a page title                    | `Page` with resource eyebrow, `ErrorState` when missing, `EmptyState`           |
| `/workspaces/[id]`                              | Header, ad hoc action row, bare paragraphs                                          | Actions beside the table instead of in the header                      | `Page` with actions in the header, `EmptyState`, `ErrorState` when missing      |
| `/projects/[id]`                                | Header, two hand-built sections, dashed empty frames, retry panel                   | Two section headers with different spacing; load error toasted too     | `Page` with eyebrow, two `PageSection`s, `EmptyState`, `ErrorState`             |
| `/projects/[id]/routes/[id]` (all sections)     | Header per section, three hand-built cards, retry button, bare permission message   | Card headers differ from settings cards; load and traffic errors toast | `Page` with status meta, `PageSection` cards, `ErrorState`, `NoAccessState`     |
| `/projects/[id]/routes/[id]/protection`         | Delegates to request protection                                                     | See request protection                                                 | Inherits the shared page                                                        |
| `/projects/[id]/events`, `/events`              | Event browser with its own header, retry block and empty state                      | Load failure toasted and shown inline                                  | `Page`, `ErrorState`, `EmptyState`; toast only for later failures               |
| `/projects/[id]/members`                        | Two `Alert`s for unavailable and no permission                                      | Alerts instead of the shared state                                     | `ErrorState` and `NoAccessState`                                                |
| `/workspaces/[id]/members`                      | Plain paragraph when not allowed                                                    | Different from the project page                                        | `Page` with `NoAccessState`                                                     |
| `/organizations/[id]/members`                   | Plain paragraph when not allowed                                                    | Same                                                                   | `Page` with `NoAccessState`                                                     |
| `/admin/members`                                | Member manager with own header and states                                           | Header, empty and failed states hand-built; pending invitations block  | `Page`, `PageSection`, `EmptyState`, `ErrorState`                               |
| `/organizations/[id]/api-keys` and other scopes | API key manager with own header, centered retry block                               | Retry block and empty state not shared; load error toasted             | `Page`, `ErrorState`, `EmptyState`, `NoAccessState`                             |
| `/account/api-keys`                             | Same manager                                                                        | Same                                                                   | Same                                                                            |
| `/admin/audit` and scope audit pages            | Audit log with own header, restricted heading, retry block                          | Failed load toasted and shown inline                                   | `Page`, `NoAccessState`, `ErrorState`, `EmptyState`; toast only for "Load more" |
| `/organizations/[id]/usage`                     | Header, filter row, section with hand-built heading, retry block                    | Load failure toasted too; explanatory storage sentence                 | `Page` with refresh as header action, `PageSection`, `ErrorState`               |
| `/organizations/[id]/security`                  | Header, retry block, `AppSection`                                                   | Load failure toasted too                                               | `Page`, `PageSection card`, `ErrorState`                                        |
| `/organizations/[id]/protection` and scopes     | Request protection with bare retry block and `AppSection`s                          | Section cards bypass `PageSection`; load failure toasted too           | `Page`, `PageSection card`, `ErrorState`, shared empty rows                     |
| `/workspaces/[id]/notifications`, project       | Notification rules with own header, no failed-load state                            | Failed load looked like "no rules"                                     | `Page`, `ErrorState` with retry, `NoAccessState`, `EmptyState`                  |
| `/account`                                      | `Page`, `PageSection card`                                                          | none (migrated earlier)                                                | unchanged                                                                       |
| `/account/notifications`                        | Header, retry heading, section made of a heading and paragraph, back link           | Back link duplicated the breadcrumbs                                   | `Page`, `ErrorState`, `PageSection`; back link removed                          |
| `/admin/jobs`                                   | `Page`; restricted state was a bare heading                                         | Restricted and table empty states hand-built                           | `NoAccessState`, `EmptyState`                                                   |
| `/admin/installation`                           | Hand-built header, four hand-built sections, internals-heavy copy                   | Heartbeat, runtime and transport explanations in the UI                | `Page`, `PageSection card` per group, plain status labels; detail in `docs/`    |
| `/admin/notification-channels`                  | Header, guide dialog explaining transports, no failed-load state                    | How-it-works dialog; failed load toasted and looked empty              | `Page`, `ErrorState`, `NoAccessState`; explanation moved to `docs/`             |
| `/admin/notification-channels/[id]`             | Header with script API calls in the description, back link, result card             | Script API text in the UI; duplicate back link                         | `Page`, `PageSection`, `ErrorState` with retry; text moved to `docs/`           |
| `/code/[scopeType]/[scopeId]`                   | Header, dashed empty frames, no failed-load state                                   | Failed load looked like "no helpers"                                   | `Page`, `EmptyState`, `ErrorState`                                              |
| `/docs/api`                                     | Public reference with its own sidebar                                               | Outside the shell on purpose (usable signed out with a Bearer token)   | unchanged                                                                       |
| `/login`, `/setup`                              | `AuthPanel` inside the auth layout                                                  | none                                                                   | unchanged                                                                       |
| `/onboarding`                                   | Card content inside the auth layout, shared states                                  | none                                                                   | unchanged                                                                       |
| `/invitations/[token]`                          | Card content inside the auth layout, shared loading state                           | Unavailable state is hand-written card content                         | unchanged; the card header belongs to the frame                                 |

## Deferred

- Create dialogs for organizations, workspaces and projects repeat the same form and
  footer. A shared create-resource dialog and the modal footer convention are a separate
  change.
- The notification inbox and sign-in screens still show runtime and mail-server wording
  that existing acceptance tests assert; changing that copy needs a coordinated test
  update.
- Metric cards on the overview and jobs pages should move to the catalog KPI component.
