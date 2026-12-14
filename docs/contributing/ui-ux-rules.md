# Payload Bay UI/UX rules

These rules apply to every screen in `apps/web`. They come from a full review of the dashboard (December 2026), in which every page was audited and redesigned. Each rule names what to do and the mistake it prevents. Screen-specific requirements belong in the feature specification, not here.

Before UI work, read this file, the component catalog (`apps/web/src/app/components/ui/README.md`) and the HeroUI v3 docs for the components you use.

## 1. Principles

1. **Answer the user's question first.** Every page exists for one or two questions ("Is anything broken?", "Did my webhook arrive?"). Put the answer at the top, then the detail.
2. **One pattern per job.** The same thing looks, reads and behaves the same everywhere: same component, same word, same color, same icon.
3. **Show, don't explain.** Show real data, real next steps and real consequences instead of paragraphs about how the system works.
4. **Nothing moves, clips or disappears unexpectedly.** No layout shift from messages, no text running out of its box, no blank pages.
5. **Done means seen.** A screen is finished when it has been rendered and checked at phone and desktop width in all its states, not when its controls exist.

## 2. Components

**Do**

- Use HeroUI v3 (`@heroui/react`) controls and their semantic variants. Use `secondary` inputs inside cards and dialogs.
- Use `PlainInput` / `PlainTextArea` for every text field that is not a credential (names, URLs, slugs, headers, search), so password managers don't offer logins there. Only sign-in, sign-up and secret fields use the bare `Input` with their real `autoComplete` token.
- Use the shared component for each repeated pattern (see the catalog):

  | Pattern                             | Shared component                                      |
  | ----------------------------------- | ----------------------------------------------------- |
  | Tables and lists of records         | `ResourceTable`                                       |
  | Charts over time                    | `TimeHistogram`                                       |
  | Numbers with trend                  | `KPI` (with sparkline, trend chip, meter)             |
  | States                              | `StatusChip` + the status dictionary                  |
  | IDs, URLs, tokens                   | `CopyableValue`                                       |
  | Dates and numbers                   | `RelativeTime` + the app formatters                   |
  | Search and filters                  | `FilterBar`, `QuickTabs`, `SelectionBar`              |
  | Row actions                         | `RowMenu`                                             |
  | Create / confirm / one-time secret  | `CreateDialog`, `ConfirmDialog`, `SecretRevealDialog` |
  | Side-by-side cards                  | `BentoGrid`                                           |
  | Loading / empty / error / no access | `page-state`                                          |

- If a shared component is only planned or lacks a variant, build or extend it in `components/ui/` and add it to the catalog.

**Don't**

- Hand-build a table, chart, status chip, copy button or date formatter inside a page. (21 pages each had their own table, and none used the existing `DataGrid`.)
- Recreate a HeroUI style by hand, or reach for a native control (`<select>`, browser validation) where HeroUI has one.
- Use HeroUI Pro or another commercial UI package.

## 3. Layout

**Do**

- Lay pages out on a grid with 16 px gutters. **Cards in the same row have the same height.**
- Put the most important information first: a problem alert, then KPI cards, then charts, then lists.
- Show numbers as KPI cards: value, trend chip, sparkline, and a delivered/failed meter where it applies.
- Give every page one primary action, at the top right of the header.
- Keep headers short: title, one-line description, status chips, actions.

**Don't**

- Place cards of different heights next to each other, or use oversized boxes for one number.
- Show numbers as plain tiles or two-column "label: value" tables when they are metrics.
- Put the same metric under different names on different pages (the Usage page counted "processing attempts" while the Overview counted "outgoing attempts").

## 4. Messages and feedback

The single most common mistake was large message boxes pushed into the page, which made the layout jump. Pick the message type by what it is about:

| Situation                                        | Use                                                             | Example                                                                |
| ------------------------------------------------ | --------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A field is wrong                                 | Small text under the field (`FieldError`), field marked invalid | "This code is wrong. Check the latest email."                          |
| An action finished and the result is visible     | Nothing, the page shows it                                      | The new row appears                                                    |
| An action finished and the result is not visible | Toast                                                           | "Replay queued · View"                                                 |
| A reversible action was applied                  | Toast with **Undo**                                             | "Role changed to Admin · Undo"                                         |
| An action failed                                 | Toast with **Try again**, plus field errors if they apply       | "Couldn't save the rule · Try again"                                   |
| The resource has an ongoing problem              | One compact alert at the top: problem, cause, fix               | "106 of 107 attempts failed · the app answered HTTP 500 · Open events" |
| Something needs attention later                  | Notification bell                                               | "Crane disconnected"                                                   |

**Do**

- Keep inline errors light: one line of text beside the cause, in a space that's reserved, so nothing shifts.
- Make every failure message say what happened and what to do next.
- Show a load error once, in the place of the content.

**Don't**

- Insert a big success or error box into a form or page after an action ("Sign-in failed" in a card above the form).
- Toast a normal step change (email → code), or toast and show an inline error for the same thing twice.
- Show a generic error ("Dashboard error · Request failed") next to an empty state that contradicts it.
- Offer **Retry** where retrying can't help (an invalid ID, a missing permission).

## 5. Copy

**Do**

- Write one-line descriptions. Say what the user can do or what happened.
- Use the resource's name instead of a generic word ("Acme", not "this resource").
- Use the same name for a thing everywhere: page title, sidebar item, button and link. Use "New <thing>" for the button that opens a create dialog and for the dialog title, and "Create <thing>" for its submit button.
- Mark optional fields as optional. Leave required fields unmarked.
- Put technical detail in `docs/` and link to it where it helps.

**Don't**

- Explain things that aren't on the page ("Installing your own instance?", "This instance is invite-only…").
- Show internals: environment variable names (except where the user must set one, such as setup), queues, executors, containers, API routes.
- Write paragraphs inside empty states or under titles.
- Use red asterisks on every field, or a different name for the trigger and the dialog title ("Create project" opening "New project").
- Leave jargon such as "inherited from above" without showing where it is inherited from.

## 6. Status, numbers and time

**Do**

- Take every status label and color from the **status dictionary**. An item has one status, the furthest stage it reached; extra history goes beside the chip ("107 attempts · 106 failed").
- Use the color meanings consistently: success = done, warning = needs a look or is retrying, danger = failed, accent = in progress, default = waiting.
- Format all dates, numbers and sizes with the **app's locale** (`en-US` today, via `I18nProvider` at the root and the shared formatters), in the viewer's timezone. When translations come, the app locale changes and everything follows.
- Show relative times in lists ("5 hr ago", "Yesterday 22:15"), with the absolute time in a tooltip and in `<time datetime>`.

**Don't**

- Use the browser's locale: `toLocaleString()` without the app locale, native validation messages, or unlocalized React Aria strings. (These put German dates and "Schließen" into the English UI.)
- Give one state several names (Completed / Succeeded / Delivered / Handler completed), or one name several meanings. "Live" means real-time updates only.
- Hide failures behind a success label (an event marked "Delivered" after 106 failed attempts).

## 7. Long values

**Do**

- Show URLs, IDs, tokens and keys in monospace, on one line, **truncated in the middle** (start and end visible), with a copy button and a tooltip holding the full value.
- Replace raw IDs with names where a name exists; keep the ID one click away.

**Don't**

- Let a URL wrap mid-word, get cut off by its container, or push the layout wider.

## 8. Lists, filters and details

**Do**

- Make the whole row a link. Put row actions in a ⋯ menu at the right edge.
- Use one filter row: search (`/` focuses it), time range, the most used select, and a **Filters** button for the rest. Show active filters as removable chips with "Clear all". Keep filters in the URL.
- Offer quick tabs with counts for the common question ("All · Needs attention · In progress").
- Allow selecting rows at any time. Selecting swaps the filter row for a selection bar ("3 selected · Select all 12 · Replay…").
- Give things people share a full page with its own URL (`/events/{id}`). Back returns to the same filtered list. Offer Newer/Older stepping.
- Open a detail page on the part that needs attention.
- Page long lists: 50 rows by default, with a "per page" choice of 25, 50 or 100 that the table remembers. `ResourceTable` does this.
- Keep a table a table while its required columns fit; let low-priority columns (`optional`) drop out first. Card rows are for phones.

**Don't**

- Make an eye icon the only way into a row.
- Use a separate "select mode", or show "0 selected" permanently.
- Repeat in filters what the scope bar already chose (workspace, project).
- Show a 10-option select where three quick tabs answer most questions.
- Put a detail people need to link to in a modal.

## 9. Create, edit and delete

**Do**

- Create dialogs ask for the name first. The slug is derived from it and shown with an optional "Edit".
- After creating, open the new resource and show the next step.
- Save single settings (a switch, an inline role select) immediately, with a toast that offers Undo.
- Present choices with consequences (HTTP vs Crane, failover vs send to all, replay version) as option cards with a one-line outcome. Default to the safest option.
- Show a secret once, with Copy and an "I saved this key" confirmation.
- Put destructive actions at the bottom of the ⋯ menu, in danger color. Open a confirm dialog that names the object and the consequence ("Deletes Example project and its 1,301 events"). Ask to type the name only for an organization or project.
- When a delete is blocked, say why and how to fix it.

**Don't**

- Put red trash buttons inline in rows or card headers.
- Require a slug field, or add a separate Save button for a single toggle.
- Read a stored secret back into a field. Use an empty replacement field that keeps the current value unless changed.

## 10. Empty, restricted and error states

Every screen has five designed states: loading, empty, filtered empty, error, no access.

**Do**

- Loading: a skeleton in the final layout, shaped like what the page showed last time (same rows, columns and layout; `ResourceTable` remembers this per page). A spinner only for small panels.
- Moving between pages: show the data from earlier in this visit at once and refresh it immediately (`useApiResource` from `@lib/use-api-resource`), with `RefreshHint` while it loads. A full reload starts with the skeleton; nothing from an earlier visit is shown.
- Empty: the real next step with real data, such as the route URL and a copyable test `curl`, or a recommended rule in one click.
- Filtered empty: restate the filters and offer computed ways out ("Last 7 days · 2 events", "Clear all filters").
- No access: say who can grant access and offer "Request access".
- Unknown resource or URL: a 404 with a link back to the list.

**Don't**

- Render a blank page or only a title (unknown `?section=` values, missing permission).
- Show a dead end ("Scripts are restricted.") without saying who can help.

## 11. Navigation and scope

**Do**

- Use the scope bar: breadcrumb segments that double as switchers (organization › workspace › project › route), and one sidebar for the current scope.
- Keep the same sidebar groups at every scope. **Every sidebar item has an icon**, one icon per concept, on desktop and in the mobile drawer.
- Show inherited settings in the same list under "From <scope>", locked, with a link to where they are set.
- Make Ctrl K search pages, resources and actions, grouped, with the current scope first. Escape always closes it.

**Don't**

- Put settings pages under a misleading group (the workspace overview under "Settings").
- Use icon-only buttons in headers without labels or tooltips.
- Make inheritance invisible, so users can't tell which rules apply.

## 12. Live data

**Do**

- Show a "Live" chip with a pause button. When the connection drops, show "Reconnecting…"; after a few failed attempts in a row, show "Not live" instead of reconnecting forever.
- Insert new rows at the top with a short highlight. While the user has scrolled, selected rows or paused, collect them in an "N new" pill instead.

**Don't**

- Show a Refresh button next to a live indicator.
- Move rows under the user's pointer.
- Show "Live" when the view isn't actually updating.

## 13. Mobile (390 px)

**Do**

- Keep the same information and actions as desktop, in a different arrangement.
- Turn tables into tappable two-line card rows (at least 44 px, visible pressed state, chevron).
- Make tab bars equal-width segments that fit, or a Select when there are more than three or four tabs.
- Put filters in a bottom sheet, with a count badge on the Filters button.
- Constrain overlays to the viewport. Their content scrolls; their buttons stay visible.

**Don't**

- Scroll tables sideways inside a card, or hide columns the user needs.
- Let tabs, chips or text run off the screen.
- Stack three tall KPI cards before any content. Use a two-column grid.

## 14. Settings and configuration

**Do**

- Give each setting one source of truth. If the deployment manages it, show it read-only and say so.
- Describe exactly what a security policy enforces, next to the control.
- Keep enrollment and recovery actions reachable even when access is restricted.

**Don't**

- Offer a dashboard setting that something else silently overrides.
- Commit one choice twice (a toggle plus a separate "Save security policy" button).

## 15. Verification

Before calling UI work done:

1. Render every changed screen at **390 px and 1280 px**, in every state: loading, empty, filtered empty, error, no access, populated, and long values.
2. Check that **nothing clips**: no element wider than its container unless it scrolls on purpose, and no text cut without an ellipsis and tooltip.
3. Use the real input: keyboard, paste, touch, hover, focus. Test back, cancel and unsaved changes.
4. Check that side-by-side cards have equal heights and that nothing shifts when messages appear.
5. Report what you verified in the browser separately from what you only read in code.
