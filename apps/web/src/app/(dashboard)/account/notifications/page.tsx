"use client";

import { useEffect, useState, useRef } from "react";
import { Button, Switch } from "@heroui/react";
import { IconBell, IconFolder, IconStack2 } from "@tabler/icons-react";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState, TableSkeleton } from "@components/ui/page-state";
import { ResourceTable, type ResourceColumn } from "@components/ui/resource-table";
import { RowMenu, type RowMenuItem } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import { useDashboard } from "@components/shell/dashboard-context";
import { addRecommendedRule } from "@components/notification-rules";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { pluralize, ruleSentence } from "@lib/format";

type Channel = {
	id: string;
	name: string;
	enabled: boolean;
	kind: string;
	activeRevisionId: string | null;
	activeVersion: number;
};

type Preference = {
	id: string;
	projectId: string | null;
	workspaceId: string | null;
	enabled: boolean;
	count: number;
	windowSeconds: number;
	severity: string;
	smtpEnabled: boolean;
	channels: string[];
	channelVersions: Record<string, number>;
};

type Scope = {
	id: string;
	/** "My organization / Default workspace / Payments", so scopes with the same name can be told apart. */
	path: string;
	kind: "Workspace" | "Project";
	href: string;
};

export default function NotificationPreferencesPage() {
	const { organizations, projects, workspaces } = useDashboard();

	const [channels, setChannels] = useState<Channel[]>([]);
	const [preferences, setPreferences] = useState<Preference[]>([]);
	const [loading, setLoading] = useState(true);
	const [attempt, setAttempt] = useState(0);
	const [loadError, setLoadError] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [creatingFor, setCreatingFor] = useState<string | null>(null);
	const [choosing, setChoosing] = useState(false);
	const edits = useRef(0);

	useEffect(() => {
		let active = true;
		const revision = edits.current;
		Promise.all([api<Channel[]>("/notification-channels"), Promise.all([...projects.filter((project) => project.permissions.includes("notifications.read")).map((project) => api<Preference[]>("/projects/" + project.id + "/notification-subscriptions")), ...workspaces.filter((workspace) => workspace.permissions.includes("notifications.read")).map((workspace) => api<Preference[]>("/workspaces/" + workspace.id + "/notification-subscriptions"))])])
			.then(
				([available, rows]) => {
					if (active && revision === edits.current) {
						setChannels(available);
						setPreferences(rows.flat());
						setLoadError("");
					}
				},
				(cause) => {
					if (active) setLoadError(cause instanceof Error ? cause.message : "Check your connection and try again.");
				},
			)
			.finally(() => {
				if (active) setLoading(false);
			});

		return () => {
			active = false;
		};
	}, [projects, workspaces, attempt]);

	const organizationName = (id: string | undefined) => organizations.find((organization) => organization.id === id)?.name;

	const workspacePath = (id: string | null | undefined) => {
		const workspace = workspaces.find((item) => item.id === id);

		return workspace ? [organizationName(workspace.organization_id), workspace.name].filter(Boolean).join(" / ") : undefined;
	};

	const scopeName = (rule: Pick<Preference, "workspaceId" | "projectId">) => (rule.workspaceId ? workspaces.find((workspace) => workspace.id === rule.workspaceId)?.name : projects.find((project) => project.id === rule.projectId)?.name) ?? "Unknown";

	const scopeParent = (rule: Pick<Preference, "workspaceId" | "projectId">) => (rule.workspaceId ? organizationName(workspaces.find((workspace) => workspace.id === rule.workspaceId)?.organization_id) : workspacePath(projects.find((project) => project.id === rule.projectId)?.workspace_id));

	const canManageRule = (rule: Pick<Preference, "workspaceId" | "projectId">) => (rule.workspaceId ? workspaces.find((workspace) => workspace.id === rule.workspaceId) : projects.find((project) => project.id === rule.projectId))?.permissions.includes("notifications.rules.manage") ?? false;

	const channelName = (channel: Channel) => (channel.id === "smtp" ? "Email" : channel.name);

	const isOn = (rule: Preference, channel: Channel) => (channel.id === "smtp" ? rule.smtpEnabled || rule.channels.includes("smtp") : rule.channels.includes(channel.id));

	async function toggle(rule: Preference, channel: Channel, enabled: boolean, undoable = true) {
		edits.current += 1;
		setBusy(rule.id);
		try {
			await api("/notification-rules/" + rule.id + "/subscription", { method: "PUT", json: { enabled, channel: channel.id, ...(enabled && channel.id !== "smtp" ? { revisionId: channel.activeRevisionId } : {}) } });
			setPreferences((previous) =>
				previous.map((item) =>
					item.id === rule.id
						? {
								...item,
								smtpEnabled: channel.id === "smtp" ? enabled : item.smtpEnabled,
								channels: enabled ? [...new Set([...item.channels, channel.id])] : item.channels.filter((id) => id !== channel.id),
								channelVersions: enabled && channel.id !== "smtp" ? { ...item.channelVersions, [channel.id]: channel.activeVersion } : item.channelVersions,
							}
						: item,
				),
			);
			if (undoable) notify.done(`${channelName(channel)} ${enabled ? "on" : "off"} for ${scopeName(rule)}`, { undo: () => void toggle(rule, channel, !enabled, false) });
		} catch (cause) {
			notify.failed(`Couldn't change ${channelName(channel)} for ${scopeName(rule)}`, { description: cause instanceof Error ? cause.message : undefined, retry: () => void toggle(rule, channel, enabled, undoable) });
		} finally {
			setBusy(null);
		}
	}

	function reload() {
		edits.current += 1;
		setLoading(true);
		setAttempt((value) => value + 1);
	}

	const manageableWorkspaces: Scope[] = workspaces
		.filter((workspace) => workspace.permissions.includes("notifications.rules.manage"))
		.map((workspace) => ({
			id: workspace.id,
			path: [organizationName(workspace.organization_id), workspace.name].filter(Boolean).join(" / "),
			kind: "Workspace",
			href: "/workspaces/" + workspace.id + "/notifications",
		}));

	const manageableProjects: Scope[] = projects
		.filter((project) => project.permissions.includes("notifications.rules.manage"))
		.map((project) => ({
			id: project.id,
			path: [workspacePath(project.workspace_id), project.name].filter(Boolean).join(" / "),
			kind: "Project",
			href: "/projects/" + project.id + "/notifications",
		}));

	const manageable = [...manageableWorkspaces, ...manageableProjects].sort((a, b) => a.path.localeCompare(b.path));

	/** A workspace rule already covers every route in it, so projects inside a covered workspace need none of their own. */
	const covering = [...manageableWorkspaces, ...manageableProjects.filter((project) => !manageableWorkspaces.some((workspace) => workspace.id === projects.find((item) => item.id === project.id)?.workspace_id))];

	async function turnOn(scopes: Scope[], label: string) {
		setCreatingFor(scopes.length === 1 ? scopes[0].id : "all");
		const failed: Scope[] = [];
		for (const scope of scopes) {
			try {
				await addRecommendedRule(scope.kind === "Workspace" ? { workspaceId: scope.id } : { projectId: scope.id });
			} catch {
				failed.push(scope);
			}
		}

		setCreatingFor(null);
		if (failed.length < scopes.length) reload();
		if (failed.length) notify.failed(failed.length === 1 ? `Couldn't turn on alerts for ${failed[0].path}` : `Couldn't turn on alerts for ${pluralize(failed.length, "place")}`, { retry: () => void turnOn(failed, label) });
		else notify.done(`Failure alerts on for ${label}`);
	}

	const ruleMenu = (rule: Preference) => {
		const items: RowMenuItem[] = channels.map((channel) => {
			const on = isOn(rule, channel);

			return {
				id: "toggle-" + channel.id,
				label: on ? `Turn off ${channelName(channel)}` : `Turn on ${channelName(channel)}`,
				isDisabled: busy !== null || (!channel.enabled && !on),
				onAction: () => void toggle(rule, channel, !on),
			};
		});
		if (canManageRule(rule)) items.push({ id: "edit", label: "Edit rule", href: rule.workspaceId ? "/workspaces/" + rule.workspaceId + "/notifications" : "/projects/" + rule.projectId + "/notifications" });

		return <RowMenu label={"Actions for the " + scopeName(rule) + " rule"} items={items} />;
	};

	const columns: ResourceColumn<Preference>[] = [
		{
			id: "rule",
			label: "Rule",
			render: (rule) => (
				<span className='flex min-w-0 items-center gap-3'>
					<span className='bg-surface-secondary text-muted flex size-8 shrink-0 items-center justify-center rounded-lg [&>svg]:size-4'>{rule.workspaceId ? <IconStack2 aria-hidden='true' /> : <IconFolder aria-hidden='true' />}</span>
					<span className='flex min-w-0 flex-col'>
						<span className='truncate font-medium' title={[scopeParent(rule), scopeName(rule)].filter(Boolean).join(" / ")}>
							{scopeName(rule)}
						</span>
						<span className='text-muted truncate text-xs'>{ruleSentence(rule)}</span>
					</span>
					{!rule.enabled && <StatusChip domain='toggle' status='paused' dot />}
				</span>
			),
		},
		{
			id: "severity",
			label: "Severity",
			width: 110,
			optional: true,
			render: (rule) => <StatusChip domain='severity' status={rule.severity} />,
		},
		{
			id: "inbox",
			label: "Inbox",
			width: 90,
			optional: true,
			render: () => <span className='text-muted text-sm'>Always</span>,
		},
		...channels.map((channel): ResourceColumn<Preference> => ({
			id: "channel-" + channel.id,
			label: channel.enabled ? channelName(channel) : `${channelName(channel)} (paused)`,
			width: 120,
			render: (rule) => (
				<Switch slot={null} aria-label={`${channelName(channel)} for ${scopeName(rule)}: ${ruleSentence(rule)}`} isSelected={isOn(rule, channel)} isDisabled={busy !== null || (!channel.enabled && !isOn(rule, channel))} onChange={(enabled) => void toggle(rule, channel, enabled)}>
					<Switch.Content>
						<Switch.Control>
							<Switch.Thumb />
						</Switch.Control>
					</Switch.Content>
				</Switch>
			),
		})),
	];

	const chooser = (
		<ResourceTable
			label='Choose where to turn on alerts'
			rows={manageable}
			getId={(scope) => scope.id}
			columns={[
				{
					id: "scope",
					label: "Workspace or project",
					render: (scope) => (
						<span className='flex min-w-0 items-center gap-2' title={scope.path}>
							{scope.kind === "Workspace" ? <IconStack2 size={16} aria-hidden='true' className='text-muted shrink-0' /> : <IconFolder size={16} aria-hidden='true' className='text-muted shrink-0' />}
							<span className='truncate font-medium'>{scope.path}</span>
						</span>
					),
				},
				{
					id: "turn-on",
					label: "Alerts",
					hideLabel: true,
					width: 150,
					align: "end",
					render: (scope) => (
						<Button size='sm' variant='secondary' isPending={creatingFor === scope.id} isDisabled={creatingFor !== null} onPress={() => void turnOn([scope], scope.path)} aria-label={"Turn on alerts for " + scope.path}>
							Turn on alerts
						</Button>
					),
				},
			]}
			renderMenu={(scope) => (
				<RowMenu
					label={"Actions for " + scope.path}
					items={[
						{
							id: "recommended",
							label: "Turn on alerts",
							isDisabled: creatingFor !== null,
							onAction: () => void turnOn([scope], scope.path),
						},
						{ id: "configure", label: "Configure rules", href: scope.href },
					]}
				/>
			)}
			mobile={(scope) => ({
				title: scope.path,
				detail: scope.kind,
				leading: scope.kind === "Workspace" ? <IconStack2 size={18} aria-hidden='true' className='text-muted' /> : <IconFolder size={18} aria-hidden='true' className='text-muted' />,
			})}
		/>
	);

	return (
		<Page title='Notification settings' description='Choose how each rule reaches you.'>
			{loading ? (
				<TableSkeleton label='Loading preferences…' columns={4} />
			) : loadError && preferences.length === 0 ? (
				<ErrorState
					title='Notification preferences unavailable'
					description={loadError}
					retryLabel='Retry loading preferences'
					onRetry={() => {
						setLoadError("");
						reload();
					}}
				/>
			) : preferences.length ? (
				<ResourceTable label='Your notification preferences' rows={preferences} getId={(rule) => rule.id} columns={columns} renderMenu={ruleMenu} mobile={(rule) => ({ title: scopeName(rule), meta: <StatusChip domain='severity' status={rule.severity} />, detail: `${ruleSentence(rule)} · ${["Inbox", ...channels.filter((channel) => isOn(rule, channel)).map(channelName)].join(", ")}` })} />
			) : (
				<EmptyState
					title='Choose what should notify you'
					description={manageable.length ? "Get an alert when operations keep failing." : "No failure rules yet. Ask an admin of your workspace to add one."}
					icon={<IconBell aria-hidden='true' />}
					action={
						manageable.length > 0 ? (
							<div className='flex flex-wrap justify-center gap-2'>
								<Button isPending={creatingFor === "all"} isDisabled={creatingFor !== null} onPress={() => void turnOn(covering, covering.length === 1 ? covering[0].path : "all your projects")}>
									Turn on alerts for all my projects
								</Button>
								{!choosing && (
									<Button variant='ghost' isDisabled={creatingFor !== null} onPress={() => setChoosing(true)}>
										Choose projects
									</Button>
								)}
							</div>
						) : undefined
					}
				>
					{choosing && manageable.length > 0 ? chooser : null}
				</EmptyState>
			)}
		</Page>
	);
}
