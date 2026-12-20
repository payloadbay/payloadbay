# Dashboard navigation

The hierarchy is **instance → organization → workspace → project → ingress route**.
Organization represents a customer/company; workspace groups that organization’s projects. Account
settings belong to the person.

Desktop keeps a contextual sidebar; mobile puts the same destinations in the
burger drawer. The opaque header contains the brand, scoped notification inbox
and avatar account menu. A visible search bar in the header opens the command
palette independently of the drawer; on mobile it spans its own header row.
Search is not a navigation-menu entry. The avatar exposes account security, personal email
notification preferences and sign-out.

| Context      | Working destinations                                                                                                                                                              |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instance     | Organizations, instance members, instance shared code/middleware                                                                                                                  |
| Organization | Workspaces, organization members and inherited shared code/middleware                                                                                                             |
| Workspace    | Workspace overview/projects, members, shared code/middleware, workspace-wide notification rules                                                                                   |
| Project      | Routes/destinations, events, shared code/middleware, members, project notification rules, workspace link                                                                          |
| Route        | Flow (nodes on a canvas, with testing, publishing and versions in the same editor), middleware, secrets, published-request playground, route events; back to project/all projects |
| Person       | Display name, passkeys, personal SMTP preferences                                                                                                                                 |

Do not add placeholder settings links. Workspace/project configuration is exposed
through working operational pages rather than an empty general settings screen.
Method dispatch belongs to the editable ingress file; the project can contain
multiple ingress routes with independent published handlers.

## Organization scope

Overview, Projects, Workspaces and Events show one organization: the one selected at the top. The sidebar counts read the same scope as the pages. Switching on one of these pages stays there; elsewhere it opens the organization. New workspace and New project start in the selected organization, and New project offers only its workspaces.

The selected organization is, in this order:

1. The organization of the page (`/organizations/<id>`, or the one a workspace, project or route belongs to).
2. The one a link asks for: `/`, `/projects`, `/workspaces` and `/events` accept `?organization=<id>`. `/projects?workspace=<id>`, `/events?workspace=<id>` and `/events?project=<id>` select the organization of that workspace or project. A link to an organization the person can't open says so instead of showing another one.
3. The last visited one, remembered in the browser. One the person has left meanwhile is ignored.
4. The one with most projects.

People invited only to single workspaces or projects don't see the organization above them, so its name isn't shown. Those places form an entry **Shared with you** in the switcher. Someone who has nothing else sees them without a switcher.

On Events, the workspace and project filters offer only what is in the selected organization. Links from an overview open it with that organization or a removable **Workspace** filter, so the list matches the numbers. A link to a single event opens that event whatever organization is selected.

## Access

Only list resources returned by authorized APIs. Instance grants inherit to all organizations/workspaces/projects; organization
grants inherit to their workspaces/projects; workspace grants inherit to their projects; project grants
stay within that project. Navigation visibility supplements server authorization.
Member tables include inherited rights, and local edits cannot remove them.
Invitations remain pending until the matching verified identity accepts; they can
assign selected projects without granting the containing workspace or instance.
Instance admission is separate from resource permissions.

Workspace notification rules count across its projects. Project rules can target
a specific route or destination. Personal settings subscribe the current person
to selected rule emails; they do not change shared thresholds. Version checks and
endpoint health checks are deferred, with no placeholder menu entries.

## Approved composition follow-up

The current workspace/project/route replaces the global list with its own grouped
controls. There is no Browse hierarchy block: breadcrumbs expose ancestry, and a
Back control changes only the menu scope. Global navigation appears at instance scope. Settings groups
follow task intent (Settings, Observe and troubleshoot, Publish and history,
Automation), and groups start open. Mobile hierarchy browsing changes
the drawer context without navigating the working page; explicit page links and
search results navigate. Breadcrumbs show navigable ancestors. Search includes
authorized workspace/project destinations, current settings and personal pages.
The document owns main-page scrolling; the preview notice and header remain
coordinated sticky chrome. The drawer scrolls within the visual viewport and updates
on viewport resize/scroll so keyboard closure cannot retain a stale reduced height. Creation dialogs preserve the collection behind them.

Middleware and shared code import real helper exports using `import { describe } from
"@shared/DemoHelpers"` or a default import where the module exports one. Monaco
loads authorized module sources for types/export completion and suggests module
paths. Draft saving resolves a newly imported name to the nearest authorized scope,
pins its immutable revision and preserves existing pins. There is no separate
Helper imports navigation page or prerequisite binding form.
