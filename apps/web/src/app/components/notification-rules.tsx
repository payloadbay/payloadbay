"use client";

import { useCallback, useState, type FormEvent, type ReactNode } from "react";
import { Button, Card, Checkbox, Chip, Label, ListBox, Modal, NumberField, Select, Switch } from "@heroui/react";
import Link from "next/link";
import { Segment } from "@components/ui/segment";
import { plainFieldProps } from "@components/ui/plain-input";
import { IconBellBolt, IconPlus } from "@tabler/icons-react";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState, ListSkeleton, NoAccessState } from "@components/ui/page-state";
import { DialogFooter } from "@components/ui/dialog-form";
import { ResourceTable, type ResourceColumn } from "@components/ui/resource-table";
import { RowMenu } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { AlertChannelDialog, AlertChannels, PresetIcon, RuleTestDialog, TestOutcome, useRuleTest, type RuleTest } from "@components/alert-channels";
import { InheritedHeading, ScopeName } from "@components/scoped-settings";
import { alertPresetLabels, type AlertChannel } from "@contracts/alert-channels";
import { api } from "@lib/api-client";
import { useApiResource } from "@lib/use-api-resource";
import { RefreshHint } from "@components/ui/refresh-hint";
import { notify } from "@lib/feedback";
import { formatSpan, ruleSentence } from "@lib/format";
import { resolveStatus } from "@lib/status";

type Rule = {
	id: string;
	enabled: boolean;
	count: number;
	windowSeconds: number;
	endpointId: string | null;
	severity: "info" | "warning" | "critical";
	recoveryPolicy: "manual" | "window";
	cooldownSeconds: number;
	/** Shared channels the rule posts to, whoever follows it. */
	alertChannelIds: string[];
	version: number;
};

type Preference = Rule & { smtpEnabled: boolean; channels: string[] };

type Target = { id: string; name: string };

type Channel = {
	id: string;
	name: string;
	enabled: boolean;
	kind: string;
	activeRevisionId: string | null;
};

type RuleScope = { projectId?: string; workspaceId?: string };

type Draft = {
	enabled: boolean;
	count: number;
	windowSeconds: number;
	endpointId: string;
	severity: Rule["severity"];
	recoveryPolicy: Rule["recoveryPolicy"];
	cooldownSeconds: number;
	channels: string[];
	alertChannelIds: string[];
};

/** "Alert when any operation fails, at most once every 30 minutes", plus email to the person who adds it. */
export const recommendedRule = {
	enabled: true,
	count: 1,
	windowSeconds: 300,
	severity: "warning",
	recoveryPolicy: "window",
	cooldownSeconds: 1800,
} as const;

const windowChoices = [60, 300, 600, 900, 1800, 3600];

const cooldownChoices = [0, 300, 900, 1800, 3600, 21600, 86400];

const severities: Rule["severity"][] = ["info", "warning", "critical"];

/** What each level changes, shown under the choice. */
const severityHints: Record<Rule["severity"], string> = {
	info: "Shows in the inbox without a color.",
	warning: "Shows in amber and turns the bell badge amber.",
	critical: "Shows in red and turns the bell badge red.",
};

function base(scope: RuleScope) {
	return scope.projectId ? "/projects/" + scope.projectId : "/workspaces/" + scope.workspaceId;
}

function message(cause: unknown, fallback: string) {
	return cause instanceof Error ? cause.message : fallback;
}

/**
 * Creates the recommended rule for a project or workspace and subscribes the
 * signed-in user by email. Used by the empty state here and by "Set up failure
 * alerts" elsewhere. Resolves to the new rule.
 */
export async function addRecommendedRule(scope: RuleScope) {
	const rule = await api<Rule>(base(scope) + "/notification-rules", { method: "POST", json: recommendedRule });
	await api("/notification-rules/" + rule.id + "/subscription", { method: "PUT", json: { enabled: true, channel: "smtp" } });

	return rule;
}

/** Turns a rule off and stops the user's email again; the Undo for `addRecommendedRule`. */
export async function removeRecommendedRule(rule: Rule) {
	await api("/notification-rules/" + rule.id, { method: "PATCH", version: rule.version, json: { ...pick(rule), enabled: false } });
	await api("/notification-rules/" + rule.id + "/subscription", { method: "PUT", json: { enabled: false, channel: "smtp" } });
}

function pick(rule: Rule) {
	return {
		enabled: rule.enabled,
		count: rule.count,
		windowSeconds: rule.windowSeconds,
		endpointId: rule.endpointId,
		severity: rule.severity,
		recoveryPolicy: rule.recoveryPolicy,
		cooldownSeconds: rule.cooldownSeconds,
	};
}

type SeverityChipProps = {
	severity: Rule["severity"];
};

function SeverityChip({ severity }: SeverityChipProps) {
	return <StatusChip domain='severity' status={severity} className='shrink-0' />;
}

/** "Active" or "Paused", from the shared status vocabulary. */
function ruleState(enabled: boolean) {
	return resolveStatus("toggle", enabled ? "active" : "paused").label;
}

/** Workspace or project notification rules: what triggers an alert, and how it reaches you. */
type NotificationRulesProps = {
	projectId?: string;
	workspaceId?: string;
};

export function NotificationRules({ projectId, workspaceId }: NotificationRulesProps) {
	const { me, projects, workspaces, reload: reloadDashboard } = useDashboard();

	const project = projectId ? projects.find((item) => item.id === projectId) : undefined;
	const workspace = workspaces.find((item) => item.id === (projectId ? project?.workspace_id : workspaceId));
	const resource = projectId ? project : workspace;
	const scope: RuleScope = projectId ? { projectId } : { workspaceId };
	const address = base(scope);
	const scopeName = resource?.name ?? (projectId ? "this project" : "this workspace");

	const [editing, setEditing] = useState<{ rule: Rule | null; draft: Draft } | null>(null);
	const [busy, setBusy] = useState(false);
	const [addingChannel, setAddingChannel] = useState(false);
	const [testing, setTesting] = useState<Rule | null>(null);
	const [removing, setRemoving] = useState<Rule | null>(null);

	const canInheritFromWorkspace = Boolean(projectId && workspace?.permissions.includes("notifications.read"));

	// Without notifications.rules.manage the rules still show, read only, from the subscription list everyone who can read alerts may see.
	const canManage = Boolean(resource?.permissions.includes("notifications.rules.manage"));
	const canRead = Boolean(resource?.permissions.includes("notifications.read"));

	const ruleList = useApiResource<Rule[]>(canManage ? address + "/notification-rules" : null);
	const preferenceList = useApiResource<Preference[]>(canRead || canManage ? address + "/notification-subscriptions" : null);
	const parentList = useApiResource<Preference[]>(canInheritFromWorkspace && workspace ? "/workspaces/" + workspace.id + "/notification-subscriptions" : null);
	const routeList = useApiResource<Target[]>(projectId ? address + "/endpoints" : null);
	const channelList = useApiResource<Channel[]>("/notification-channels");
	const sharedList = useApiResource<AlertChannel[]>(canRead || canManage ? address + "/alert-channels" : null);

	// Rules (or, read only, the subscription list) and routes are required; the rest are optional extras.
	const primary = canManage ? ruleList : preferenceList;
	const required = projectId ? [primary, routeList] : [primary];
	const optional = [...(canManage ? [preferenceList] : []), ...(canInheritFromWorkspace ? [parentList] : []), channelList, sharedList];
	const loading = [...required, ...optional].some((item) => item.isLoading);
	const failure = required.find((item) => item.data === undefined && item.error)?.error;
	const loadError = failure ? message(failure, "") || "Notification rules are unavailable." : "";
	const isRefreshing = [...required, ...optional].some((item) => item.isRefreshing);

	const rules: Rule[] = (canManage ? ruleList.data : preferenceList.data) ?? [];
	const setRules = ruleList.mutate;
	const mine: Record<string, Preference> = Object.fromEntries((preferenceList.data ?? []).map((item) => [item.id, item]));
	const inherited = (canInheritFromWorkspace && parentList.data) || [];
	const routes = routeList.data ?? [];
	const channels = (channelList.data ?? []).filter((channel) => channel.enabled && channel.id !== "smtp" && channel.activeRevisionId);

	const sharedChannels = sharedList.data ?? [];

	const refreshRules = ruleList.refresh;
	const refreshPreferences = preferenceList.refresh;
	const refreshParent = parentList.refresh;
	const refreshRoutes = routeList.refresh;
	const refreshChannels = channelList.refresh;
	const refreshShared = sharedList.refresh;

	const reload = useCallback(async () => {
		await Promise.all([refreshRules(), refreshPreferences(), refreshParent(), refreshRoutes(), refreshChannels(), refreshShared()]);
	}, [refreshRules, refreshPreferences, refreshParent, refreshRoutes, refreshChannels, refreshShared]);

	function delivery(ruleId: string) {
		const preference = mine[ruleId];
		if (!preference) return [];

		return [...(preference.smtpEnabled ? ["smtp"] : []), ...preference.channels.filter((channel) => channel !== "smtp")];
	}

	function channelName(id: string) {
		return id === "smtp" ? "Email" : (sharedChannels.find((channel) => channel.id === id)?.name ?? channels.find((channel) => channel.id === id)?.name ?? "Webhook");
	}

	/** Everything a rule reaches: the user's own channels, then the shared ones. */
	function reaches(rule: Rule) {
		return [...delivery(rule.id), ...rule.alertChannelIds];
	}

	function target(rule: Pick<Rule, "endpointId">) {
		if (!projectId) return `Any route in ${scopeName}`;

		return rule.endpointId ? (routes.find((item) => item.id === rule.endpointId)?.name ?? "Selected route") : "Any route";
	}

	function open(rule: Rule | null, preset?: Partial<Draft>) {
		setEditing({
			rule,
			draft: {
				enabled: rule?.enabled ?? true,
				count: rule?.count ?? 1,
				windowSeconds: rule?.windowSeconds ?? 300,
				endpointId: rule?.endpointId ?? "",
				severity: rule?.severity ?? "warning",
				recoveryPolicy: rule?.recoveryPolicy ?? "window",
				cooldownSeconds: rule?.cooldownSeconds ?? 1800,
				channels: rule ? delivery(rule.id) : ["smtp"],
				alertChannelIds: rule?.alertChannelIds ?? [],
				...preset,
			},
		});
	}

	/** Brings the user's own delivery for a rule in line with `wanted`. */
	async function subscribe(ruleId: string, wanted: string[], current: string[]) {
		for (const channel of new Set([...wanted, ...current])) {
			const enabled = wanted.includes(channel);
			if (enabled === current.includes(channel)) continue;
			await api("/notification-rules/" + ruleId + "/subscription", { method: "PUT", json: { enabled, channel, ...(enabled && channel !== "smtp" ? { revisionId: channels.find((item) => item.id === channel)?.activeRevisionId } : {}) } });
		}
	}

	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!editing) return;
		const { rule, draft } = editing;
		const json = {
			enabled: draft.enabled,
			count: draft.count,
			windowSeconds: draft.windowSeconds,
			endpointId: draft.endpointId || null,
			severity: draft.severity,
			recoveryPolicy: draft.recoveryPolicy,
			cooldownSeconds: draft.cooldownSeconds,
			alertChannelIds: draft.alertChannelIds,
		};
		setBusy(true);
		try {
			const saved = await api<Rule>(rule ? "/notification-rules/" + rule.id : address + "/notification-rules", { method: rule ? "PATCH" : "POST", ...(rule ? { version: rule.version } : {}), json });
			await subscribe(saved?.id ?? rule!.id, draft.channels, rule ? delivery(rule.id) : []);
			setEditing(null);
			await reload();
		} catch (cause) {
			notify.failed("Couldn't save the rule", { description: message(cause, "Try again.") });
		} finally {
			setBusy(false);
		}
	}

	async function removeRule(rule: Rule) {
		try {
			await api("/notification-rules/" + rule.id, { method: "DELETE" });
			await Promise.all([reload(), reloadDashboard()]);
		} catch (cause) {
			notify.failed("Couldn't remove the rule", { description: message(cause, "Try again.") });
			throw cause;
		}
	}

	async function setEnabled(rule: Rule, enabled: boolean) {
		setRules((items = []) => items.map((item) => (item.id === rule.id ? { ...item, enabled } : item)));
		try {
			const updated = await api<Rule>("/notification-rules/" + rule.id, { method: "PATCH", version: rule.version, json: { ...pick(rule), enabled } });
			await reload();
			notify.done(enabled ? "Rule is active" : "Rule paused", {
				undo: () =>
					void api("/notification-rules/" + rule.id, { method: "PATCH", version: updated?.version ?? rule.version + 1, json: { ...pick(rule), enabled: !enabled } })
						.then(reload)
						.catch((cause) => notify.failed("Couldn't undo", { description: message(cause, "Try again.") })),
			});
		} catch (cause) {
			setRules((items = []) => items.map((item) => (item.id === rule.id ? rule : item)));
			notify.failed("Couldn't change the rule", { description: message(cause, "Try again."), retry: () => void setEnabled(rule, enabled) });
		}
	}

	async function toggleEmail(rule: Pick<Rule, "id">, enabled: boolean) {
		try {
			await api("/notification-rules/" + rule.id + "/subscription", { method: "PUT", json: { enabled, channel: "smtp" } });
			await reload();
			notify.done(enabled ? "You'll get these alerts by email" : "You won't get these alerts by email", {
				undo: () => void api("/notification-rules/" + rule.id + "/subscription", { method: "PUT", json: { enabled: !enabled, channel: "smtp" } }).then(reload),
			});
		} catch (cause) {
			notify.failed("Couldn't change your email alerts", { description: message(cause, "Try again.") });
		}
	}

	async function addRecommended() {
		setBusy(true);
		try {
			const rule = await addRecommendedRule(scope);
			await reload();
			notify.done(`Failure alerts on for ${scopeName}`, {
				undo: () =>
					void removeRecommendedRule(rule)
						.then(reload)
						.catch((cause) => notify.failed("Couldn't undo", { description: message(cause, "Try again.") })),
			});
		} catch (cause) {
			notify.failed("Couldn't add the recommended rule", { description: message(cause, "Try again."), retry: () => void addRecommended() });
		} finally {
			setBusy(false);
		}
	}

	if (!resource || (!canManage && !canRead))
		return (
			<Page title='Notification rules'>
				<NoAccessState
					title={`You can't view notification rules in ${scopeName}`}
					description={`Ask an owner or admin of ${scopeName} for access.`}
					action={
						<Link href='/account/notifications' className='button button--secondary'>
							Open notification settings
						</Link>
					}
				/>
			</Page>
		);

	const deliveryChips = (ids: string[]) =>
		ids.length ? (
			<span className='flex min-w-0 flex-wrap gap-1'>
				{ids.map((id) => (
					<Chip key={id} size='sm' variant='soft' className='max-w-full'>
						<Chip.Label className='truncate'>{channelName(id)}</Chip.Label>
					</Chip>
				))}
			</span>
		) : (
			<span className='text-muted text-sm'>Inbox only</span>
		);

	const ruleCell = (rule: Rule) => (
		<span className='flex min-w-0 flex-col'>
			<span className='truncate font-medium'>{ruleSentence(rule)}</span>
			<span className='text-muted truncate text-xs'>{target(rule)}</span>
		</span>
	);

	const localColumns: ResourceColumn<Rule>[] = [
		{ id: "rule", label: "Rule", render: ruleCell },
		{
			id: "severity",
			label: "Severity",
			width: 110,
			render: (rule) => <SeverityChip severity={rule.severity} />,
		},
		{
			id: "delivery",
			label: "Sends to",
			width: 200,
			optional: true,
			render: (rule) => deliveryChips(reaches(rule)),
		},
		{
			id: "status",
			label: "Status",
			width: 140,
			render: (rule) =>
				!canManage ? (
					<StatusChip domain='toggle' status={rule.enabled ? "active" : "paused"} />
				) : (
					<Switch aria-label={`Rule ${ruleSentence(rule)} on`} isSelected={rule.enabled} onChange={(enabled) => void setEnabled(rule, enabled)}>
						<Switch.Content>
							<Switch.Control>
								<Switch.Thumb />
							</Switch.Control>
							<span className='text-sm'>{ruleState(rule.enabled)}</span>
						</Switch.Content>
					</Switch>
				),
		},
	];

	const inheritedColumns: ResourceColumn<Preference>[] = [
		{ id: "rule", label: "Rule", render: (rule) => ruleCell(rule) },
		{
			id: "severity",
			label: "Severity",
			width: 110,
			render: (rule) => <SeverityChip severity={rule.severity} />,
		},
		{
			id: "delivery",
			label: "Sends to",
			width: 200,
			optional: true,
			render: (rule) => deliveryChips([...(rule.smtpEnabled ? ["smtp"] : []), ...rule.channels.filter((channel) => channel !== "smtp"), ...rule.alertChannelIds]),
		},
		{
			id: "status",
			label: "Status",
			width: 140,
			render: (rule) => <StatusChip domain='toggle' status={rule.enabled ? "active" : "paused"} />,
		},
	];

	// Projects start with a rule of their own, so a workspace whose projects all have one needs no nudge.
	const covered = !projectId && projects.some((item) => item.workspace_id === workspaceId) && projects.every((item) => item.workspace_id !== workspaceId || item.has_alert_rule);

	const newRule = (
		<Button onPress={() => open(null)}>
			<IconPlus size={18} aria-hidden='true' />
			New rule
		</Button>
	);

	return (
		<Page
			title='Notification rules'
			description={canManage ? `Alerts when operations in ${scopeName} keep failing` : `Only owners and admins of ${scopeName} change these rules; you choose how they reach you.`}
			actions={
				!loading && !loadError && canManage ? (
					<>
						<RefreshHint isRefreshing={isRefreshing} />
						{newRule}
					</>
				) : undefined
			}
		>
			{loading ? (
				<ListSkeleton label='Loading notification rules…' />
			) : loadError ? (
				<ErrorState title='Notification rules are unavailable.' description={loadError || undefined} retryLabel='Retry loading notification rules' onRetry={() => void reload()} />
			) : (
				<div className='flex min-w-0 flex-col gap-6'>
					{rules.length === 0 && !canManage && inherited.length === 0 && <EmptyState title='No notification rules yet' description={`Owners and admins of ${scopeName} can add one.`} />}
					{rules.length === 0 && canManage && covered && <EmptyState title='No workspace rules yet' description='Each project here has a rule of its own. Add one here to count failures across all of them.' />}
					{rules.length === 0 && canManage && !covered && (
						<Card className='gap-4 p-5'>
							<div className='flex min-w-0 items-start gap-3'>
								<span className='bg-accent-soft text-accent flex size-9 shrink-0 items-center justify-center rounded-xl'>
									<IconBellBolt size={20} aria-hidden='true' />
								</span>
								<div className='flex min-w-0 flex-col gap-1'>
									<h2 className='font-semibold'>Recommended rule</h2>
									<p className='text-sm'>Alert when any operation fails, at most once every 30 minutes.</p>
								</div>
							</div>
							<div className='flex min-w-0 flex-wrap gap-1.5'>
								<SeverityChip severity='warning' />
								{["Any route", "Resolves when failures stop", "Email to you"].map((label) => (
									<Chip key={label} size='sm' variant='soft'>
										<Chip.Label>{label}</Chip.Label>
									</Chip>
								))}
							</div>
							<div className='flex flex-wrap gap-2'>
								<Button isPending={busy} onPress={() => void addRecommended()}>
									Add recommended rule
								</Button>
								<Button variant='secondary' isDisabled={busy} onPress={() => open(null, { ...recommendedRule, channels: ["smtp"] })}>
									Customize
								</Button>
							</div>
						</Card>
					)}

					{inherited.length > 0 && workspace && (
						<div className='flex min-w-0 flex-col gap-2'>
							<InheritedHeading type='workspace' name={workspace.name} href={workspace.permissions.includes("notifications.rules.manage") ? `/workspaces/${workspace.id}/notifications` : undefined} label={`Open notification rules for ${workspace.name}`} />
							<ResourceTable
								label={`Notification rules from ${workspace.name}`}
								rows={inherited}
								getId={(rule) => rule.id}
								columns={inheritedColumns}
								renderMenu={(rule) => <RowMenu label={`Actions for ${ruleSentence(rule)}`} items={[{ id: "email", label: rule.smtpEnabled ? "Stop emailing me" : "Email me these alerts", onAction: () => void toggleEmail(rule, !rule.smtpEnabled) }, ...(workspace.permissions.includes("notifications.rules.manage") ? [{ id: "open", label: `Open in ${workspace.name}`, href: `/workspaces/${workspace.id}/notifications` }] : [])]} />}
								mobile={(rule) => ({ title: ruleSentence(rule), meta: <SeverityChip severity={rule.severity} />, detail: `${ruleState(rule.enabled)} · Any route in ${workspace.name}` })}
							/>
						</div>
					)}

					{rules.length > 0 && (
						<div className='flex min-w-0 flex-col gap-2'>
							{inherited.length > 0 && <ScopeName type={projectId ? "project" : "workspace"} name={scopeName} className='px-1 text-sm font-medium' />}
							<ResourceTable
								label='Notification rules'
								rows={rules}
								getId={(rule) => rule.id}
								columns={localColumns}
								onRowAction={canManage ? (rule) => open(rule) : undefined}
								renderMenu={(rule) => (
									<RowMenu
										label={`Actions for ${ruleSentence(rule)}`}
										items={[
											...(canManage
												? [
														{ id: "edit", label: "Edit rule", onAction: () => open(rule) },
														{ id: "toggle", label: rule.enabled ? "Pause rule" : "Resume rule", onAction: () => void setEnabled(rule, !rule.enabled) },
														{
															id: "test",
															label: "Send test alert",
															isDisabled: reaches(rule).length === 0,
															description: reaches(rule).length === 0 ? "Only alerts the inbox" : undefined,
															onAction: () => setTesting(rule),
														},
														{
															id: "remove",
															label: "Remove rule",
															danger: true,
															onAction: () => setRemoving(rule),
														},
													]
												: []),
											{ id: "email", label: delivery(rule.id).includes("smtp") ? "Stop emailing me" : "Email me these alerts", onAction: () => void toggleEmail(rule, !delivery(rule.id).includes("smtp")) },
										]}
									/>
								)}
								mobile={(rule) => ({
									title: ruleSentence(rule),
									meta: <SeverityChip severity={rule.severity} />,
									detail: (
										<>
											<span className='shrink-0'>{ruleState(rule.enabled)}</span>
											<span>·</span>
											<span className='truncate'>{target(rule)}</span>
										</>
									),
								})}
							/>
						</div>
					)}

					<AlertChannels address={address} scopeType={projectId ? "project" : "workspace"} scopeName={scopeName} workspace={workspace} canManage={canManage} list={sharedList} onChanged={() => void reload()} />
				</div>
			)}

			{testing && (
				<RuleTestDialog
					address={address}
					test={{
						ruleId: testing.id,
						endpointId: testing.endpointId,
						count: testing.count,
						windowSeconds: testing.windowSeconds,
						severity: testing.severity,
						channels: delivery(testing.id),
						alertChannelIds: testing.alertChannelIds,
					}}
					names={reaches(testing).map(channelName)}
					onClose={() => setTesting(null)}
				/>
			)}

			{removing && (
				<ConfirmDialog isOpen onClose={() => setRemoving(null)} title='Remove this rule?' confirmLabel='Remove rule' onConfirm={() => removeRule(removing)}>
					<p>
						Nobody is alerted any more when {ruleSentence(removing)} ({target(removing).replace(/^Any/, "any")}). Its open alert is resolved. Pause the rule instead to keep its settings.
					</p>
				</ConfirmDialog>
			)}

			{editing && (
				<RuleDialog isNew={!editing.rule} draft={editing.draft} onChange={(draft) => setEditing({ ...editing, draft })} onSubmit={(event) => void save(event)} onClose={() => !busy && setEditing(null)} busy={busy} projectScoped={Boolean(projectId)} routes={routes} channels={channels} email={me.user.email} sharedChannels={sharedChannels} address={address} ruleId={editing.rule?.id} onAddChannel={() => setAddingChannel(true)}>
					{addingChannel && (
						<AlertChannelDialog
							address={address}
							onClose={() => setAddingChannel(false)}
							onSaved={(channel) => {
								setAddingChannel(false);
								sharedList.mutate((current = []) => [...current, channel]);
								setEditing((current) => current && { ...current, draft: { ...current.draft, alertChannelIds: [...current.draft.alertChannelIds, channel.id] } });
							}}
						/>
					)}
				</RuleDialog>
			)}
		</Page>
	);
}

type RuleDialogProps = {
	isNew: boolean;
	draft: Draft;
	onChange: (draft: Draft) => void;
	onSubmit: (event: FormEvent<HTMLFormElement>) => void;
	onClose: () => void;
	busy: boolean;
	projectScoped: boolean;
	routes: Target[];
	channels: Channel[];
	email: string;
	sharedChannels: AlertChannel[];
	address: string;
	ruleId: string | undefined;
	onAddChannel: () => void;
	/** The "Add channel" dialog, inside this one so closing it returns here. */
	children: ReactNode;
};

type DurationSelectProps = {
	label: string;
	value: number;
	choices: number[];
	onChange: (value: number) => void;
	zero?: string;
};

function DurationSelect({ label, value, choices, onChange, zero }: DurationSelectProps) {
	const options = choices.includes(value) ? choices : [...choices, value].sort((a, b) => a - b);

	return (
		<Select aria-label={label} variant='secondary' className='w-40' value={String(value)} onChange={(key) => onChange(Number(key))}>
			<Select.Trigger>
				<Select.Value className='truncate' />
				<Select.Indicator />
			</Select.Trigger>
			<Select.Popover>
				<ListBox>
					{options.map((seconds) => {
						const text = seconds === 0 && zero ? zero : formatSpan(seconds);

						return (
							<ListBox.Item key={seconds} id={String(seconds)} textValue={text}>
								{text}
								<ListBox.ItemIndicator />
							</ListBox.Item>
						);
					})}
				</ListBox>
			</Select.Popover>
		</Select>
	);
}

type TargetSelectProps = {
	label: string;
	value: string;
	items: Target[];
	any: string;
	onChange: (value: string) => void;
};

function TargetSelect({ label, value, items, any, onChange }: TargetSelectProps) {
	return (
		<Select aria-label={label} variant='secondary' className='w-48 max-w-full' value={value} onChange={(key) => onChange(String(key ?? ""))}>
			<Select.Trigger>
				<Select.Value className='truncate' />
				<Select.Indicator />
			</Select.Trigger>
			<Select.Popover>
				<ListBox>
					<ListBox.Item id='' textValue={any}>
						{any}
						<ListBox.ItemIndicator />
					</ListBox.Item>
					{items.map((item) => (
						<ListBox.Item key={item.id} id={item.id} textValue={item.name}>
							<span className='truncate'>{item.name}</span>
							<ListBox.ItemIndicator />
						</ListBox.Item>
					))}
				</ListBox>
			</Select.Popover>
		</Select>
	);
}

/** The rule as a sentence with inline fields, then how it alerts and how it reaches you. */
function RuleDialog({ isNew, draft, onChange, onSubmit, onClose, busy, projectScoped, routes, channels, email, sharedChannels, address, ruleId, onAddChannel, children }: RuleDialogProps) {
	const { testing, results, error, send, clear } = useRuleTest(address);

	const set = (patch: Partial<Draft>) => {
		clear();
		onChange({ ...draft, ...patch });
	};

	const test: RuleTest = {
		ruleId,
		endpointId: draft.endpointId || null,
		count: draft.count,
		windowSeconds: draft.windowSeconds,
		severity: draft.severity,
		channels: draft.channels,
		alertChannelIds: draft.alertChannelIds,
	};
	const canTest = draft.channels.length + draft.alertChannelIds.length > 0;

	return (
		<Modal
			isOpen
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size='lg'>
					<Modal.Dialog className='flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>{isNew ? "New notification rule" : "Edit notification rule"}</Modal.Heading>
						</Modal.Header>
						<Modal.Body className='min-h-0 overflow-y-auto'>
							<form id='notification-rule' className='flex flex-col gap-5' onSubmit={onSubmit}>
								<div className='bg-surface-secondary flex min-w-0 flex-col gap-3 rounded-2xl p-4'>
									<div className='flex min-w-0 flex-wrap items-center gap-2 text-sm'>
										<span>Alert when</span>
										<NumberField aria-label='Failed operations' variant='secondary' className='w-24' minValue={1} maxValue={1000000} value={draft.count} onChange={(count) => set({ count: Number.isFinite(count) ? count : 1 })}>
											<NumberField.Group>
												<NumberField.Input {...plainFieldProps} className='w-full min-w-0' />
											</NumberField.Group>
										</NumberField>
										<span>{draft.count === 1 ? "operation fails within" : "operations fail within"}</span>
										<DurationSelect label='Time window' value={draft.windowSeconds} choices={windowChoices} onChange={(windowSeconds) => set({ windowSeconds })} />
									</div>
									{projectScoped && (
										<div className='flex min-w-0 flex-wrap items-center gap-2 text-sm'>
											<span>on</span>
											<TargetSelect label='Route' value={draft.endpointId} items={routes} any='Any route' onChange={(endpointId) => set({ endpointId })} />
										</div>
									)}
									<p className='text-muted text-xs'>Counts failed operations, not retries.</p>
								</div>

								<div className='flex min-w-0 flex-col gap-2'>
									<span className='text-sm font-medium'>Severity</span>
									<Segment label='Severity' value={draft.severity} onChange={(severity) => set({ severity: severity as Rule["severity"] })} items={severities.map((severity) => ({ id: severity, label: resolveStatus("severity", severity).label }))} />
									<p className='text-muted text-xs'>{severityHints[draft.severity]}</p>
								</div>

								<div className='grid min-w-0 gap-4 sm:grid-cols-2'>
									<Select variant='secondary' value={draft.recoveryPolicy} onChange={(key) => set({ recoveryPolicy: key === "manual" ? "manual" : "window" })}>
										<Label>Resolve</Label>
										<Select.Trigger>
											<Select.Value className='truncate' />
											<Select.Indicator />
										</Select.Trigger>
										<Select.Popover>
											<ListBox>
												<ListBox.Item id='window' textValue='When failures stop'>
													When failures stop
													<ListBox.ItemIndicator />
												</ListBox.Item>
												<ListBox.Item id='manual' textValue='When the rule is turned off'>
													When the rule is turned off
													<ListBox.ItemIndicator />
												</ListBox.Item>
											</ListBox>
										</Select.Popover>
									</Select>
									<div className='flex min-w-0 flex-col gap-1'>
										<Label id='rule-repeat-label'>Repeat at most every</Label>
										<DurationSelect label='Repeat at most every' value={draft.cooldownSeconds} choices={cooldownChoices} zero='Every time' onChange={(cooldownSeconds) => set({ cooldownSeconds })} />
									</div>
								</div>

								<fieldset className='flex min-w-0 flex-col gap-2'>
									<legend className='mb-1 text-sm font-medium'>Notify me via</legend>
									<Checkbox variant='secondary' isSelected={draft.channels.includes("smtp")} onChange={(checked) => set({ channels: checked ? [...draft.channels, "smtp"] : draft.channels.filter((channel) => channel !== "smtp") })}>
										<Checkbox.Content className='min-w-0'>
											<Checkbox.Control>
												<Checkbox.Indicator />
											</Checkbox.Control>
											<Label>Email</Label>
											<span className='text-muted min-w-0 truncate text-xs'>{email}</span>
										</Checkbox.Content>
									</Checkbox>
									{channels.map((channel) => (
										<Checkbox key={channel.id} variant='secondary' isSelected={draft.channels.includes(channel.id)} onChange={(checked) => set({ channels: checked ? [...draft.channels, channel.id] : draft.channels.filter((item) => item !== channel.id) })}>
											<Checkbox.Content className='min-w-0'>
												<Checkbox.Control>
													<Checkbox.Indicator />
												</Checkbox.Control>
												<Label className='truncate'>{channel.name}</Label>
												<span className='text-muted shrink-0 text-xs'>Webhook</span>
											</Checkbox.Content>
										</Checkbox>
									))}
									<p className='text-muted text-xs'>Alerts always appear in your inbox.</p>
								</fieldset>

								<fieldset className='flex min-w-0 flex-col gap-2'>
									<legend className='mb-1 text-sm font-medium'>Post to channels</legend>
									{sharedChannels.map((channel) => (
										<Checkbox key={channel.id} variant='secondary' isSelected={draft.alertChannelIds.includes(channel.id)} onChange={(checked) => set({ alertChannelIds: checked ? [...draft.alertChannelIds, channel.id] : draft.alertChannelIds.filter((item) => item !== channel.id) })}>
											<Checkbox.Content className='min-w-0'>
												<Checkbox.Control>
													<Checkbox.Indicator />
												</Checkbox.Control>
												<PresetIcon preset={channel.preset} />
												<Label className='truncate'>{channel.name}</Label>
												<span className='text-muted shrink-0 text-xs'>
													{alertPresetLabels[channel.preset]}
													{projectScoped && channel.scope.type === "workspace" ? " · Workspace" : ""}
												</span>
											</Checkbox.Content>
										</Checkbox>
									))}
									<p className='text-muted text-xs'>Everyone in a channel sees the alert, once per alert.</p>
									<Button size='sm' variant='secondary' className='self-start' onPress={onAddChannel}>
										<IconPlus size={16} aria-hidden='true' />
										Add channel
									</Button>
								</fieldset>

								<div className='flex min-w-0 flex-col gap-2'>
									<Button size='sm' variant='secondary' className='self-start' isPending={testing} isDisabled={testing || busy || !canTest} onPress={() => void send(test)}>
										Send test alert
									</Button>
									<p className='text-muted text-xs'>{canTest ? "Sends a marked sample to the channels chosen above." : "Choose email or a channel to test."}</p>
									<TestOutcome results={results} error={error} />
								</div>

								<Switch isSelected={draft.enabled} onChange={(enabled) => set({ enabled })}>
									<Switch.Content>
										<Switch.Control>
											<Switch.Thumb />
										</Switch.Control>
										<Label>Active</Label>
									</Switch.Content>
								</Switch>
							</form>
						</Modal.Body>
						<DialogFooter form='notification-rule' busy={busy} submitLabel={isNew ? "Create rule" : "Save rule"} onCancel={onClose} />
						{children}
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
