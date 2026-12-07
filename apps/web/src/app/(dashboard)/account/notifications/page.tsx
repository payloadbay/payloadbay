"use client";

import { useEffect, useState, useRef, type ReactNode } from "react";
import { Button, Card, Switch, Table } from "@heroui/react";
import { IconBell, IconFolder, IconMail, IconPlus, IconStack2, IconWebhook } from "@tabler/icons-react";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState, TableSkeleton } from "@components/ui/page-state";
import { ResourceTable } from "@components/ui/resource-table";
import { RowMenu } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import { BentoGrid } from "@components/ui/bento-grid";
import { useDashboard } from "@components/shell/dashboard-context";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { pluralize } from "@lib/format";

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
	name: string;
	kind: "Workspace" | "Project";
	href: string;
};

/** The one-click rule offered when nothing notifies the user yet. */
const recommendedRule = {
	enabled: true,
	count: 5,
	windowSeconds: 600,
	severity: "warning",
	recoveryPolicy: "window",
	cooldownSeconds: 0,
} as const;

function windowLabel(seconds: number) {
	if (seconds % 3600 === 0) return pluralize(seconds / 3600, "hour");
	if (seconds % 60 === 0) return pluralize(seconds / 60, "minute");

	return pluralize(seconds, "second");
}

function thresholdLabel(rule: Pick<Preference, "count" | "windowSeconds">) {
	return `${pluralize(rule.count, "failed operation")} within ${windowLabel(rule.windowSeconds)}`;
}

/** Active / Paused for things that can be switched off. */
function OnOffChip({ active }: { active: boolean }) {
	return active ? <StatusChip domain='toggle' status='active' dot /> : <StatusChip domain='toggle' status='paused' dot />;
}

type ChannelTileProps = {
	icon: ReactNode;
	name: string;
	detail: string;
	active: boolean;
};

function ChannelTile({ icon, name, detail, active }: ChannelTileProps) {
	return (
		<div className='bg-surface-secondary flex min-w-0 items-center gap-3 rounded-2xl p-3'>
			<span className='text-muted flex shrink-0 items-center justify-center [&>svg]:size-5' aria-hidden='true'>
				{icon}
			</span>
			<div className='flex min-w-0 flex-1 flex-col'>
				<span className='truncate text-sm font-medium'>{name}</span>
				<span className='text-muted truncate text-xs'>{detail}</span>
			</div>
			<OnOffChip active={active} />
		</div>
	);
}

export default function NotificationPreferencesPage() {
	const { me, projects, workspaces } = useDashboard();

	const [channels, setChannels] = useState<Channel[]>([]);
	const [preferences, setPreferences] = useState<Preference[]>([]);
	const [loading, setLoading] = useState(true);
	const [attempt, setAttempt] = useState(0);
	const [loadError, setLoadError] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [creatingFor, setCreatingFor] = useState<string | null>(null);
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
					if (active) setLoadError(cause instanceof Error ? cause.message : "Could not load preferences");
				},
			)
			.finally(() => {
				if (active) setLoading(false);
			});

		return () => {
			active = false;
		};
	}, [projects, workspaces, attempt]);

	const scopeName = (rule: Preference) => (rule.workspaceId ? workspaces.find((workspace) => workspace.id === rule.workspaceId)?.name : projects.find((project) => project.id === rule.projectId)?.name) ?? "Unknown";

	const channelName = (channel: Channel) => (channel.id === "smtp" ? "Email" : channel.name);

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

	async function createRecommended(scope: Scope) {
		setCreatingFor(scope.id);
		try {
			await api((scope.kind === "Workspace" ? "/workspaces/" : "/projects/") + scope.id + "/notification-rules", { method: "POST", json: recommendedRule });
			edits.current += 1;
			setLoading(true);
			setAttempt((value) => value + 1);
			notify.done(`Failure alerts on for ${scope.name}`);
		} catch (cause) {
			notify.failed(`Couldn't turn on alerts for ${scope.name}`, { description: cause instanceof Error ? cause.message : undefined, retry: () => void createRecommended(scope) });
		} finally {
			setCreatingFor(null);
		}
	}

	const ruleAriaLabel = (rule: Preference, channel: Channel) => channelName(channel) + " alerts for " + scopeName(rule) + ": " + rule.count + (rule.count === 1 ? " failure" : " failures") + " in " + rule.windowSeconds + " seconds";

	const versionOf = (rule: Preference, channel: Channel) => (rule.channels.includes(channel.id) ? (rule.channelVersions[channel.id] ?? channel.activeVersion) : channel.activeVersion);

	const ruleHref = (rule: Preference) => (rule.workspaceId ? "/workspaces/" + rule.workspaceId + "/notifications" : "/projects/" + rule.projectId + "/notifications");

	const renderSwitch = (rule: Preference, channel: Channel, withLabel: boolean) => (
		<Switch key={channel.id} slot={null} aria-label={ruleAriaLabel(rule, channel)} isSelected={rule.channels.includes(channel.id)} isDisabled={busy !== null || (!channel.enabled && !rule.channels.includes(channel.id))} onChange={(enabled) => void toggle(rule, channel, enabled)} className={withLabel ? "flex w-full items-center justify-between gap-3" : undefined}>
			{withLabel && <span className='min-w-0 truncate text-sm'>{channelName(channel)}</span>}
			<Switch.Content>
				<Switch.Control>
					<Switch.Thumb />
				</Switch.Control>
			</Switch.Content>
		</Switch>
	);

	const inboxSwitch = (label: string, withLabel: boolean) => (
		<Switch slot={null} aria-label={label} isSelected isDisabled className={withLabel ? "flex w-full items-center justify-between gap-3" : undefined}>
			{withLabel && <span className='min-w-0 truncate text-sm'>Inbox</span>}
			<Switch.Content>
				<Switch.Control>
					<Switch.Thumb />
				</Switch.Control>
			</Switch.Content>
		</Switch>
	);

	const ruleMenu = (rule: Preference) => <RowMenu label={"Actions for the " + scopeName(rule) + " rule"} items={[{ id: "edit", label: "Edit rule", href: ruleHref(rule) }]} />;

	const manageableWorkspaces: Scope[] = workspaces
		.filter((workspace) => workspace.permissions.includes("notifications.rules.manage"))
		.map((workspace) => ({
			id: workspace.id,
			name: workspace.name,
			kind: "Workspace",
			href: "/workspaces/" + workspace.id + "/notifications",
		}));

	const manageableProjects: Scope[] = projects
		.filter((project) => project.permissions.includes("notifications.rules.manage"))
		.map((project) => ({
			id: project.id,
			name: project.name,
			kind: "Project",
			href: "/projects/" + project.id + "/notifications",
		}));

	const manageable = [...manageableWorkspaces, ...manageableProjects];

	return (
		<Page title='Notification settings' description='Choose where each failure rule reaches you.'>
			{loading ? (
				<TableSkeleton label='Loading preferences…' columns={4} />
			) : loadError && preferences.length === 0 ? (
				<ErrorState
					title='Notification preferences unavailable'
					description={loadError}
					retryLabel='Retry loading preferences'
					onRetry={() => {
						setLoadError("");
						setLoading(true);
						setAttempt((value) => value + 1);
					}}
				/>
			) : preferences.length ? (
				<>
					<Card>
						<Card.Header>
							<Card.Title>Where alerts reach you</Card.Title>
						</Card.Header>
						<Card.Content>
							<BentoGrid>
								<BentoGrid.Item span={4}>
									<ChannelTile icon={<IconBell />} name='Inbox' detail='The bell in the header · always on' active />
								</BentoGrid.Item>
								{channels.map((channel) => (
									<BentoGrid.Item key={channel.id} span={4}>
										<ChannelTile icon={channel.kind === "email" ? <IconMail /> : <IconWebhook />} name={channelName(channel)} detail={channel.id === "smtp" ? me.user.email : `${channel.kind === "email" ? "Email" : "HTTP"} module · v${channel.activeVersion}`} active={channel.enabled} />
									</BentoGrid.Item>
								))}
							</BentoGrid>
						</Card.Content>
					</Card>

					<div className='hidden md:block'>
						<Table>
							<Table.ScrollContainer>
								<Table.Content aria-label='Your notification preferences' className='table-fixed'>
									<Table.Header>
										<Table.Column isRowHeader>Rule</Table.Column>
										<Table.Column className='w-28'>Severity</Table.Column>
										<Table.Column className='w-24'>Inbox</Table.Column>
										{channels.map((channel) => (
											<Table.Column key={channel.id} className='w-32'>
												<span className='flex min-w-0 items-center gap-1.5'>
													<span className='truncate' title={channelName(channel)}>
														{channelName(channel)}
														{channel.id !== "smtp" ? ` · v${channel.activeVersion}` : ""}
													</span>
													{!channel.enabled && <OnOffChip active={false} />}
												</span>
											</Table.Column>
										))}
										<Table.Column className='w-12'>
											<span className='sr-only'>Actions</span>
										</Table.Column>
									</Table.Header>
									<Table.Body>
										{preferences.map((rule) => (
											<Table.Row key={rule.id} id={rule.id}>
												<Table.Cell>
													<div className='flex min-w-0 items-center gap-3'>
														<span className='bg-surface-secondary text-muted flex size-8 shrink-0 items-center justify-center rounded-lg [&>svg]:size-4'>{rule.workspaceId ? <IconStack2 aria-hidden='true' /> : <IconFolder aria-hidden='true' />}</span>
														<div className='flex min-w-0 flex-col'>
															<span className='truncate font-medium'>{scopeName(rule)}</span>
															<span className='text-muted truncate text-xs'>{thresholdLabel(rule)}</span>
														</div>
														{!rule.enabled && <OnOffChip active={false} />}
													</div>
												</Table.Cell>
												<Table.Cell>
													<StatusChip domain='severity' status={rule.severity} />
												</Table.Cell>
												<Table.Cell>{inboxSwitch("Inbox alerts for " + scopeName(rule), false)}</Table.Cell>
												{channels.map((channel) => (
													<Table.Cell key={channel.id}>
														<span className='flex items-center gap-2'>
															{renderSwitch(rule, channel, false)}
															{channel.id !== "smtp" && rule.channels.includes(channel.id) && versionOf(rule, channel) !== channel.activeVersion && <span className='text-muted text-xs'>v{versionOf(rule, channel)}</span>}
														</span>
													</Table.Cell>
												))}
												<Table.Cell className='text-right [&>div]:justify-end'>{ruleMenu(rule)}</Table.Cell>
											</Table.Row>
										))}
									</Table.Body>
								</Table.Content>
							</Table.ScrollContainer>
						</Table>
					</div>

					<ul aria-label='Your notification preferences' className='flex flex-col gap-3 md:hidden'>
						{preferences.map((rule) => (
							<li key={rule.id}>
								<Card className='gap-3 p-4'>
									<div className='flex min-w-0 items-center gap-3'>
										<span className='bg-surface-secondary text-muted flex size-8 shrink-0 items-center justify-center rounded-lg [&>svg]:size-4'>{rule.workspaceId ? <IconStack2 aria-hidden='true' /> : <IconFolder aria-hidden='true' />}</span>
										<div className='flex min-w-0 flex-1 flex-col'>
											<span className='truncate font-medium'>{scopeName(rule)}</span>
											<span className='text-muted truncate text-xs'>{thresholdLabel(rule)}</span>
										</div>
										<StatusChip domain='severity' status={rule.severity} />
										{ruleMenu(rule)}
									</div>
									<div className='divide-separator flex flex-col divide-y'>
										<div className='py-2'>{inboxSwitch("Inbox alerts for " + scopeName(rule), true)}</div>
										{channels.map((channel) => (
											<div key={channel.id} className='py-2'>
												{renderSwitch(rule, channel, true)}
											</div>
										))}
									</div>
								</Card>
							</li>
						))}
					</ul>
				</>
			) : (
				<EmptyState title='Choose what should notify you' description={manageable.length ? "No failure rules yet. Turn on the recommended rule or set your own." : "No failure rules yet. Ask an admin of your workspace to add one."} icon={<IconBell aria-hidden='true' />}>
					{manageable.length > 0 && (
						<ResourceTable
							label='Configure notification rules'
							rows={manageable}
							getId={(scope) => scope.id}
							columns={[
								{
									id: "scope",
									label: "Resource",
									render: (scope) => (
										<span className='flex min-w-0 items-center gap-2'>
											{scope.kind === "Workspace" ? <IconStack2 size={16} aria-hidden='true' className='text-muted shrink-0' /> : <IconFolder size={16} aria-hidden='true' className='text-muted shrink-0' />}
											<span className='truncate font-medium'>{scope.name}</span>
										</span>
									),
								},
								{
									id: "recommended",
									label: "Recommended rule",
									width: 200,
									align: "end",
									render: (scope) => (
										<Button size='sm' variant='secondary' isPending={creatingFor === scope.id} isDisabled={creatingFor !== null} onPress={() => void createRecommended(scope)} aria-label={"Turn on recommended alerts for " + scope.name}>
											<IconPlus size={16} aria-hidden='true' />
											Turn on alerts
										</Button>
									),
								},
							]}
							renderMenu={(scope) => (
								<RowMenu
									label={"Actions for " + scope.name}
									items={[
										{
											id: "recommended",
											label: "Turn on recommended alerts",
											isDisabled: creatingFor !== null,
											onAction: () => void createRecommended(scope),
										},
										{ id: "configure", label: "Configure rules", href: scope.href },
									]}
								/>
							)}
							mobile={(scope) => ({
								title: scope.name,
								detail: `${scope.kind} · ${thresholdLabel(recommendedRule)}`,
								leading: scope.kind === "Workspace" ? <IconStack2 size={18} aria-hidden='true' className='text-muted' /> : <IconFolder size={18} aria-hidden='true' className='text-muted' />,
							})}
						/>
					)}
					{manageable.length > 0 && <p className='text-muted text-center text-xs'>Recommended: {thresholdLabel(recommendedRule)}, Warning.</p>}
				</EmptyState>
			)}
		</Page>
	);
}
