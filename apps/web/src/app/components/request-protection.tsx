"use client";

import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Button, Card, Chip, Drawer, Dropdown, FieldError, Label, ListBox, Modal, Switch, Table, TextField, Tooltip } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { IconChevronRight, IconFilter, IconFlask, IconGauge, IconGripVertical, IconLock, IconPlus, IconSignature, IconTemplate } from "@tabler/icons-react";
import { useRouter } from "next/navigation";
import { Page } from "@components/ui/page-header";
import { PageSection } from "@components/ui/page-section";
import { ErrorState, LoadingState, NoAccessState } from "@components/ui/page-state";
import { ProblemAlert } from "@components/ui/problem-alert";
import { RowMenu } from "@components/ui/row-menu";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { OptionCards } from "@components/ui/option-cards";
import { DialogFooter } from "@components/ui/dialog-form";
import { useTableReorder } from "@components/ui/use-table-reorder";
import { ConditionBuilder, RuleNumber, RuleSelect } from "@components/request-condition-builder";
import { RuleTest, TestRequestFields, TestRequestResult, useProtectionTest } from "@components/protection-test";
import { InheritedHeading, ScopeIcon, ScopeName, scopeNouns, useScopeLineage, type SettingsScopeType } from "@components/scoped-settings";
import { api, ApiFailure } from "@lib/api-client";
import { revertPolicyChange } from "@lib/revert-policy";
import { useApiResource } from "@lib/use-api-resource";
import { RefreshHint } from "@components/ui/refresh-hint";
import { notify } from "@lib/feedback";
import { cn } from "@lib/cn";
import { formatNumber, pluralize } from "@lib/format";
import { ingressRule, ingressRateRule, filterTemplates, formatCondition, newConditionGroup, type IngressPolicy, type IngressRule, type IngressRateRule, type ProtectionScope } from "@contracts/ingress-policy";

type Inherited = {
	scope: ProtectionScope;
	name: string;
	version: number;
	enabled: boolean;
	defaultAction: "allow" | "block";
	rules: Pick<IngressRule, "id" | "name" | "enabled" | "action">[];
	rateLimits: Pick<IngressRateRule, "id" | "name" | "enabled">[];
	editable: boolean;
};

type Snapshot = {
	scope: ProtectionScope;
	name: string;
	version: number;
	policy: IngressPolicy;
	inherited: Inherited[];
};

type Editor = { kind: "filter"; value: IngressRule; isNew: boolean } | { kind: "rate"; value: IngressRateRule; isNew: boolean } | { kind: "templates" };

const plural = {
	organization: "organizations",
	workspace: "workspaces",
	project: "projects",
	endpoint: "endpoints",
};

const algorithms = [
	{ key: "token_bucket", label: "Token bucket" },
	{ key: "rolling", label: "Rolling window" },
	{ key: "fixed", label: "Fixed window" },
];

function protectionHref(scope: ProtectionScope, projectId?: string) {
	if (scope.type === "endpoint") return projectId ? `/projects/${projectId}/routes/${scope.id}/protection` : undefined;

	return "/" + plural[scope.type] + "/" + scope.id + "/protection";
}

function rateSummary(rule: Pick<IngressRateRule, "requests" | "windowSeconds" | "algorithm" | "burst">) {
	return `${formatNumber(rule.requests)} requests / ${formatNumber(rule.windowSeconds)} s${rule.algorithm === "token_bucket" ? ` · burst ${formatNumber(rule.burst)}` : ""}`;
}

function countLabel(filters: number, limits: number) {
	if (!filters && !limits) return "No rules";

	return [filters ? pluralize(filters, "filter") : "", limits ? pluralize(limits, "limit") : ""].filter(Boolean).join(", ");
}

type ActionChipProps = {
	action: "block" | "skip";
	muted?: boolean;
};

function ActionChip({ action, muted = false }: ActionChipProps) {
	return (
		<Chip size='sm' variant='soft' color={muted ? "default" : action === "block" ? "danger" : "success"} className='shrink-0'>
			<Chip.Label>{action === "block" ? "Block" : "Skip the rest"}</Chip.Label>
		</Chip>
	);
}

function message(cause: unknown, fallback: string) {
	return cause instanceof Error ? cause.message : fallback;
}

/**
 * Filters and rate limits for one scope, shown in the order they run: inherited
 * levels first (locked), then this scope. Every change saves at once with Undo.
 */
type RequestProtectionProps = {
	scope: ProtectionScope;
	/** The route's project, so the lineage and links can name it. */ projectId?: string;
};

export function RequestProtection({ scope, projectId }: RequestProtectionProps) {
	const [busy, setBusy] = useState(false);
	const [editor, setEditor] = useState<Editor | null>(null);
	const [deleting, setDeleting] = useState<{ kind: "filter" | "rate"; id: string; name: string } | null>(null);
	const [testing, setTesting] = useState(false);
	const [blockingByDefault, setBlockingByDefault] = useState(false);

	const router = useRouter();

	const address = "/" + plural[scope.type] + "/" + scope.id + "/protection";

	const resource = useApiResource<Snapshot>(address);

	const saved = resource.data ?? null;
	const setSaved = resource.mutate;

	// The latest stored snapshot, so saves and Undo always send the current version.
	const savedRef = useRef<Snapshot | null>(null);

	useEffect(() => {
		// A newer version (first load or a refresh) replaces the reference; optimistic edits keep the version and don't.
		if (saved && saved.version !== savedRef.current?.version) savedRef.current = saved;
	}, [saved]);

	const lineage = useScopeLineage(scope.type as SettingsScopeType, scope.id, { projectId, endpointName: saved?.name });

	/** Saves the whole policy against the latest version. Resolves to whether it was stored. */
	async function store(next: IngressPolicy): Promise<boolean> {
		const current = savedRef.current;
		if (!current) return false;
		setBusy(true);
		setSaved({ ...current, policy: next });
		try {
			const data = await api<Snapshot>(address, { method: "PUT", json: { expectedVersion: current.version, policy: next } });
			savedRef.current = data;
			setSaved(data);

			return true;
		} catch (cause) {
			if (savedRef.current) setSaved(savedRef.current);
			if (cause instanceof ApiFailure && cause.code === "version_conflict") {
				// Someone else saved first: show their version and don't resend this stale one.
				void resource.refresh();
				notify.failed("Couldn't save request protection", { description: message(cause, "Review the latest version and try again.") });
			} else notify.failed("Couldn't save request protection", { description: message(cause, "Try again."), retry: () => void store(next) });

			return false;
		} finally {
			setBusy(false);
		}
	}

	/** A change with a toast; Undo reverts only this change, on top of whatever was saved since. */
	async function commit(next: IngressPolicy, done: string) {
		const previous = savedRef.current?.policy;
		if (!(await store(next)) || !previous) return;
		notify.done(done, {
			undo: () => {
				const latest = savedRef.current?.policy;
				if (!latest) return;
				void store(revertPolicyChange(latest, previous, next)).then((ok) => {
					if (ok) notify.done("Change undone");
				});
			},
		});
	}

	if (!saved && resource.error instanceof ApiFailure && resource.error.status === 403) return <NoAccessState title="You can't change request protection here" description='Ask someone who can configure routes in this scope.' />;
	if (!saved) return resource.error ? <ErrorState title='Request protection is unavailable.' description={resource.error.message} size='page' onRetry={() => void resource.refresh()} /> : <LoadingState label='Loading request protection…' size='page' />;

	const policy = saved.policy;
	const noun = scopeNouns[scope.type as SettingsScopeType];
	const inheritedFilters = saved.inherited.filter((parent) => parent.rules.length > 0);
	const inheritedLimits = saved.inherited.filter((parent) => parent.rateLimits.length > 0);
	const hasFilters = policy.rules.length > 0 || inheritedFilters.length > 0;
	const hasLimits = policy.rateLimits.length > 0 || inheritedLimits.length > 0;

	function openFilter(value?: IngressRule) {
		setEditor({
			kind: "filter",
			isNew: !value,
			value: value ?? {
				id: crypto.randomUUID(),
				name: "",
				enabled: true,
				action: "block",
				condition: newConditionGroup(),
			},
		});
	}

	function openRate(value?: IngressRateRule) {
		setEditor({
			kind: "rate",
			isNew: !value,
			value: value ?? {
				id: crypto.randomUUID(),
				name: "",
				enabled: true,
				condition: null,
				algorithm: "token_bucket",
				requests: 100,
				windowSeconds: 60,
				burst: 20,
				groupBy: "scope",
			},
		});
	}

	async function saveFilter(rule: IngressRule, isNew: boolean) {
		const parsed = ingressRule.parse(rule);
		const rules = policy.rules.some((item) => item.id === parsed.id) ? policy.rules.map((item) => (item.id === parsed.id ? parsed : item)) : [...policy.rules, parsed];
		// The first filter turns filtering on; there is no separate master switch.
		const enabled = policy.rules.length === 0 ? true : policy.enabled;
		if (await store({ ...policy, enabled, rules })) {
			setEditor(null);
			notify.done(isNew ? `Added ${parsed.name}` : `Saved ${parsed.name}`);
		}
	}

	async function saveRate(rule: IngressRateRule, isNew: boolean) {
		const parsed = ingressRateRule.parse(rule);
		const rateLimits = policy.rateLimits.some((item) => item.id === parsed.id) ? policy.rateLimits.map((item) => (item.id === parsed.id ? parsed : item)) : [...policy.rateLimits, parsed];
		if (await store({ ...policy, rateLimits })) {
			setEditor(null);
			notify.done(isNew ? `Added ${parsed.name}` : `Saved ${parsed.name}`);
		}
	}

	// Signatures need the raw body and a secret, so they are checked by a Verify signature step in the route's flow, not here.
	const signatureHref = scope.type === "endpoint" && projectId ? `/projects/${projectId}/routes/${scope.id}?section=flow&add=verify` : null;
	const signatureHint = "Signatures are checked by a Verify signature step in a route's flow. Open a route to add one.";

	function chooseAdd(key: string) {
		if (key === "template") setEditor({ kind: "templates" });
		else if (key === "signature") {
			if (signatureHref) router.push(signatureHref);
		} else openFilter();
	}

	const addFilterMenu = (
		<Dropdown>
			<Button variant='secondary' isDisabled={policy.rules.length >= 100 || busy}>
				<IconPlus size={16} aria-hidden='true' />
				Add filter
			</Button>
			<Dropdown.Popover placement='bottom end'>
				<Dropdown.Menu aria-label='Add filter' disabledKeys={signatureHref ? [] : ["signature"]} onAction={(key) => chooseAdd(String(key))}>
					<Dropdown.Item id='scratch' textValue='Create from scratch'>
						<IconPlus size={16} aria-hidden='true' />
						<Label>Create from scratch</Label>
					</Dropdown.Item>
					<Dropdown.Item id='template' textValue='Start from a template'>
						<IconTemplate size={16} aria-hidden='true' />
						<Label>Start from a template</Label>
					</Dropdown.Item>
					<Dropdown.Item id='signature' textValue='Verify a provider signature'>
						<IconSignature size={16} aria-hidden='true' />
						<span className='flex min-w-0 flex-col'>
							<Label>Verify a provider signature</Label>
							<span className='text-muted text-xs'>{signatureHref ? "Adds a Verify signature step to the flow" : signatureHint}</span>
						</span>
					</Dropdown.Item>
				</Dropdown.Menu>
			</Dropdown.Popover>
		</Dropdown>
	);

	const addRateButton = (
		<Button variant='secondary' isDisabled={policy.rateLimits.length >= 10 || busy} onPress={() => openRate()}>
			<IconPlus size={16} aria-hidden='true' />
			Add rate limit
		</Button>
	);

	return (
		<Page
			title='Request protection'
			description={`Filters and rate limits for requests to ${saved.name}`}
			actions={
				<>
					<RefreshHint isRefreshing={resource.isRefreshing} />
					<Button variant='secondary' onPress={() => setTesting(true)}>
						<IconFlask size={18} aria-hidden='true' />
						Test request
					</Button>
				</>
			}
		>
			<LineageBar scope={scope} projectId={projectId} snapshot={saved} levels={lineage} />

			{!policy.enabled && policy.rules.length > 0 && <ProblemAlert status='warning' title={`Filters in ${saved.name} are off`} cause='Requests skip these filters. Rate limits still apply.' action={{ label: "Turn on filters", onPress: () => void commit({ ...policy, enabled: true }, "Filters turned on") }} />}

			{/* Always one column, so the page keeps its shape when the first rule is added. */}
			<div className='grid min-w-0 gap-4'>
				<PageSection card className='h-full' icon={<IconFilter size={20} />} title='Request filters' description={hasFilters ? undefined : "Block or allow requests by method, path, header, content type or size."} actions={hasFilters ? addFilterMenu : undefined}>
					{!hasFilters ? (
						<div className='flex flex-wrap gap-2'>
							<Button isDisabled={busy} onPress={() => openFilter()}>
								<IconPlus size={16} aria-hidden='true' />
								Add filter
							</Button>
							<Button variant='ghost' isDisabled={busy} onPress={() => setEditor({ kind: "templates" })}>
								<IconTemplate size={16} aria-hidden='true' />
								Start from a template
							</Button>
							{signatureHref ? (
								<Link href={signatureHref} className='button button--ghost'>
									<IconSignature size={16} aria-hidden='true' />
									Verify a provider signature
								</Link>
							) : (
								<p className='text-muted basis-full text-xs'>{signatureHint}</p>
							)}
						</div>
					) : (
						<div className='flex min-w-0 flex-col gap-4'>
							{inheritedFilters.map((parent) => (
								<div key={parent.scope.type + parent.scope.id} className='flex min-w-0 flex-col gap-1'>
									<InheritedHeading type={parent.scope.type as SettingsScopeType} name={parent.name} href={parent.editable ? protectionHref(parent.scope, projectId) : undefined} label={`Open request protection for ${parent.name}`} />
									<ul aria-label={`Filters from ${parent.name}`} className='border-border divide-separator flex min-w-0 flex-col divide-y rounded-xl border'>
										{parent.rules.map((rule) => (
											<li key={rule.id} className='flex min-h-11 min-w-0 items-center gap-3 px-3 py-2'>
												<IconLock size={14} aria-hidden='true' className='text-muted shrink-0' />
												<span className='min-w-0 flex-1 truncate text-sm'>{rule.name}</span>
												<ActionChip action={rule.action} muted={!parent.enabled || !rule.enabled} />
												<span className='text-muted w-8 shrink-0 text-right text-xs'>{parent.enabled && rule.enabled ? "On" : "Off"}</span>
											</li>
										))}
									</ul>
									{parent.enabled && parent.defaultAction === "block" && <p className='text-muted px-1 text-xs'>When no filter matches: Block</p>}
								</div>
							))}

							<div className='flex min-w-0 flex-col gap-1'>
								<p className='flex min-w-0 items-center gap-1.5 px-1 text-sm'>
									<ScopeName type={scope.type as SettingsScopeType} name={saved.name} className='font-medium' />
									<span className='text-muted shrink-0'>· first match wins</span>
								</p>
								{policy.rules.length === 0 ? (
									<p className='border-border text-muted rounded-xl border border-dashed px-3 py-3 text-sm'>No filters in {saved.name} yet.</p>
								) : (
									<RuleList
										kind='filter'
										label='Request filter rules'
										items={policy.rules}
										disabled={busy}
										onReorder={(rules) => void commit({ ...policy, rules }, "Filter order saved")}
										onToggle={(rule, enabled) => void commit({ ...policy, rules: policy.rules.map((item) => (item.id === rule.id ? { ...item, enabled } : item)) }, `${rule.name} turned ${enabled ? "on" : "off"}`)}
										onEdit={(rule) => openFilter(rule)}
										onDuplicate={(rule) => openFilter({ ...rule, id: crypto.randomUUID(), name: `${rule.name} copy`.slice(0, 100) })}
										onDelete={(rule) => setDeleting({ kind: "filter", id: rule.id, name: rule.name })}
									/>
								)}
								{policy.rules.length > 0 && (
									<div className='flex min-w-0 flex-wrap items-center justify-between gap-2 px-1 pt-2'>
										<span className='text-muted text-sm'>When no filter matches</span>
										<div className='w-40'>
											{/* Blocking by default can stop every request, so it asks first; allowing is safe and saves at once. */}
											<RuleSelect
												label='When no filter matches'
												hideLabel
												disabled={busy}
												value={policy.defaultAction}
												items={[
													{ key: "allow", label: "Allow" },
													{ key: "block", label: "Block" },
												]}
												onChange={(value) => (value === "block" ? setBlockingByDefault(true) : void commit({ ...policy, defaultAction: "allow" }, "Unmatched requests are allowed"))}
											/>
										</div>
									</div>
								)}
							</div>
						</div>
					)}
				</PageSection>

				<PageSection card className='h-full' icon={<IconGauge size={20} />} title='Rate limits' description={hasLimits ? undefined : "Cap how many requests are accepted per second, minute or hour."} actions={hasLimits ? addRateButton : undefined}>
					{!hasLimits ? (
						<div className='flex flex-wrap gap-2'>{addRateButton}</div>
					) : (
						<div className='flex min-w-0 flex-col gap-4'>
							{inheritedLimits.map((parent) => (
								<div key={parent.scope.type + parent.scope.id} className='flex min-w-0 flex-col gap-1'>
									<InheritedHeading type={parent.scope.type as SettingsScopeType} name={parent.name} href={parent.editable ? protectionHref(parent.scope, projectId) : undefined} label={`Open request protection for ${parent.name}`} />
									<ul aria-label={`Rate limits from ${parent.name}`} className='border-border divide-separator flex min-w-0 flex-col divide-y rounded-xl border'>
										{parent.rateLimits.map((rule) => (
											<li key={rule.id} className='flex min-h-11 min-w-0 items-center gap-3 px-3 py-2'>
												<IconLock size={14} aria-hidden='true' className='text-muted shrink-0' />
												<span className='min-w-0 flex-1 truncate text-sm'>{rule.name}</span>
												<span className='text-muted w-8 shrink-0 text-right text-xs'>{rule.enabled ? "On" : "Off"}</span>
											</li>
										))}
									</ul>
								</div>
							))}
							<div className='flex min-w-0 flex-col gap-1'>
								{inheritedLimits.length > 0 && (
									<p className='flex min-w-0 items-center gap-1.5 px-1 text-sm'>
										<ScopeName type={scope.type as SettingsScopeType} name={saved.name} className='font-medium' />
										<span className='text-muted shrink-0'>· each limit counts on its own</span>
									</p>
								)}
								{policy.rateLimits.length === 0 ? (
									<p className='border-border text-muted rounded-xl border border-dashed px-3 py-3 text-sm'>No rate limits in {saved.name} yet.</p>
								) : (
									<RuleList
										kind='rate'
										label='Rate limit rules'
										items={policy.rateLimits}
										disabled={busy}
										onReorder={(rateLimits) => void commit({ ...policy, rateLimits }, "Rate limit order saved")}
										onToggle={(rule, enabled) => void commit({ ...policy, rateLimits: policy.rateLimits.map((item) => (item.id === rule.id ? { ...item, enabled } : item)) }, `${rule.name} turned ${enabled ? "on" : "off"}`)}
										onEdit={(rule) => openRate(rule)}
										onDuplicate={(rule) => openRate({ ...rule, id: crypto.randomUUID(), name: `${rule.name} copy`.slice(0, 100) })}
										onDelete={(rule) => setDeleting({ kind: "rate", id: rule.id, name: rule.name })}
									/>
								)}
							</div>
						</div>
					)}
				</PageSection>
			</div>

			<RuleEditor address={address} policy={policy} levels={saved} editor={editor} scopeNoun={noun} scopeName={saved.name} busy={busy} onClose={() => setEditor(null)} onPickTemplate={(rule) => setEditor({ kind: "filter", value: rule, isNew: true })} onSaveFilter={(rule, isNew) => void saveFilter(rule, isNew)} onSaveRate={(rule, isNew) => void saveRate(rule, isNew)} />

			<ConfirmDialog
				isOpen={deleting !== null}
				onClose={() => setDeleting(null)}
				title={`Delete ${deleting?.name ?? ""}?`}
				confirmLabel={deleting?.kind === "rate" ? "Delete rate limit" : "Delete filter"}
				onConfirm={async () => {
					if (!deleting) return;
					const next = deleting.kind === "filter" ? { ...policy, rules: policy.rules.filter((item) => item.id !== deleting.id) } : { ...policy, rateLimits: policy.rateLimits.filter((item) => item.id !== deleting.id) };
					await commit(next, `Deleted ${deleting.name}`);
				}}
			>
				{deleting?.kind === "rate" ? `Requests to ${saved.name} are no longer counted by this limit.` : `Requests to ${saved.name} are no longer checked by this filter.`}
			</ConfirmDialog>

			<ConfirmDialog isOpen={blockingByDefault} onClose={() => setBlockingByDefault(false)} status='danger' title={`Block unmatched requests to ${saved.name}?`} confirmLabel='Block unmatched requests' onConfirm={() => commit({ ...policy, defaultAction: "block" }, "Unmatched requests are blocked")}>
				{scope.type === "endpoint" ? "Requests to this route" : `Requests to every route in this ${noun}`} that no filter here matches get a 403. Add a filter that skips the rest for the requests you expect first. Right now unmatched requests are allowed.
			</ConfirmDialog>

			<TestRequestSheet isOpen={testing} onClose={() => setTesting(false)} address={address} policy={policy} snapshot={saved} />
		</Page>
	);
}

/** The order of checks at a glance: organization → workspace → project → routes, this scope highlighted. */
type LineageBarProps = {
	scope: ProtectionScope;
	projectId?: string;
	snapshot: Snapshot;
	levels: ReturnType<typeof useScopeLineage>;
};

function LineageBar({ scope, projectId, snapshot, levels }: LineageBarProps) {
	const steps: {
		key: string;
		type: SettingsScopeType;
		name: string;
		detail: string;
		href?: string;
		current: boolean;
	}[] = levels.map((level) => {
		const current = level.type === scope.type && level.id === scope.id;
		const parent = snapshot.inherited.find((item) => item.scope.type === level.type && item.scope.id === level.id);
		const counts = current ? countLabel(snapshot.policy.rules.length, snapshot.policy.rateLimits.length) : countLabel(parent?.rules.length ?? 0, parent?.rateLimits.length ?? 0);

		return {
			key: level.type + level.id,
			type: level.type,
			name: current ? snapshot.name : level.name,
			detail: current ? `This ${scopeNouns[level.type]} · ${counts.charAt(0).toLowerCase() + counts.slice(1)}` : counts,
			href: current ? undefined : protectionHref({ type: level.type as ProtectionScope["type"], id: level.id }, projectId),
			current,
		};
	});

	if (scope.type !== "endpoint")
		steps.push({
			key: "routes",
			type: "endpoint",
			name: "Routes",
			detail: "Per route",
			current: false,
		});

	return (
		<Card className='p-2'>
			<ol aria-label='Order of checks' className='grid min-w-0 grid-cols-2 gap-1 md:flex md:items-stretch'>
				{steps.map((step, index) => {
					const body = (
						<>
							<ScopeIcon type={step.type} name={step.name} />
							<span className='flex min-w-0 flex-col gap-0.5'>
								<span className='truncate text-sm font-medium'>{step.name}</span>
								<span className='text-muted truncate text-xs'>{step.detail}</span>
							</span>
						</>
					);

					return (
						<Fragment key={step.key}>
							<li className='flex min-w-0 md:flex-1' aria-current={step.current ? "step" : undefined}>
								{step.href ? (
									<Link href={step.href} className='hover:bg-surface-secondary flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-3 py-2 transition-colors'>
										{body}
									</Link>
								) : (
									<span className={cn("flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-3 py-2", step.current && "bg-default ring-border ring-1 ring-inset")}>{body}</span>
								)}
							</li>
							{index < steps.length - 1 && <IconChevronRight size={16} aria-hidden='true' className='text-muted hidden shrink-0 self-center md:block' />}
						</Fragment>
					);
				})}
			</ol>
		</Card>
	);
}

type RuleListProps<T extends IngressRule | IngressRateRule> = {
	kind: "filter" | "rate";
	label: string;
	items: T[];
	disabled: boolean;
	onReorder: (items: T[]) => void;
	onToggle: (item: T, enabled: boolean) => void;
	onEdit: (item: T) => void;
	onDuplicate: (item: T) => void;
	onDelete: (item: T) => void;
};

/**
 * A local, ordered list: drag handle (or keyboard drag and drop), name, condition,
 * an enabled switch that saves at once, and the ⋯ menu. Fits 390 px without
 * scrolling sideways.
 */
function RuleList<T extends IngressRule | IngressRateRule>({ kind, label, items, disabled, onReorder, onToggle, onEdit, onDuplicate, onDelete }: RuleListProps<T>) {
	const ordering = useTableReorder(items, onReorder, kind, disabled);

	function move(index: number, offset: number) {
		const next = [...items];
		[next[index], next[index + offset]] = [next[index + offset], next[index]];
		onReorder(next);
	}

	return (
		<Table variant='secondary'>
			<Table.ScrollContainer>
				<Table.Content aria-label={label} dragAndDropHooks={ordering.dragAndDropHooks} className='table-fixed'>
					<Table.Header>
						<Table.Column className='w-10'>
							<span className='sr-only'>Order</span>
						</Table.Column>
						<Table.Column isRowHeader>{kind === "filter" ? "Filter" : "Rate limit"}</Table.Column>
						<Table.Column className='hidden w-36 sm:table-cell'>{kind === "filter" ? "Action" : "Counts"}</Table.Column>
						<Table.Column className='w-14'>
							<span className='sr-only'>On</span>
						</Table.Column>
						<Table.Column className='w-12'>
							<span className='sr-only'>Actions</span>
						</Table.Column>
					</Table.Header>
					<Table.Body items={items} dependencies={[disabled, ordering.visual, items]}>
						{(item) => {
							const index = items.indexOf(item);
							const filter = "action" in item ? (item as IngressRule) : null;
							const rate = "algorithm" in item ? (item as IngressRateRule) : null;
							const detail = filter ? formatCondition(filter.condition, { maskHeaderValues: true }) : rate ? rateSummary(rate) : "";

							return (
								<Table.Row id={item.id} textValue={item.name} data-reorder-id={item.id} data-reorder-group={kind} className={ordering.visual?.source === item.id ? "opacity-50" : ordering.visual?.target === item.id ? "outline-accent outline-2" : undefined}>
									<Table.Cell className='p-1'>
										<span {...ordering.handle(item.id)} data-drag-handle className='inline-flex cursor-grab touch-none items-center gap-0.5 active:cursor-grabbing'>
											<Button slot='drag' isIconOnly variant='ghost' size='sm' aria-label={"Drag " + item.name} aria-description='Drag the handle to reorder, or press Enter for keyboard drag and drop' className='cursor-grab touch-none active:cursor-grabbing' isDisabled={disabled}>
												<IconGripVertical size={16} aria-hidden='true' />
											</Button>
										</span>
									</Table.Cell>
									<Table.Cell className='min-w-0 overflow-hidden'>
										<span className='flex min-w-0 flex-col gap-0.5'>
											<span className='flex min-w-0 items-center gap-2'>
												<span className='text-muted w-4 shrink-0 text-xs tabular-nums'>{index + 1}</span>
												<span className={cn("line-clamp-2 min-w-0 text-sm font-medium break-words sm:truncate", !item.enabled && "text-muted")}>{item.name}</span>
												{filter && (
													<span className='sm:hidden'>
														<ActionChip action={filter.action} muted={!item.enabled} />
													</span>
												)}
											</span>
											<Tooltip delay={400}>
												<Tooltip.Trigger className='flex min-w-0 pl-6'>
													<span className='text-muted truncate font-mono text-xs'>{detail}</span>
												</Tooltip.Trigger>
												<Tooltip.Content className='max-w-[min(32rem,90vw)] font-mono text-xs break-all'>{detail}</Tooltip.Content>
											</Tooltip>
										</span>
									</Table.Cell>
									<Table.Cell className='hidden sm:table-cell'>
										{filter ? (
											<ActionChip action={filter.action} muted={!item.enabled} />
										) : rate ? (
											<span className='flex min-w-0 flex-wrap gap-1'>
												<Chip size='sm' variant='soft'>
													<Chip.Label>{algorithms.find((algorithm) => algorithm.key === rate.algorithm)?.label}</Chip.Label>
												</Chip>
												<Chip size='sm' variant='soft'>
													<Chip.Label>{rate.groupBy === "route" ? "Per route" : "Shared"}</Chip.Label>
												</Chip>
											</span>
										) : null}
									</Table.Cell>
									<Table.Cell>
										<Switch aria-label={`${item.name} on`} isSelected={item.enabled} isDisabled={disabled} onChange={(enabled) => onToggle(item, enabled)}>
											{/* Switch.Content renders the input; without it the switch has no role, name or keyboard support. */}
											<Switch.Content>
												<Switch.Control>
													<Switch.Thumb />
												</Switch.Control>
											</Switch.Content>
										</Switch>
									</Table.Cell>
									<Table.Cell className='text-right [&>div]:justify-end'>
										<RowMenu
											label={"Actions for " + item.name}
											items={[
												{ id: "edit", label: "Edit", onAction: () => onEdit(item) },
												{
													id: "duplicate",
													label: "Duplicate",
													isDisabled: disabled,
													onAction: () => onDuplicate(item),
												},
												{
													id: "up",
													label: "Move up",
													isDisabled: disabled || index === 0,
													onAction: () => move(index, -1),
												},
												{
													id: "down",
													label: "Move down",
													isDisabled: disabled || index === items.length - 1,
													onAction: () => move(index, 1),
												},
												{
													id: "delete",
													label: kind === "filter" ? "Delete filter" : "Delete rate limit",
													danger: true,
													isDisabled: disabled,
													onAction: () => onDelete(item),
												},
											]}
										/>
									</Table.Cell>
								</Table.Row>
							);
						}}
					</Table.Body>
				</Table.Content>
			</Table.ScrollContainer>
		</Table>
	);
}

type RuleEditorProps = {
	address: string;
	policy: IngressPolicy;
	levels: Snapshot;
	editor: Editor | null;
	scopeNoun: string;
	scopeName: string;
	busy: boolean;
	onClose: () => void;
	onPickTemplate: (rule: IngressRule) => void;
	onSaveFilter: (rule: IngressRule, isNew: boolean) => void;
	onSaveRate: (rule: IngressRateRule, isNew: boolean) => void;
};

/** One dialog for templates, filters and rate limits. Only dialogs have a submit button on this page. */
function RuleEditor({ address, policy, levels, editor, scopeNoun, scopeName, busy, onClose, onPickTemplate, onSaveFilter, onSaveRate }: RuleEditorProps) {
	const [draft, setDraft] = useState<Editor | null>(editor);
	const [nameError, setNameError] = useState("");
	const [shown, setShown] = useState<Editor | null>(editor);

	if (editor !== shown) {
		setShown(editor);
		setDraft(editor);
		setNameError("");
	}

	const filter = draft?.kind === "filter" ? draft.value : null;
	const rate = draft?.kind === "rate" ? draft.value : null;
	const valid = filter ? ingressRule.safeParse(filter).success : rate ? ingressRateRule.safeParse(rate).success : false;

	// A rule can be tried before it has a name.
	const named = (value: { name: string }) => ({ ...value, name: value.name.trim() || "Test" });

	const testable = filter ? ingressRule.safeParse(named(filter)).success : rate ? ingressRateRule.safeParse(named(rate)).success : false;

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const value = filter ?? rate;
		if (!value || !draft || draft.kind === "templates") return;
		if (!value.name.trim()) {
			setNameError("Enter a name.");

			return;
		}

		if (!valid) return;
		if (filter) onSaveFilter(filter, draft.isNew);
		else if (rate) onSaveRate(rate, draft.isNew);
	}

	const heading = !draft ? "" : draft.kind === "templates" ? "Start from a template" : draft.kind === "filter" ? (draft.isNew ? "New filter" : "Edit filter") : draft.isNew ? "New rate limit" : "Edit rate limit";

	return (
		<Modal
			isOpen={editor !== null}
			onOpenChange={(open) => {
				if (!open && !busy) onClose();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size='lg'>
					<Modal.Dialog className='flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>{heading}</Modal.Heading>
						</Modal.Header>
						<Modal.Body className='min-h-0 overflow-y-auto'>
							{draft?.kind === "templates" && (
								<ListBox
									aria-label='Filter templates'
									onAction={(key) => {
										const template = filterTemplates.find((item) => item.id === key);
										if (template) onPickTemplate(template.create());
									}}
								>
									{filterTemplates.map((template) => (
										<ListBox.Item id={template.id} key={template.id} textValue={template.name}>
											<span className='flex min-w-0 flex-col'>
												<Label>{template.name}</Label>
												<span className='text-muted text-sm'>{template.description}</span>
											</span>
										</ListBox.Item>
									))}
								</ListBox>
							)}
							{(filter || rate) && (
								<form id='protection-rule' className='flex flex-col gap-5' onSubmit={submit}>
									<TextField
										value={(filter ?? rate)!.name}
										maxLength={100}
										isInvalid={Boolean(nameError)}
										onChange={(name) => {
											setNameError("");
											setDraft(filter ? { ...(draft as Extract<Editor, { kind: "filter" }>), value: { ...filter, name } } : { ...(draft as Extract<Editor, { kind: "rate" }>), value: { ...rate!, name } });
										}}
									>
										<Label>Name</Label>
										<PlainInput variant='secondary' placeholder={filter ? "Require header" : "Burst guard"} />
										<FieldError>{nameError}</FieldError>
									</TextField>

									{filter && (
										<>
											<OptionCards
												label='Action'
												value={filter.action}
												onChange={(action) => setDraft({ ...(draft as Extract<Editor, { kind: "filter" }>), value: { ...filter, action: action === "skip" ? "skip" : "block" } })}
												options={[
													{ id: "block", title: "Block", description: "Rejects with 403 and stops checking." },
													{ id: "skip", title: "Skip the rest", description: `Stops checking filters in ${scopeName}; parent filters and rate limits still apply.` },
												]}
											/>
											<ConditionBuilder value={filter.condition} onChange={(condition) => setDraft({ ...(draft as Extract<Editor, { kind: "filter" }>), value: { ...filter, condition } })} />
										</>
									)}

									{rate && <RateFields rate={rate} scopeNoun={scopeNoun} onChange={(value) => setDraft({ ...(draft as Extract<Editor, { kind: "rate" }>), value })} />}
								</form>
							)}
							{draft && draft.kind !== "templates" && <RuleTest key={draft.value.id} rule={draft} isComplete={testable} address={address} policy={policy} levels={levels} />}
						</Modal.Body>
						{draft && draft.kind !== "templates" ? (
							<DialogFooter form='protection-rule' busy={busy} isDisabled={!valid && Boolean((filter ?? rate)?.name.trim())} submitLabel={draft.isNew ? (draft.kind === "filter" ? "Add filter" : "Add rate limit") : "Save changes"} onCancel={onClose} />
						) : (
							<Modal.Footer>
								<Button variant='secondary' slot='close'>
									Cancel
								</Button>
							</Modal.Footer>
						)}
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

type RateFieldsProps = {
	rate: IngressRateRule;
	scopeNoun: string;
	onChange: (value: IngressRateRule) => void;
};

function RateFields({ rate, scopeNoun, onChange }: RateFieldsProps) {
	return (
		<>
			<OptionCards
				label='Algorithm'
				columns={3}
				value={rate.algorithm}
				onChange={(algorithm) => onChange({ ...rate, algorithm: algorithm as IngressRateRule["algorithm"] })}
				options={[
					{ id: "token_bucket", title: "Token bucket", description: "Refills steadily; allows short bursts." },
					{ id: "rolling", title: "Rolling window", description: "Counts the last interval, no reset burst." },
					{ id: "fixed", title: "Fixed window", description: "Counts from the first request in a window." },
				]}
			/>
			<div className='grid gap-4 sm:grid-cols-2'>
				<RuleNumber label={rate.algorithm === "token_bucket" ? "Refill requests" : "Requests per window"} value={rate.requests} min={1} max={rate.algorithm === "rolling" ? 10000 : 1000000} onChange={(requests) => onChange({ ...rate, requests })} />
				<RuleNumber label='Interval (seconds)' value={rate.windowSeconds} min={1} max={86400} onChange={(windowSeconds) => onChange({ ...rate, windowSeconds })} />
			</div>
			{rate.algorithm === "token_bucket" && <RuleNumber label='Burst size' value={rate.burst} min={1} max={1000000} onChange={(burst) => onChange({ ...rate, burst })} />}
			<OptionCards
				label='Count requests'
				value={rate.groupBy}
				onChange={(groupBy) => onChange({ ...rate, groupBy: groupBy === "route" ? "route" : "scope" })}
				options={[
					{ id: "scope", title: "Shared", description: `One counter for the whole ${scopeNoun}.` },
					{ id: "route", title: "Per route", description: "A separate counter for each route." },
				]}
			/>
			<RuleSelect
				label='Requests to count'
				value={rate.condition ? "matching" : "all"}
				items={[
					{ key: "all", label: "All requests" },
					{ key: "matching", label: "Only matching requests" },
				]}
				onChange={(match) => onChange({ ...rate, condition: match === "matching" ? newConditionGroup() : null })}
			/>
			{rate.condition && <ConditionBuilder value={rate.condition} onChange={(condition) => onChange({ ...rate, condition })} />}
		</>
	);
}

/**
 * Walks the same chain as a real request, level by level, and names the filter
 * that decided. Runs as the request changes; nothing is sent and no quota is used.
 */
type TestRequestSheetProps = {
	isOpen: boolean;
	onClose: () => void;
	address: string;
	policy: IngressPolicy;
	snapshot: Snapshot;
};

function TestRequestSheet({ isOpen, onClose, address, policy, snapshot }: TestRequestSheetProps) {
	const test = useProtectionTest(address, policy, isOpen);

	return (
		<Drawer.Backdrop
			isOpen={isOpen}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<Drawer.Content placement='right'>
				<Drawer.Dialog className='flex h-full w-full max-w-[min(30rem,100vw)] flex-col'>
					<Drawer.CloseTrigger />
					<Drawer.Header>
						<Drawer.Heading>Test request</Drawer.Heading>
					</Drawer.Header>
					<Drawer.Body className='flex min-h-0 flex-col gap-5 overflow-y-auto'>
						<TestRequestFields request={test.request} />
						<TestRequestResult test={test} policy={policy} levels={snapshot} />
					</Drawer.Body>
				</Drawer.Dialog>
			</Drawer.Content>
		</Drawer.Backdrop>
	);
}
