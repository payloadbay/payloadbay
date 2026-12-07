"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Avatar, Button, Drawer } from "@heroui/react";
import { IconClipboardList, IconRefresh, IconRobot } from "@tabler/icons-react";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState, NoAccessState } from "@components/ui/page-state";
import { ResourceTable, type ResourceColumn } from "@components/ui/resource-table";
import { FilterBar, FilterSelect } from "@components/ui/filter-bar";
import { RelativeTime } from "@components/ui/relative-time";
import { CopyableValue } from "@components/ui/copyable-value";
import { ScopeName, useScopeLineage, type SettingsScopeType } from "@components/scoped-settings";
import { api } from "@lib/api-client";
import { notify, useFeedbackToast } from "@lib/feedback";
import { useApiResource } from "@lib/use-api-resource";
import { RefreshHint } from "@components/ui/refresh-hint";
import { formatDateTime, pluralize } from "@lib/format";
import type { AuditPage } from "@contracts/audit";
import type { ScopeRef } from "@domain/authorization";

type Entry = AuditPage["items"][number];

/** "request.protection_changed" → "Request protection changed". The raw key stays in the detail drawer. */
export function auditActionLabel(operation: string) {
	const words = operation.replace(/[._-]+/g, " ").trim();

	return words.charAt(0).toUpperCase() + words.slice(1);
}

function actorLabel(entry: Entry) {
	return entry.actorName ?? (entry.actor === "system" ? "System" : "Unknown user");
}

function initials(name: string) {
	const parts = name.trim().split(/\s+/).filter(Boolean);

	return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

function Actor({ entry }: { entry: Entry }) {
	const name = actorLabel(entry);

	return (
		<span className='flex min-w-0 items-center gap-2'>
			{entry.actor === "system" ? (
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

function scopeKey(entry: Entry) {
	return entry.scope.type + ":" + entry.scope.id;
}

function scopeTypeOf(entry: Entry): SettingsScopeType {
	return entry.scope.type as SettingsScopeType;
}

/** Audit history for a scope: newest first, filterable, with the raw values one click away. */
export function AuditLog({ scope }: { scope: ScopeRef }) {
	const dashboard = useDashboard();

	const held = scope.type === "instance" ? dashboard.me.permissions : ((scope.type === "organization" ? dashboard.organizations : scope.type === "workspace" ? dashboard.workspaces : dashboard.projects).find((resource) => resource.id === scope.id)?.permissions ?? []);
	const authorized = held.includes("audit.read");
	const scopeQuery = "&scopeType=" + scope.type + "&scopeId=" + scope.id;

	const lineage = useScopeLineage(scope.type === "instance" ? "instance" : scope.type, scope.id);

	const scopeName = lineage.at(-1)?.name ?? scope.type;

	const firstPage = useApiResource<AuditPage>(authorized ? "/audit?limit=50" + scopeQuery : null);

	// Older pages ("Load more") belong to the first page they were loaded after; a refresh starts over.
	const [older, setOlder] = useState<{ after: AuditPage; items: Entry[]; nextCursor: AuditPage["nextCursor"] } | null>(null);
	const [loadingMore, setLoadingMore] = useState(false);
	const [search, setSearch] = useState("");
	const [actor, setActor] = useState("all");
	const [action, setAction] = useState("all");
	const [scopeFilter, setScopeFilter] = useState("all");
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
		await firstPage.refresh();
	}

	async function loadMore() {
		if (!first || !data?.nextCursor) return;
		setLoadingMore(true);
		try {
			const page = await api<AuditPage>("/audit?limit=50" + scopeQuery + "&cursor=" + encodeURIComponent(data.nextCursor));
			setOlder({ after: first, items: [...(extra?.items ?? []), ...page.items], nextCursor: page.nextCursor });
		} catch (cause) {
			// A failed first page is explained in place; only a failed "Load more" needs a toast.
			notify.failed("Audit log could not be loaded", { description: cause instanceof Error ? cause.message : "Try again.", retry: () => void loadMore() });
		} finally {
			setLoadingMore(false);
		}
	}

	const items = useMemo(() => data?.items ?? [], [data]);

	const actors = useMemo(() => [...new Map(items.map((item) => [item.actor, actorLabel(item)])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [items]);

	const actions = useMemo(() => [...new Set(items.map((item) => item.operation))].sort(), [items]);

	const scopes = useMemo(() => [...new Map(items.map((item) => [scopeKey(item), item.scopeName ?? item.scope.type])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [items]);

	const needle = search.trim().toLowerCase();
	const filtered = items.filter((item) => (actor === "all" || item.actor === actor) && (action === "all" || item.operation === action) && (scopeFilter === "all" || scopeKey(item) === scopeFilter) && (!needle || [item.operation, auditActionLabel(item.operation), actorLabel(item), item.scopeName ?? "", item.resourceName ?? "", item.resourceId ?? ""].some((value) => value.toLowerCase().includes(needle))));

	const active = [...(actor !== "all" ? [{ id: "actor", label: "Actor: " + (actors.find(([id]) => id === actor)?.[1] ?? actor), onRemove: () => setActor("all") }] : []), ...(action !== "all" ? [{ id: "action", label: "Action: " + auditActionLabel(action), onRemove: () => setAction("all") }] : []), ...(scopeFilter !== "all" ? [{ id: "scope", label: "Scope: " + (scopes.find(([id]) => id === scopeFilter)?.[1] ?? scopeFilter), onRemove: () => setScopeFilter("all") }] : [])];

	function clearFilters() {
		setSearch("");
		setActor("all");
		setAction("all");
		setScopeFilter("all");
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
				<NoAccessState title='Audit access is restricted' description='Ask an owner or admin for permission to read audit history.' />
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
			{!data ? (
				error ? (
					<ErrorState title='Audit history is unavailable.' description={error} onRetry={() => void refresh()} />
				) : (
					<ResourceTable label='Audit log' rows={[]} getId={(entry: Entry) => entry.id} columns={columns} mobile={() => ({ title: "" })} isLoading />
				)
			) : items.length === 0 ? (
				<EmptyState title='No actions yet' description={`Changes in ${scope.type === "instance" ? "Payload Bay" : scopeName} appear here.`} icon={<IconClipboardList aria-hidden='true' />} />
			) : (
				<div className='flex min-w-0 flex-col gap-4'>
					<div className='flex min-w-0 flex-wrap items-start gap-2'>
						<FilterBar className='min-w-0 flex-1' search={{ value: search, onChange: setSearch, placeholder: "Search actions" }} active={active} onClearAll={active.length > 1 ? clearFilters : undefined}>
							<FilterSelect label='Actor' value={actor} onChange={setActor} options={[{ id: "all", label: "Anyone" }, ...actors.map(([id, name]) => ({ id, label: name }))]} />
							<FilterSelect label='Action' value={action} onChange={setAction} options={[{ id: "all", label: "All actions" }, ...actions.map((operation) => ({ id: operation, label: auditActionLabel(operation) }))]} />
							{scopes.length > 1 && <FilterSelect label='Scope' value={scopeFilter} onChange={setScopeFilter} options={[{ id: "all", label: scope.type === "instance" ? "Everywhere" : `${scopeName} and below` }, ...scopes.map(([id, name]) => ({ id, label: name }))]} />}
						</FilterBar>
						<span className='text-muted hidden h-10 items-center text-sm whitespace-nowrap tabular-nums md:flex'>
							{pluralize(filtered.length, "entry", "entries")}
							{data.nextCursor ? " loaded" : ""}
						</span>
					</div>
					<ResourceTable
						label='Audit log'
						rows={filtered}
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
								description={data.nextCursor ? "Load older entries or clear the filters." : "Clear the filters to see every action."}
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
					setActor(id);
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
									{entry.actor !== "system" && <CopyableValue value={entry.actor} label='Actor ID' tail={6} />}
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
