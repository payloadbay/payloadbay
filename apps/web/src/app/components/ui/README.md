# Payload Bay UI component catalog

Check this catalog **before designing a screen or writing a new UI composition**.
Reuse public HeroUI first, then these project components. If a matching component
is planned below, implement/extend it here and exercise it in the review gallery;
do not create a competing page-local version. Planned entries are not implemented
components. Do not import Pro implementations into this directory.

## Design-rework components (issue #114)

Use these for every new or rebuilt screen; they implement `docs/contributing/ui-ux-rules.md`.
Never build a page-local version of these patterns.

| Pattern                              | Component                                                                                                                                                     | Import                                                 | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dates, numbers, sizes                | `formatNumber`, `formatCompact`, `formatPercent`, `formatBytes`, `formatDate`, `formatTime`, `formatDateTime`, `formatElapsed`, `formatRelative`, `pluralize` | `@lib/format`                                          | App locale only (`APP_LOCALE`), never `toLocaleString()`.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Relative time                        | `RelativeTime`                                                                                                                                                | `@components/ui/relative-time`                         | "5 hr ago", absolute time in a tooltip and `<time>`.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Status                               | `StatusChip` + `resolveStatus`                                                                                                                                | `@components/ui/status-chip`, `@lib/status`            | Labels and colors come only from the status dictionary. `label` overrides the text but keeps the color (an HTTP chip reads "HTTP 503" in the `http` domain); `suffix` appends a detail such as " · v3".                                                                                                                                                                                                                                                                          |
| IDs, URLs, tokens                    | `CopyableValue`                                                                                                                                               | `@components/ui/copyable-value`                        | Mono, one line, middle truncation, copy, tooltip.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Action feedback                      | `notify.done(title, { undo })`, `notify.failed(title, { retry })`                                                                                             | `@lib/feedback`                                        | Toasts with Undo / Try again. Field errors stay under the field.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Page grid                            | `BentoGrid`, `BentoGrid.Item span mobile`                                                                                                                     | `@components/ui/bento-grid`                            | 12 columns, 16 px gutters, equal-height rows; `mobile='half'` pairs KPI cards.                                                                                                                                                                                                                                                                                                                                                                                                   |
| Ongoing problem                      | `ProblemAlert`                                                                                                                                                | `@components/ui/problem-alert`                         | Problem, cause, fix. Not for action results. Below `sm` it stacks: text on top, actions on their own wrapping row, dismiss pinned top right.                                                                                                                                                                                                                                                                                                                                     |
| Numbers                              | `KPI` (`segments`, `segmentsLabel`, `badge`, `KPI.Chart`)                                                                                                     | `@components/ui/display`                               | Compact card with sparkline and delivered/failed meter.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Split bar                            | `SegmentedMeter`                                                                                                                                              | `@components/ui/segmented-meter`                       | Success / danger / warning parts with `aria-valuetext`.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Time chart                           | `TimeHistogram`, `HistogramLegend`, `outcomeColors`                                                                                                           | `@components/ui/time-histogram`                        | Stacked bars over time, shared outcome colors, optional drag-to-select range.                                                                                                                                                                                                                                                                                                                                                                                                    |
| Record lists                         | `ResourceTable`                                                                                                                                               | `@components/ui/resource-table`                        | Row links, ⋯ menu, selection, empty slot. Fits its own width: `optional` columns drop first, then two-line card rows. Pages lists over 25 rows (50 per page by default, 25/50/100 remembered). While loading, a skeleton with the shape it had last time on that page (`table-memory.ts`).                                                                                                                                                                                       |
| Data loading                         | `useApiResource`, `peekApiCache`, `RefreshHint`                                                                                                               | `@lib/use-api-resource`, `@components/ui/refresh-hint` | Stale-while-revalidate within a visit: cached data at once, refreshed immediately, "Updating…" meanwhile. Memory only; a reload shows the skeleton.                                                                                                                                                                                                                                                                                                                              |
| Row actions                          | `RowMenu`                                                                                                                                                     | `@components/ui/row-menu`                              | ⋯ menu; destructive items last, in their own section.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Filters                              | `FilterBar`, `FilterSelect`, `QuickTabs`, `SelectionBar`                                                                                                      | `@components/ui/filter-bar`                            | Search with `/`, inline selects, Filters popover, removable chips; segmented quick tabs that fit on phones.                                                                                                                                                                                                                                                                                                                                                                      |
| Confirm                              | `ConfirmDialog`                                                                                                                                               | `@components/ui/confirm-dialog`                        | Names the object and consequence; `typeToConfirm` only for organizations and projects.                                                                                                                                                                                                                                                                                                                                                                                           |
| One-time secret                      | `SecretRevealDialog`                                                                                                                                          | `@components/ui/secret-reveal-dialog`                  | Value with Copy and "I saved this …".                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Choices with consequences            | `OptionCards`                                                                                                                                                 | `@components/ui/option-cards`                          | Radio cards with a one-line outcome. Every card shows its radio inline left of the title (empty ring when unselected); icon and badge on the title row, description below. The whole card is the click target.                                                                                                                                                                                                                                                                   |
| Create                               | `CreateScopeDialog`, `DialogFooter`                                                                                                                           | `@components/ui/dialog-form`                           | Name first, URL name derived with optional Edit (`SlugField`), no asterisks. Trigger and title "New <thing>", submit "Create <thing>".                                                                                                                                                                                                                                                                                                                                           |
| Secret by name                       | `SecretNameField`                                                                                                                                             | `@components/ui/secret-name-field`                     | Picks a secret name: lists the known ones, allows typing, and offers "Create NAME" for a new name when `onCreate` is given. Use it wherever a form asks for a secret name instead of a plain input.                                                                                                                                                                                                                                                                              |
| URL name                             | `SlugField`, `slugify`, `slugPattern`, `slugHint`                                                                                                             | `@components/ui/slug-field`                            | The derived identifier of a new resource: preview row with Edit, then an input. One label ("URL name") and one error text everywhere.                                                                                                                                                                                                                                                                                                                                            |
| Text fields that are not credentials | `PlainInput`, `PlainTextArea`, `plainFieldProps`                                                                                                              | `@components/ui/plain-input`                           | HeroUI `Input` / `TextArea` (default `variant='secondary'`) with `autoComplete="off"`, `data-1p-ignore`, `data-lpignore`, `data-bwignore`, so password managers stay off names, URLs, slugs, headers and search. `mono` adds monospace and turns spell check off. Spread `plainFieldProps` on `NumberField.Input`, `SearchField.Input` and `InputGroup.Input`. Use the bare HeroUI `Input` only for credentials, with the real token (`email`, `one-time-code`, `new-password`). |
| States                               | `TableSkeleton`, `ListSkeleton`, `EmptyState` (with `children`), `ErrorState`, `NoAccessState`, `NotFoundState`                                               | `@components/ui/page-state`                            | Every screen designs all of them.                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Available local components

These are independent public-HeroUI/React-Aria/Recharts compositions. They are
used by the app for layout, navigation, search, setup, empty states and charts,
and by the review gallery for the remaining reusable patterns. This is not a claim
of complete upstream API equivalence.

| Component           | Import                                 | Contract                                                                                                                                          |
| ------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| SetupSteps          | `@components/ui/setup-steps`           | Required labels and current step; size, motion preference and style hooks. Fractional connector progress supported.                               |
| ResourceEmptyState  | `@components/ui/resource-empty-state`  | Title, description, optional icon and action; use a caller-owned dashed container where appropriate.                                              |
| MetricLineChart     | `@components/ui/metric-line-chart`     | Hour-labelled numeric count points and explicit metric definitions. Integer/compact axes, matching tooltip rows, animation off.                   |
| CommandSearch       | `@components/ui/command-search`        | Controlled open state, actual items and selection callback; virtual-focus keyboard filtering and clear. One instance owns Mod+K.                  |
| DashboardLayout     | `@components/ui/dashboard-layout`      | Brand/page slots, navigation render function, controlled mobile open state, close lifecycle, side/width/surface/motion. Desktop rail via Mod+B.   |
| SidebarNavigation   | `@components/ui/sidebar-navigation`    | Groups, links/icons, current item, contextual back action; collapsed accessible links and tooltips. Caller owns authorization and routing guards. |
| useNavigationSearch | `@components/ui/use-navigation-search` | Coordinates layout and search. Search waits for navigation to finish closing; navigation shortcuts cannot replace an open search dialog.          |

Page primitives (use these instead of hand-writing a page title, section card or
loading/empty/error block; the signed-in shell and the signed-out auth frame
live in `components/shell` and are applied by the route-group layouts):

| Component                                           | Import                        | Contract                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page, PageHeader                                    | `@components/ui/page-header`  | `title`, optional `eyebrow` (resource type, overview pages only), `description`, `meta` (status chips), `actions` (first is the primary action) and `breadcrumbs` slot. `Page` adds the standard vertical rhythm and `className` for width limits.                                                                                                                                                         |
| PageSection                                         | `@components/ui/page-section` | Titled block with optional description and actions; `card` wraps it in the shared section card (`AppSection`, icon optional) for settings groups.                                                                                                                                                                                                                                                          |
| LoadingState, EmptyState, ErrorState, NoAccessState | `@components/ui/page-state`   | Status spinner (`panel`/`page`/`screen`), dashed `ResourceEmptyState` (`bare` inside cards), an alert with a retry action and a no-permission state (no retry). Explain a failed load once; do not also toast.                                                                                                                                                                                             |
| TableSkeleton, ListSkeleton                         | `@components/ui/page-state`   | Public HeroUI `Skeleton` placeholders for a loading table (`rows`, `columns`) or list (`rows`). Fixed row heights avoid layout shift. One `role="status"` region with `aria-busy` and a screen-reader `label`; the bones are `aria-hidden`. Shimmer stops under `prefers-reduced-motion`. Use on pages whose real content is a table or list; keep `LoadingState` for forms, detail views and short waits. |

`useTableReorder` (`@components/ui/use-table-reorder`) combines handle-only pointer
and touch sorting with React Aria keyboard drag/drop. The caller owns the ordered
items and persistence, supplies stable IDs and a unique table group, and attaches
the returned handle bindings plus row `data-reorder-id`/`data-reorder-group`.

Request-protection screens share `ConditionBuilder`
(`@components/request-condition-builder`): a controlled bounded AND/OR/NOT tree,
field-specific operators and a read-only expression preview. Persist and execute
the validated contract tree, never the preview text.

Components carry no stylesheet. HeroUI decides how controls look; local
components style themselves with Tailwind utility classes in `className`, HeroUI
props/slots and `data-*` state variants (`data-[collapsed=true]:`, `group-data-…`),
and use responsive variants (`md:`, `max-sm:`) for mobile and desktop differences.
There are no `pb-*` classes, no `!important` and no `@keyframes` files: motion
uses Tailwind's `animate-*`/`transition-*`, HeroUI's own keyframes or the `motion`
library, with `motion-reduce:` variants. Inline `style` is reserved for dynamic
values and only sets a CSS custom property that a Tailwind arbitrary value reads
(for example `--navigation-width`). Tailwind utilities sit in a higher CSS layer than
HeroUI component styles, so overriding a HeroUI default needs no `!important`.
Merge a caller's `className` with `cn` from `@lib/cn`. The only stylesheets are
`styles/brand-theme.css` (the HeroUI theme token block, regenerated from the brand
repository) and `styles/globals.css` (Tailwind and HeroUI imports, font, body);
re-pasting the theme block restyles every component. Tests and scripts select by
role, label or `data-slot`/`data-*` attributes, not by class names.
`SetupSteps` accepts paired `--pb-step-accent` and `--pb-step-foreground` custom
properties. Never change only the background token when customizing the completed
state. `DashboardLayout` takes `pageScroll` for the application shell (document
scroll with a sticky header); without it the page scrolls inside the layout box.

Example composition (provide your resource data and routing handler):

```tsx
const overlays = useNavigationSearch();

<DashboardLayout
  brand={brand}
  navigationLabel='Project navigation'
  open={overlays.navigationOpen}
  onOpenChange={overlays.onNavigationOpenChange}
  onClosed={overlays.onNavigationClosed}
  navigation={(collapsed) => (
    <SidebarNavigation
      label='Project navigation'
      title={project.name}
      collapsed={collapsed}
      groups={groups}
      activeId={activeId}
      onNavigate={guardedNavigate}
    />
  )}
>
  {page}
</DashboardLayout>
<CommandSearch
  items={searchItems}
  open={overlays.searchOpen}
  onOpenChange={overlays.onSearchOpenChange}
  onAction={navigateFromSearch}
/>
```

### Keyboard shortcuts

All global key handling goes through one window `keydown` listener in
`ui/use-shortcuts.ts`; components subscribe with its hooks instead of adding their own
listener. Held keys and IME composition never reach a handler.

| Hook                                   | Keys                                          | Rules                                                                                                                                               |
| -------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useModK`                              | Ctrl/Cmd K                                    | One mounted component owns it (`CommandSearch`).                                                                                                    |
| `useNumberShortcut(onNumber, enabled)` | Alt 1-9, Ctrl 1-9 on macOS                    | Only while an overlay is open; works inside its search field; matches the physical digit key.                                                       |
| `useSingleKeyShortcut(keys, onKey)`    | `?`, `/`                                      | Never in inputs, textareas, selects, contenteditable or the code editor; never with Ctrl/Alt/Cmd or while a dialog or menu is open.                 |
| `useSingleKeyShortcuts()`              | The account preference "Single-key shortcuts" | On by default, kept in `localStorage` (`payloadbay:single-key-shortcuts`), session-only when storage is unavailable. Off disables `?` and `/` only. |

`CommandSearch` and the scope switcher number the visible rows after filtering; the
first nine always show a Kbd hint; the hovered or focused row shows the Enter hint instead. Cmd+1-9 is
reserved by browsers for tab switching, so macOS uses Ctrl and other platforms Alt.
The `?` help (`shell/shortcut-help.tsx`) also opens from the account menu.

Keep permission filtering, Next.js navigation, the existing cancelable navigation
event, and unsaved-change protection at the application boundary. The components
must not invent access rights or silently bypass those checks. `onAction` reports
an item id, not a trusted URL. Render only items the current user may access.

## Extended component library

The requested selection has **52 review entries** plus the original `Loader` (53 gallery entries), including existing shared
components and the public HeroUI Tooltip. Kanban is excluded. Each entry has a
licensed reference and an independent/public implementation in the live gallery.
These are functional local implementations for review; advanced Pro feature/API
parity and production adoption are separate acceptance steps.

| Module (`@components/ui/…`) | Exports                                                                                                                               | Implemented behavior                                                                                                                                                                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `charts`                    | Chart, AreaChart, BarChart, ComposedChart, LineChart, PieChart, RadarChart, RadialChart, ChartTooltip, ChartTooltipRow                | Responsive frames, public-theme axes, metric-independent tooltip formatting, Cartesian/polar series and Recharts configuration.                                                                                                                                                                                |
| `tooltip`                   | Tooltip                                                                                                                               | Public HeroUI Tooltip, including its existing keyboard/pointer and motion behavior.                                                                                                                                                                                                                            |
| `agenda`                    | Agenda                                                                                                                                | Day/week/month/list browsing, overlapping timed-event lanes, all-day events, selection/create callbacks, date navigation. Locale and timezone-aware Date instants; drag/resize, keyboard edits and spanning events.                                                                                            |
| `action-bar`                | ActionBar                                                                                                                             | Selection count, caller-provided actions, clear, animated floating toolbar.                                                                                                                                                                                                                                    |
| `carousel`                  | Carousel                                                                                                                              | Embla touch dragging, previous/next, indicators, loop configuration, inactive-slide focus protection and announcements.                                                                                                                                                                                        |
| `data-grid`                 | DataGrid                                                                                                                              | Public HeroUI table with search, numeric/text sorting, selection, column resizing, custom cell renderers and row-action callback.                                                                                                                                                                              |
| `file-tree`                 | FileTree                                                                                                                              | React Aria hierarchy, selection and keyboard behavior; actual-height expansion/collapse and row opacity transitions; reduced-motion bypass, selection and reorder handles.                                                                                                                                     |
| `floating-toc`              | FloatingToc                                                                                                                           | Section links, intersection-based current location, popover navigation and reduced-motion-aware scrolling.                                                                                                                                                                                                     |
| `hover-card`                | HoverCard                                                                                                                             | Delayed pointer/focus disclosure, interactive content, close delay, keyboard/click access and public-popover dismissal.                                                                                                                                                                                        |
| `display`                   | ItemCard, ItemCardGroup, KPI, KPIGroup, ListView, Timeline, Widget                                                                    | Resource rows and actions; formatted values (numbers localized, text such as a duration shown as given), gradient sparklines, trends/progress; selectable keyboard lists; timestamped timeline; public Card composition. Overview and Jobs metric cards use KPI.                                               |
| `dialog-form`               | CreateScopeDialog, DialogFooter                                                                                                       | One create dialog for organizations, workspaces and projects (optional parent select, name, derived slug; a failed create keeps the dialog and input and shows a failure toast). `DialogFooter` is the single modal footer: secondary cancel left, one primary action rightmost, pending state on the primary. |
| `content`                   | CodeBlock, Markdown                                                                                                                   | Escaped Shiki highlighting, copy feedback, optional line numbers; GFM Markdown with raw HTML disabled and safe default URL handling.                                                                                                                                                                           |
| `loader`                    | Loader                                                                                                                                | Original indeterminate indicator: ring, dots, pulse, wave, classic and scan variants; sm/md/lg; Spinner color set plus muted default. `role="status"` with a label; still frame under reduced motion.                                                                                                          |
| `feedback`                  | TextShimmer, NumberValue, PressableFeedback, TrendChip                                                                                | Theme-aware shimmer, localized number formatting, press ripple and cancellable hold confirmation, semantic trend states.                                                                                                                                                                                       |
| `resizable`                 | Resizable                                                                                                                             | Installed react-resizable-panels engine, keyboard/touch/pointer handles and native panel sizing props.                                                                                                                                                                                                         |
| `cell-controls`             | CellColorPicker, CellSelect, CellSlider, CellSwitch, CheckboxButtonGroup, InlineSelect, NativeSelect, NumberStepper, RadioButtonGroup | Public HeroUI controls and compact compositions; labelled state, selection, bounds and disabled behavior. NativeSelect is the explicitly requested native browser control.                                                                                                                                     |
| `drop-zone`                 | DropZone                                                                                                                              | Keyboard file chooser, drag/drop, type/size/count checks, duplicate prevention, per-file removal and associated errors. File contents/upload permissions remain application responsibilities.                                                                                                                  |
| `rich-text-editor`          | RichTextEditor                                                                                                                        | Tiptap structured JSON, bold/italic/strike, headings, lists, code blocks, undo/redo, selection-aware toolbar and read-only mode.                                                                                                                                                                               |
| `context-menu`              | ContextMenu                                                                                                                           | Pointer context action, touch long press with movement cancellation, Shift+F10, disabled/destructive actions and focus restoration.                                                                                                                                                                            |
| `navbar`                    | Navbar                                                                                                                                | Brand, links/current page and action slots; mobile navigation sheet.                                                                                                                                                                                                                                           |
| `segment`                   | Segment                                                                                                                               | Public radio semantics and arrow-key selection with a shared moving indicator.                                                                                                                                                                                                                                 |
| `emoji-picker`              | EmojiPicker                                                                                                                           | Public React Aria search/grid, bundled emoji data or caller-provided items, skin tones and selection callback. No third-party picker UI or React adapter.                                                                                                                                                      |
| public HeroUI               | Sheet                                                                                                                                 | Native public HeroUI Sheet: scroll snapping, four placements, nested roots, focus restoration and close controls.                                                                                                                                                                                              |

Existing `DashboardLayout`, `SidebarNavigation`, `CommandSearch`, `SetupSteps`,
`ResourceEmptyState` and `MetricLineChart` remain in the initial table above.

Example chart composition:

```tsx
import { AreaChart } from "@components/ui/charts";

<AreaChart data={points} label='Accepted requests' height={240}>
	<AreaChart.Grid />
	<AreaChart.XAxis dataKey='hour' />
	<AreaChart.YAxis allowDecimals={false} />
	<AreaChart.Area dataKey='accepted' name='Accepted' stroke='var(--accent)' fill='var(--accent)' fillOpacity={0.12} isAnimationActive={false} />
	<AreaChart.Tooltip />
</AreaChart>;
```

Do not confuse a shared primitive with an application subsystem. The agenda does
not persist bookings, the rich editor does not send email, and the grid does not
fetch or authorize rows. Callers supply those behaviors. The grid supports measured pinned columns, tree rows, virtualization and reorder callbacks; callers persist the resulting changes. The agenda reports created, moved and resized instants through `onEventCreate`, `onEventMove` and `onEventResize`; callers own persistence.

## Public HeroUI components first

These public `@heroui/react` components are used directly; the catalog does not
wrap them because their own API is stable. Kept local choices state the reason.

| Component       | Decision | Where / reason                                                                                                                                                                                                                                         |
| --------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AlertDialog     | Used     | Every destructive or discard confirmation (delete project item, revoke key, delete saved test, remove sign-in provider, sign out of other devices or everywhere, unsaved changes). A confirmation step inside an edit form stays in that form's Modal. |
| Alert           | Used     | Preview notice banner and code-editor errors. `ErrorState` stays a centered empty-style panel with a retry action, which Alert does not offer.                                                                                                         |
| Badge           | Used     | Notification count on the bell button.                                                                                                                                                                                                                 |
| Disclosure      | Used     | Code problems list and request-condition expression preview (replaces native `details`).                                                                                                                                                               |
| ScrollShadow    | Used     | Notification list and scrolling response, decision and log blocks.                                                                                                                                                                                     |
| Kbd             | Used     | Search shortcut hints in the navigation and command search.                                                                                                                                                                                            |
| Skeleton        | Used     | `TableSkeleton` and `ListSkeleton` (`page-state`): table and list pages show a placeholder with the shape of their content while loading. Other loads keep `LoadingState`.                                                                             |
| Pagination      | Kept out | Lists use cursor-based "Load more"; there is no total or page index to paginate.                                                                                                                                                                       |
| DateRangePicker | Kept out | No screen filters by date range. The Agenda navigates a calendar period, which is a different interaction.                                                                                                                                             |
| TagGroup        | Kept out | Chips are read-only status labels; no screen edits a removable tag list.                                                                                                                                                                               |
| Meter           | Used     | Usage page: used of limit for each finite organization limit (workspaces, projects, acceptance window). Warning from 80%, danger at the limit; unlimited limits stay text, no meter.                                                                   |
| ProgressCircle  | Kept out | No determinate circular progress exists. KPI progress keeps `ProgressBar`.                                                                                                                                                                             |
| Spinner         | Used     | Compact loading (`LoadingState` panel size, buttons). `Loader` is used for page and screen loading.                                                                                                                                                    |

## Evidence and motion

The comparison imports these exact components through `@components/ui/*`; there
is no second replacement implementation in the gallery. The standalone builder
rejects Pro code in their dependency graph. Browser checks cover mobile/desktop,
keyboard, overlays, guards, chart contracts, contrast and actual motion frames.
Run the existing regression/motion/preview scripts plus `verify-catalog.mjs` and
`verify-catalog-interactions.mjs` against the review server after
changing a contract. See [motion policy](../../../../design-review/MOTION.md): match
component-specific reduced motion; never blanket-disable every descendant.

Approved gallery presets are integrated where the product currently uses them.
Physical-device testing and advanced API acceptance remain separate checks.

The registered `tests/acceptance/ui-catalog.spec.ts` suite exercises public gallery
variants, selection, keyboard navigation, drag/resize callbacks and editor commands.
Its private source maps feed the same per-file coverage gate as application tests;
manual comparison checks complement that evidence.

## Source review and approval boundary

The [source review matrix](../../../../design-review/SOURCE-REVIEW.md) records
what the installed Pro components actually do and which features these local APIs
cover. Reuse must respect that boundary: the local descriptor APIs deliberately differ from Pro compound slot names.
Match state ownership, event handling, focus, layout and motion as well as the
visible preset. Exercise the interaction that owns the behavior, including hover,
held presses, keyboard navigation, resizing and touch, before marking it verified.

Modal footers use `DialogFooter`; a step transition inside a dialog changes the
dialog content and never toasts. Field errors stay on their control (`FieldError`);
only an action that failed is a toast.

`KPI.Chart` supplies a themed gradient sparkline. `KPIGroup` accepts horizontal or
vertical orientation and an explicit `KPIGroup.Separator`. Generic `NumberValue`
is localized static text; the animated display belongs to `NumberStepper`.
Markdown fenced blocks use the shared highlighted/copyable `CodeBlock`.

## Optional behavior fixtures

Expand **Additional interaction cases** in the review catalog to exercise RTL
thumbnails, virtual collections, persisted panels, nested actions/sheets, contextual
sidebar pages, vertical steps, streaming Markdown and editor slash commands.
`verify-parity-gaps.mjs` checks these paths. Resizable numeric sizes mean percentages;
use explicit `px` strings for pixel sizes. `Agenda.timeZone` defaults to the browser
zone, and callbacks retain real instants. `RichTextEditor` accepts extensions,
placeholder/length options, suggestions and optional bubble/floating content.
`Markdown.streaming` uses Streamdown with raw HTML disabled. Emoji picker uses
React Aria with caller-provided items or the bundled public emoji dataset.

### Caller styling

Wrappers retain the className/style props their public types accept, including
React Aria state-based render props. Widget classes are appended on each slot.
ListView virtualization reserves height, overflow, display and padding; other
caller styles survive. NativeSelect fullWidth reserves width but retains other
select styles. Regression fixtures are separate from the visual comparisons.

### Agenda event ownership

Agenda renders caller-supplied events and emits `onEventCreate({start, end})`,
`onEventMove(id, start, end)`, `onEventResize(id, start, end)`,
`onEventDelete(id)` and `onEventSelect(id | null)`. Dates are absolute instants,
converted through the supplied timeZone for display. Selection supports controlled
selectedEventId or defaultSelectedEventId. The component does not save events or
open an editor; the caller chooses how to handle these actions. Move and resize
are independently enabled by their callbacks. Delete/Backspace requests deletion
of the selected event; Escape clears selection. The review fixture records callback
payloads and leaves persistence to its caller.

Emoji categories filter the grid using the bundled dataset. Search spans all
categories; All also keeps caller-provided items reachable. Skin tones apply to
both category browsing and search results.

## Settings sections

`AppSection` (`@components/ui/app-section`) owns the settings card, header,
content padding and optional action/footer slots. `icon` (a React element),
`title`, `description` and `children` are required. Icons render at 20px, with
consistent title/description alignment. Pass form or table content as children;
use `actions` for section-header controls and `footer` for section-level actions.
Do not supply nested Card.Header or Card.Content wrappers. Keep unrelated data
summaries, editor surfaces and page headings in their appropriate compositions.
Account, Organization security and scoped Request protection use this component.
The live subpage comparison imports this exact production component.

### Public Sheet

Import `Sheet` directly from `@heroui/react` (3.2.7+). The former local Sheet and
its CSS have been removed. Use compound Header/Heading/Body/Footer and
`Sheet.NestedRoot` for nested sheets. Snap-point numbers are pixels; CSS length
strings are supported. The native handle is decorative to assistive technology;
provide CloseTrigger or Sheet.Close for keyboard dismissal. Do not recreate the
old fractional snap-point or activeSnapPoint API on top of the public component.
