"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Avatar, Button, Drawer } from "@heroui/react";
import { IconClipboardList, IconRefresh, IconRobot } from "@tabler/icons-react";
import { useDashboard, useEdition } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState, NoAccessState } from "@components/ui/page-state";
import { ResourceTable, type ResourceColumn } from "@components/ui/resource-table";
import { FilterBar, FilterSelect } from "@components/ui/filter-bar";
import { RelativeTime } from "@components/ui/relative-time";
import { CopyableValue } from "@components/ui/copyable-value";
import { ScopeName, useScopeLineage, type SettingsScopeType } from "@components/scoped-settings";
import { timeRanges } from "@components/events/use-event-filters";
import { api } from "@lib/api-client";
import { notify, useFeedbackToast } from "@lib/feedback";
import { useApiResource } from "@lib/use-api-resource";
import { EditionLink } from "@components/edition-link";
import { RefreshHint } from "@components/ui/refresh-hint";
import { formatDateTime, pluralize } from "@lib/format";
import { deletedUserName } from "@contracts/account";
import { includesEdition, neededEdition, registeredAuditDays } from "@contracts/editions";
import type { AuditPage } from "@contracts/audit";
import type { ScopeRef } from "@domain/authorization";

type Entry = AuditPage["items"][number];

/** "request.protection_changed" → "Request protection changed". The raw key stays in the detail drawer. */
export function auditActionLabel(operation: string) {
	const words = operation.replace(/[._-]+/g, " ").trim();

	return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `system` and its named parts such as `system:retention`. */
function isSystem(actor: string) {
	return actor === "system" || actor.startsWith("system:");
}

/** Deleted people share one name, so filter options tell them apart by the end of their ID. */
function actorOption(actor: { id: string; name: string | null }) {
	if (actor.name === deletedUserName) return `${deletedUserName} (…${actor.id.slice(-4)})`;

	return actor.name ?? (isSystem(actor.id) ? "System" : "Unknown user");
}

function actorLabel(entry: Entry) {
	return entry.actorName ?? (isSystem(entry.actor) ? "System" : "Unknown user");
}

function initials(name: string) {
	const parts = name.trim().split(/\s+/).filter(Boolean);

	return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

function Actor({ entry }: { entry: Entry }) {
	const name = actorLabel(entry);

	return (
		<span className='flex min-w-0 items-center gap-2'>
			{isSystem(entry.actor) ? (
				<IconRobot size={18} aria-hidden='true' className='text-muted shrink-0' />
			) : (
				<Avatar size='sm' className='size-6 shrink-0 text-[0.625rem]'>
					<Avatar.Fallback>{initials(name)}</Avatar.Fallback>
				</Avatar>
			)}
			<span className='truncate'>{name}</span>
		</span>
	);
}

/** Audit filters live in the URL, so a filtered view can be shared and survives Back. */
const filterKeys = ["q", "actor", "operation", "scope", "range"] as const;

type AuditFilters = Record<(typeof filterKeys)[number], string>;

function useAuditFilters() {
	const params = useSearchParams();
	const pathname = usePathname();
	const router = useRouter();

	const filters = useMemo(() => Object.fromEntries(filterKeys.map((key) => [key, params.get(key) ?? ""])) as AuditFilters, [params]);

	const update = useCallback(
		(patch: Partial<AuditFilters>) => {
			const next = new URLSearchParams(params.toString());
			for (const [key, value] of Object.entries(patch)) {
				if (value) next.set(key, value);
				else next.delete(key);
			}

			const query = next.toString();
			router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
		},
		[params, pathname, router],
	);

	return { filters, update };
}

function scopeTypeOf(entry: Entry): SettingsScopeType {
	return entry.scope.type as SettingsScopeType;
}

/** Audit history for a scope: newest first, filterable, with the raw values one click away. */
export function AuditLog({ scope }: { scope: ScopeRef }) {
	const dashboard = useDashboard();

	const held = scope.type === "instance" ? dashboard.me.permissions : ((scope.type === "organization" ? dashboard.organizations : scope.type === "workspace" ? dashboard.workspaces : dashboard.projects).find((resource) => resource.id === scope.id)?.permissions ?? []);
	const authorized = held.includes("audit.read");

	const { edition, basis, billingHref } = useEdition(scope);

	const licensed = includesEdition(edition, "registered");
	const scopeQuery = "&scopeType=" + scope.type + "&scopeId=" + scope.id;

	const lineage = useScopeLineage(scope.type === "instance" ? "instance" : scope.type, scope.id);

	const scopeName = lineage.at(-1)?.name ?? scope.type;

	const { filters, update } = useAuditFilters();

	// Search runs on the server; wait for a pause in typing before asking.
	const [search, setSearch] = useState(filters.q.trim());

	useEffect(() => {
		const timer = window.setTimeout(() => setSearch(filters.q.trim()), 250);

		return () => window.clearTimeout(timer);
	}, [filters.q]);

	// Relative ranges start at the minute of choosing or refreshing, so the request stays stable meanwhile.
	const [now, setNow] = useState(() => Date.now());

	const minutes = timeRanges.find((range) => range.id === filters.range)?.minutes;
	const from = minutes ? new Date(Math.floor(now / 60_000) * 60_000 - minutes * 60_000).toISOString() : "";

	const filterQuery = useMemo(() => {
		const params = new URLSearchParams();
		if (search) params.set("q", search);
		if (filters.actor) params.set("actor", filters.actor);
		if (filters.operation) params.set("operation", filters.operation);
		if (filters.scope) params.set("scope", filters.scope);
		if (from) params.set("from", from);
		const query = params.toString();

		return query ? "&" + query : "";
	}, [search, filters.actor, filters.operation, filters.scope, from]);

	const firstPage = useApiResource<AuditPage>(authorized && licensed ? "/audit?limit=50&facets=true" + scopeQuery + filterQuery : null);

	// Older pages ("Load more") belong to the first page they were loaded after; a refresh starts over.
	const [older, setOlder] = useState<{ after: AuditPage; items: Entry[]; nextCursor: AuditPage["nextCursor"] } | null>(null);
	const [loadingMore, setLoadingMore] = useState(false);
	const [open, setOpen] = useState<Entry | null>(null);

	const first = authorized ? firstPage.data : undefined;
	const extra = first && older?.after === first ? older : null;

	const data = useMemo(() => (first ? { ...first, items: extra ? [...first.items, ...extra.items] : first.items, nextCursor: extra ? extra.nextCursor : first.nextCursor } : null), [first, extra]);

	const error = firstPage.error ? firstPage.error.message || "Audit log is unavailable" : "";
	const pending = firstPage.isRefreshing || loadingMore;

	// A failed refresh keeps the entries on screen and says so once.
	useFeedbackToast(data ? error : "", "", { error: "Audit log could not be loaded" });

	async function refresh() {
		setOlder(null);
		if (minutes) setNow(Date.now());
		await firstPage.refresh();
	}

	async function loadMore() {
		if (!first || !data?.nextCursor) return;
		setLoadingMore(true);
		try {
			const page = await api<AuditPage>("/audit?limit=50" + scopeQuery + filterQuery + "&cursor=" + encodeURIComponent(data.nextCursor));
			setOlder({ after: first, items: [...(extra?.items ?? []), ...page.items], nextCursor: page.nextCursor });
		} catch (cause) {
			// A failed first page is explained in place; only a failed "Load more" needs a toast.
			notify.failed("Audit log could not be loaded", { description: cause instanceof Error ? cause.message : "Try again.", retry: () => void loadMore() });
		} finally {
			setLoadingMore(false);
		}
	}

	const items = useMemo(() => data?.items ?? [], [data]);

	const facets = first?.facets;

	const actors = useMemo(() => (facets?.actors ?? []).map((item) => [item.id, actorOption(item)] as const), [facets]);

	const actions = facets?.operations ?? [];

	const scopes = useMemo(() => (facets?.scopes ?? []).map((item) => [item.type + ":" + item.id, item.name ?? item.type] as const), [facets]);

	const rangeLabel = timeRanges.find((range) => range.id === filters.range)?.label ?? "";

	const active = [
		...(filters.actor ? [{ id: "actor", label: "Actor: " + (actors.find(([id]) => id === filters.actor)?.[1] ?? filters.actor), onRemove: () => update({ actor: "" }) }] : []),
		...(filters.operation ? [{ id: "action", label: "Action: " + auditActionLabel(filters.operation), onRemove: () => update({ operation: "" }) }] : []),
		...(filters.scope ? [{ id: "scope", label: "Scope: " + (scopes.find(([id]) => id === filters.scope)?.[1] ?? filters.scope), onRemove: () => update({ scope: "" }) }] : []),
		...(minutes ? [{ id: "range", label: rangeLabel, onRemove: () => update({ range: "" }) }] : []),
	];
	const anyFilter = active.length > 0 || Boolean(filters.q);
	// Facets cover the whole log of the scope, so an empty facet list means nothing was ever recorded.
	const neverRecorded = Boolean(facets) && actions.length === 0;

	function clearFilters() {
		update({
			q: "",
			actor: "",
			operation: "",
			scope: "",
			range: "",
		});
	}

	const columns: ResourceColumn<Entry>[] = [
		{ id: "action", label: "Action", render: (entry) => <span className='truncate font-medium'>{auditActionLabel(entry.operation)}</span> },
		{
			id: "actor",
			label: "Actor",
			width: 180,
			render: (entry) => <Actor entry={entry} />,
		},
		{
			id: "scope",
			label: "Scope",
			width: 170,
			optional: true,
			render: (entry) => <ScopeName type={scopeTypeOf(entry)} name={entry.scopeName ?? entry.scope.type} />,
		},
		{
			id: "resource",
			label: "Resource",
			width: 190,
			optional: true,
			render: (entry) => <span className='truncate'>{entry.resourceName ?? (entry.resourceId ? "Recorded resource" : "—")}</span>,
		},
		{
			id: "time",
			label: "Time",
			width: 120,
			render: (entry) => <RelativeTime value={entry.createdAt} className='text-muted text-sm' />,
		},
	];

	if (!authorized)
		return (
			<Page title='Audit log'>
				<NoAccessState title='Audit access is restricted' />
			</Page>
		);

	if (!licensed)
		return (
			<Page title='Audit log'>
				<EmptyState title={`The audit log needs ${neededEdition("registered", basis)}`} description={`Every action is still recorded. It shows here once ${basis === "plan" ? "the plan includes it" : "a license is active"}.`} icon={<IconClipboardList aria-hidden='true' />} action={<EditionLink basis={basis} billingHref={billingHref} />} />
			</Page>
		);

	return (
		<Page
			title='Audit log'
			description={scope.type === "instance" ? "Actions across Payload Bay" : `Actions in ${scopeName}`}
			actions={
				<>
					<RefreshHint isRefreshing={firstPage.isRefreshing} />
					<Button variant='secondary' onPress={() => void refresh()} isDisabled={pending}>
						<IconRefresh aria-hidden='true' size={18} />
						Refresh
					</Button>
				</>
			}
		>
			{edition === "registered" && (
				<p className='text-muted text-sm'>
					Shows the last {registeredAuditDays} days. The whole history needs {neededEdition("business", basis)}. <EditionLink basis={basis} billingHref={billingHref} className='text-sm' />
				</p>
			)}
			{!data ? (
				error ? (
					<ErrorState title='Audit history is unavailable.' description={error} onRetry={() => void refresh()} />
				) : (
					<ResourceTable label='Audit log' rows={[]} getId={(entry: Entry) => entry.id} columns={columns} mobile={() => ({ title: "" })} isLoading />
				)
			) : neverRecorded ? (
				<EmptyState title='No actions yet' description={`Changes in ${scope.type === "instance" ? "Payload Bay" : scopeName} appear here.`} icon={<IconClipboardList aria-hidden='true' />} />
			) : (
				<div className='flex min-w-0 flex-col gap-4'>
					<div className='flex min-w-0 flex-wrap items-start gap-2'>
						<FilterBar className='min-w-0 flex-1' search={{ value: filters.q, onChange: (q) => update({ q }), placeholder: "Search actions, people or resources" }} active={active} onClearAll={active.length > 1 ? clearFilters : undefined}>
							<FilterSelect label='Actor' value={filters.actor || "all"} onChange={(value) => update({ actor: value === "all" ? "" : value })} options={[{ id: "all", label: "Anyone" }, ...actors.map(([id, name]) => ({ id, label: name }))]} />
							<FilterSelect label='Action' value={filters.operation || "all"} onChange={(value) => update({ operation: value === "all" ? "" : value })} options={[{ id: "all", label: "All actions" }, ...actions.map((operation) => ({ id: operation, label: auditActionLabel(operation) }))]} />
							{scopes.length > 1 && <FilterSelect label='Scope' value={filters.scope || "all"} onChange={(value) => update({ scope: value === "all" ? "" : value })} options={[{ id: "all", label: scope.type === "instance" ? "Everywhere" : `${scopeName} and below` }, ...scopes.map(([id, name]) => ({ id, label: name }))]} />}
							<FilterSelect label='Time range' value={filters.range} onChange={(range) => (setNow(Date.now()), update({ range }))} options={timeRanges.map((range) => ({ id: range.id as string, label: range.label }))} />
						</FilterBar>
						<span className='text-muted hidden h-10 items-center text-sm whitespace-nowrap tabular-nums md:flex'>
							{pluralize(items.length, "entry", "entries")}
							{data.nextCursor ? " loaded" : ""}
						</span>
					</div>
					<ResourceTable
						label='Audit log'
						rows={items}
						getId={(entry) => entry.id}
						columns={columns}
						dense
						onRowAction={setOpen}
						mobile={(entry) => ({
							title: auditActionLabel(entry.operation),
							meta: <RelativeTime value={entry.createdAt} />,
							detail: (
								<>
									<span className='truncate'>{actorLabel(entry)}</span>
									<span>·</span>
									<span className='truncate'>{entry.resourceName ?? entry.scopeName ?? entry.scope.type}</span>
								</>
							),
						})}
						empty={
							<EmptyState
								title='No matching actions'
								description={anyFilter ? "Nothing in the log matches these filters." : "Nothing recorded yet."}
								action={
									<Button variant='secondary' onPress={clearFilters}>
										Clear all filters
									</Button>
								}
							/>
						}
					/>
					{data.nextCursor && (
						<Button className='self-center' variant='secondary' isPending={loadingMore} onPress={() => void loadMore()}>
							Load more
						</Button>
					)}
				</div>
			)}

			<AuditEntryDrawer
				entry={open}
				onClose={() => setOpen(null)}
				onShowActor={(id) => {
					update({ actor: id });
					setOpen(null);
				}}
			/>
		</Page>
	);
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className='flex min-w-0 flex-col gap-0.5'>
			<dt className='text-muted text-xs'>{label}</dt>
			<dd className='flex min-w-0 flex-col gap-0.5 text-sm'>{children}</dd>
		</div>
	);
}

function AuditEntryDrawer({ entry, onClose, onShowActor }: { entry: Entry | null; onClose: () => void; onShowActor: (actor: string) => void }) {
	return (
		<Drawer.Backdrop
			isOpen={entry !== null}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<Drawer.Content placement='right'>
				<Drawer.Dialog className='flex h-full w-full max-w-[min(28rem,100vw)] flex-col'>
					<Drawer.CloseTrigger />
					<Drawer.Header>
						<Drawer.Heading className='truncate pr-8'>{entry ? auditActionLabel(entry.operation) : "Audit entry"}</Drawer.Heading>
					</Drawer.Header>
					<Drawer.Body className='min-h-0 overflow-y-auto'>
						{entry && (
							<dl className='flex min-w-0 flex-col gap-4'>
								<Detail label='Time'>
									<time dateTime={entry.createdAt}>{formatDateTime(entry.createdAt, { seconds: true })}</time>
								</Detail>
								<Detail label='Actor'>
									<Actor entry={entry} />
									{!isSystem(entry.actor) && <CopyableValue value={entry.actor} label='Actor ID' tail={6} />}
								</Detail>
								<Detail label='Scope'>
									<ScopeName type={scopeTypeOf(entry)} name={entry.scopeName ?? entry.scope.type} />
									<CopyableValue value={entry.scope.id} label='Scope ID' tail={6} />
								</Detail>
								<Detail label='Resource'>
									<span className='truncate'>{entry.resourceName ?? "—"}</span>
									{entry.resourceId && <CopyableValue value={entry.resourceId} label='Resource ID' tail={6} />}
								</Detail>
								<Detail label='Action key'>
									<CopyableValue value={entry.operation} label='Action key' copy={false} />
								</Detail>
							</dl>
						)}
					</Drawer.Body>
					<Drawer.Footer>
						{entry && (
							<Button variant='secondary' onPress={() => onShowActor(entry.actor)}>
								Show this actor&apos;s entries
							</Button>
						)}
					</Drawer.Footer>
				</Drawer.Dialog>
			</Drawer.Content>
		</Drawer.Backdrop>
	);
}
