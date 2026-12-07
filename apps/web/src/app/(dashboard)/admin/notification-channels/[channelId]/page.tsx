"use client";

import { use, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button, Chip, Input, Label, ListBox, ScrollShadow, Select, Tabs, TextField, FieldError } from "@heroui/react";
import { IconCircleCheck, IconGitFork, IconPlayerPause, IconPlayerPlay } from "@tabler/icons-react";

import { useDashboard } from "@components/shell/dashboard-context";
import { CodeEditor } from "@components/code-editor";
import { EditorPanes, InspectorRow, ReadOnlyNotice } from "@components/code-editor-panes";
import { SecretBindings } from "@components/secret-bindings";
import { Page } from "@components/ui/page-header";
import { ErrorState, LoadingState } from "@components/ui/page-state";
import { RowMenu } from "@components/ui/row-menu";
import { useUnsavedChanges } from "@components/unsaved-changes";
import type { CompilationDiagnostic } from "@contracts/compilation";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { useApiResource } from "@lib/use-api-resource";
import { formatNumber, formatRelative } from "@lib/format";
import { cn } from "@lib/cn";
import { formatScript } from "@lib/script-document";
import { builtinEmailSource, webhookChannelSource } from "@contracts/notification-templates";
import { emailBranding } from "@contracts/notification-channels";
import type { ChannelSummary } from "@domain/notification-channels";

type Channel = ChannelSummary & {
	source: string;
	selectedRevisionId: string | null;
	sharedBindings: Record<string, string>;
	secretBindings: Record<string, string>;
	revisions: { id: string; version: number; createdAt: string }[];
};

type Preview = { decision: { kind: string }; logs: { level: string; message: string }[]; email: { html: string; text: string } | null };

const kindLabels = { email: "Email", webhook: "HTTP" } as const;

/** "Would send · Email" for a preview decision; a skipped alert says so. */
function decisionLabel(kind: string) {
	if (kind === "email") return "Would send · Email";
	if (kind === "webhook" || kind === "http") return "Would send · HTTP";
	if (kind === "skip" || kind === "none") return "Would not send";

	return "Would send · " + kind.charAt(0).toUpperCase() + kind.slice(1);
}

function moduleSummary(module: ChannelSummary) {
	return [module.builtin ? "Built-in" : kindLabels[module.kind], module.builtin ? null : "v" + module.activeVersion, module.enabled ? "Active" : "Paused"].filter(Boolean).join(" · ");
}

export default function NotificationModulePage({ params }: { params: Promise<{ channelId: string }> }) {
	const { channelId } = use(params);

	const query = useSearchParams();
	const router = useRouter();
	const { me } = useDashboard();

	const [channel, setChannel] = useState<Channel | null>(null);
	const channelRef = useRef<Channel | null>(null);

	const moduleList = useApiResource<ChannelSummary[]>("/notification-channels");

	const modules = moduleList.data;
	const modulesFailed = Boolean(moduleList.error) && !modules;
	const refreshModules = moduleList.refresh;

	const initialName = channelId === "new" ? (query.get("name") ?? "") : "";
	const initialSource = channelId === "new" ? (query.get("kind") === "webhook" ? webhookChannelSource : builtinEmailSource) : "";

	const [name, setName] = useState(initialName);
	const [source, setSource] = useState(initialSource);
	const [sharedBindings, setSharedBindings] = useState<Record<string, string>>({});
	const [secretBindings, setSecretBindings] = useState<Record<string, string>>({});
	const [baseline, setBaseline] = useState(
		JSON.stringify({
			name: initialName,
			source: initialSource,
			sharedBindings: {},
			secretBindings: {},
		}),
	);
	const [busy, setBusy] = useState(false);
	const [loading, setLoading] = useState(channelId !== "new");
	const [loadError, setLoadError] = useState("");
	const [attempt, setAttempt] = useState(0);
	const [diagnostics, setDiagnostics] = useState<CompilationDiagnostic[]>([]);
	const [preview, setPreview] = useState<Preview | null>(null);
	const [forking, setForking] = useState(false);
	const [tab, setTab] = useState("preview");
	const [nameError, setNameError] = useState("");

	const kind = channel?.kind ?? (query.get("kind") === "webhook" ? "webhook" : "email");
	const scope = { type: "instance" as const, id: me.instanceId };
	const dirty =
		baseline !==
		JSON.stringify({
			name,
			source,
			sharedBindings,
			secretBindings,
		});
	const readOnly = Boolean(channel?.builtin) && !forking;
	const canPublish = me.permissions.includes("code.publish") && me.permissions.includes("code.edit");
	const isNew = channelId === "new" || forking;
	const latestVersion = channel?.revisions[0]?.version ?? 0;
	const nextVersion = isNew ? 1 : latestVersion + 1;

	const { dialog: unsavedDialog } = useUnsavedChanges(!loading && dirty);

	const receive = useCallback((data: Channel) => {
		channelRef.current = data;
		setChannel(data);
		setName(data.name);
		setSource(data.source);
		setSharedBindings(data.sharedBindings);
		setSecretBindings(data.secretBindings);
		setBaseline(
			JSON.stringify({
				name: data.name,
				source: data.source,
				sharedBindings: data.sharedBindings,
				secretBindings: data.secretBindings,
			}),
		);
	}, []);

	useEffect(() => {
		let active = true;
		if (channelId === "new") return;
		api<Channel>("/notification-channels/" + channelId)
			.then(
				(data) => {
					if (active) receive(data);
				},
				(cause) => {
					if (active) setLoadError(cause instanceof Error ? cause.message : "");
				},
			)
			.finally(() => {
				if (active) setLoading(false);
			});

		return () => {
			active = false;
		};
	}, [channelId, receive, attempt]);

	// The list shows each module's version and status, so it follows changes made here.
	const channelVersion = channel?.version;
	const channelEnabled = channel?.enabled;

	useEffect(() => {
		if (channelVersion !== undefined) void refreshModules();
	}, [channelVersion, channelEnabled, refreshModules]);

	const builtinId = channel?.builtin ? channel.id : null;
	const canTest = me.permissions.includes("code.test");
	const canSendTest = me.permissions.includes("code.test.effects");

	// A built-in module can't be edited, so its preview is shown right away.
	useEffect(() => {
		if (!builtinId || !canTest) return;
		let active = true;
		api<Preview>("/notification-channels/preview", {
			method: "POST",
			json: {
				name: channelRef.current?.name ?? "",
				kind: channelRef.current?.kind ?? "email",
				source: channelRef.current?.source ?? "",
				sharedBindings: channelRef.current?.sharedBindings ?? {},
				secretBindings: channelRef.current?.secretBindings ?? {},
				branding: emailBranding.parse({}),
			},
		}).then(
			(result) => {
				if (active) setPreview(result);
			},
			() => undefined,
		);

		return () => {
			active = false;
		};
	}, [builtinId, canTest]);

	async function act(title: string, task: () => Promise<void>) {
		setBusy(true);
		setDiagnostics([]);
		try {
			await task();
		} catch (cause) {
			if (cause instanceof ApiFailure) setDiagnostics(cause.diagnostics ?? []);
			notify.failed(title, { description: cause instanceof Error ? cause.message : undefined });
		} finally {
			setBusy(false);
		}
	}

	async function publish() {
		if (!name.trim()) {
			setNameError("Enter a name.");
			setTab("settings");

			return;
		}

		setNameError("");
		await act("Couldn't publish " + name, async () => {
			const formatted = await formatScript(source);
			const saved = await api<ChannelSummary>("/notification-channels", {
				method: "POST",
				json: {
					...(channel && !forking ? { id: channel.id, expectedVersion: channel.version } : {}),
					name,
					kind,
					source: formatted,
					sharedBindings,
					secretBindings,
					...(forking && channel ? { originKey: channel.id } : {}),
				},
			});
			setSource(formatted);
			setBaseline(
				JSON.stringify({
					name,
					source: formatted,
					sharedBindings,
					secretBindings,
				}),
			);
			setForking(false);
			receive(await api<Channel>("/notification-channels/" + saved.id));
			if (channelId !== saved.id) router.replace("/admin/notification-channels/" + saved.id);
			notify.done("Published v" + saved.activeVersion, { description: "Queued alerts keep the version they started with." });
		});
	}

	function toggleEnabled() {
		if (!channel) return;
		void act(channel.enabled ? "Couldn't pause " + channel.name : "Couldn't turn on " + channel.name, async () => {
			await api("/notification-channels/" + channel.id, { method: "PATCH", json: { expectedVersion: channel.version, enabled: !channel.enabled } });
			receive(await api("/notification-channels/" + channel.id));
		});
	}

	function startFork() {
		if (!channel) return;
		setForking(true);
		setName(channel.name + " copy");
		setPreview(null);
	}

	function runPreview() {
		void act("Couldn't preview " + (name || "the module"), async () =>
			setPreview(
				await api("/notification-channels/preview", {
					method: "POST",
					json: {
						name,
						kind,
						source,
						sharedBindings,
						secretBindings,
						branding: emailBranding.parse({}),
					},
				}),
			),
		);
	}

	function sendTest() {
		if (!channel) return;
		void act("Couldn't send the test", async () => {
			const queued = await api<{ recipient: string }>("/notification-channels/" + channel.id + "/test", { method: "POST" });
			notify.done("Test sent", { description: "Queued a real test for " + queued.recipient + "." });
		});
	}

	if (loading) return <LoadingState label='Loading notification module…' size='page' />;
	if (loadError && !channel)
		return (
			<ErrorState
				size='page'
				title="Couldn't load this module"
				description={loadError}
				onRetry={() => {
					setLoadError("");
					setLoading(true);
					setAttempt((value) => value + 1);
				}}
			/>
		);

	const title = channelId === "new" && !name ? "New notification module" : name || channel?.name || "Notification module";
	const activeRevision = channel?.revisions.find((revision) => revision.id === channel.activeRevisionId);
	const status = channel?.builtin ? "Ships with Payload Bay" : forking ? "Fork of " + channel?.name : activeRevision ? "v" + activeRevision.version + " active · saved " + formatRelative(activeRevision.createdAt) : "Not published yet";

	const chips = (
		<>
			{channel?.builtin && !forking && (
				<Chip size='sm' variant='soft'>
					Built-in
				</Chip>
			)}
			{dirty ? (
				<Chip size='sm' variant='soft' color='warning'>
					Unsaved changes
				</Chip>
			) : forking ? (
				<Chip size='sm' variant='soft' color='accent'>
					Fork
				</Chip>
			) : (
				channel && (
					<Chip size='sm' variant='soft' color={channel.enabled ? "success" : "default"}>
						{channel.enabled ? "Active" : "Paused"}
					</Chip>
				)
			)}
		</>
	);

	const actions = (
		<>
			{channel && !channel.builtin && !forking && canPublish && (
				<RowMenu
					label={"Actions for " + channel.name}
					size='md'
					items={[
						{
							id: "fork",
							label: "Fork",
							description: "Copy it to change it separately",
							icon: <IconGitFork />,
							onAction: startFork,
						},
					]}
				/>
			)}
			{channel && !forking && !channel.builtin && (
				<Button variant='ghost' isDisabled={busy || !canPublish} onPress={toggleEnabled}>
					{channel.enabled ? <IconPlayerPause size={16} aria-hidden='true' /> : <IconPlayerPlay size={16} aria-hidden='true' />}
					{channel.enabled ? "Pause" : "Resume"}
				</Button>
			)}
			{readOnly && canPublish && (
				<Button isDisabled={busy} onPress={startFork}>
					<IconGitFork size={16} aria-hidden='true' />
					Fork to edit
				</Button>
			)}
			{forking && (
				<Button
					variant='secondary'
					isDisabled={busy}
					onPress={() => {
						setForking(false);
						if (channel) receive(channel);
					}}
				>
					Cancel
				</Button>
			)}
			{!readOnly && (
				<Button variant='secondary' isDisabled={busy || !canTest} onPress={runPreview}>
					<IconPlayerPlay size={16} aria-hidden='true' />
					Preview
				</Button>
			)}
			{!readOnly && canPublish && (
				<Button isDisabled={busy} onPress={() => void publish()}>
					{busy ? "Publishing…" : "Publish v" + nextVersion}
				</Button>
			)}
		</>
	);

	const list = (
		<>
			<h2 className='px-2 text-sm font-semibold'>Notification modules</h2>
			{modulesFailed ? (
				<p className='text-muted px-2 text-sm'>Couldn&apos;t load the list.</p>
			) : !modules ? (
				<LoadingState label='Loading modules…' />
			) : (
				<ul className='flex flex-col gap-0.5'>
					{modules.map((module) => {
						const current = module.id === channel?.id && !forking;

						return (
							<li key={module.id}>
								<Link href={"/admin/notification-channels/" + module.id} aria-current={current ? "page" : undefined} className={cn("hover:bg-default flex min-h-11 min-w-0 flex-col justify-center rounded-lg px-2 py-1.5", current && "bg-default")}>
									<span className='truncate text-sm font-medium'>{module.name}</span>
									<span className='text-muted truncate text-xs'>{moduleSummary(module)}</span>
								</Link>
							</li>
						);
					})}
				</ul>
			)}
		</>
	);

	const editor = (
		<>
			{readOnly && <ReadOnlyNotice>Built-in template. Fork it to change the email; the original stays available.</ReadOnlyNotice>}
			{forking && <ReadOnlyNotice>Publishing creates a new module. {channel?.name} stays unchanged.</ReadOnlyNotice>}
			<CodeEditor
				label='Notification module source'
				diagnostics={diagnostics}
				value={source}
				onChange={(next) => {
					setSource(next);
					setDiagnostics([]);
				}}
				readOnly={readOnly || !canPublish}
				helperScope={scope}
				onSave={() => {
					if (!readOnly && canPublish && !busy) void publish();
				}}
				heightClassName='h-[min(32rem,60dvh)]'
				status={status}
			/>
		</>
	);

	const secretCount = Object.keys(secretBindings).length;

	const inspector = (
		<>
			<Tabs selectedKey={tab} onSelectionChange={(key) => setTab(String(key))} variant='secondary'>
				<Tabs.ListContainer className='w-full'>
					<Tabs.List aria-label='Module details' className='w-full'>
						<Tabs.Tab id='preview' className='min-w-0 flex-1'>
							{kind === "webhook" ? "Test" : "Preview"}
							<Tabs.Indicator />
						</Tabs.Tab>
						{!readOnly && (
							<Tabs.Tab id='secrets' className='min-w-0 flex-1'>
								Secrets
								{secretCount > 0 && <span className='text-muted tabular-nums'>{formatNumber(secretCount)}</span>}
								<Tabs.Indicator />
							</Tabs.Tab>
						)}
						<Tabs.Tab id='settings' className='min-w-0 flex-1'>
							Settings
							<Tabs.Indicator />
						</Tabs.Tab>
					</Tabs.List>
				</Tabs.ListContainer>
			</Tabs>

			{tab === "secrets" && !readOnly ? (
				<SecretBindings scope={scope} bindings={secretBindings} onChange={setSecretBindings} canUse={me.permissions.includes("secrets.use")} canManage={me.permissions.includes("secrets.manage")} disabled={busy || !canPublish} />
			) : tab === "settings" ? (
				<div className='flex flex-col gap-4'>
					<TextField
						value={name}
						onChange={(next) => {
							setName(next);
							setNameError("");
						}}
						isReadOnly={readOnly}
						maxLength={100}
						isInvalid={Boolean(nameError)}
					>
						<Label>Module name</Label>
						<Input variant='secondary' />
						<FieldError>{nameError}</FieldError>
					</TextField>
					<dl className='flex flex-col gap-2'>
						<InspectorRow label='Sends by'>{kindLabels[kind]}</InspectorRow>
						{channel && <InspectorRow label='Status'>{channel.enabled ? "Active" : "Paused"}</InspectorRow>}
					</dl>
					{channel && !channel.builtin && !forking && (
						<div className='flex flex-col gap-2'>
							<Select variant='secondary' aria-label='Module version' value={channel.selectedRevisionId ?? ""} isDisabled={busy || dirty} onChange={(key) => void act("Couldn't open that version", async () => receive(await api("/notification-channels/" + channel.id + "?revisionId=" + String(key ?? ""))))}>
								<Label>Version</Label>
								<Select.Trigger>
									<Select.Value />
									<Select.Indicator />
								</Select.Trigger>
								<Select.Popover>
									<ListBox>
										{channel.revisions.map((revision, index) => (
											<ListBox.Item key={revision.id} id={revision.id} textValue={"v" + revision.version}>
												{["v" + revision.version, revision.id === channel.activeRevisionId ? "Active" : null, index === 0 ? "Latest" : null].filter(Boolean).join(" · ")}
												<ListBox.ItemIndicator />
											</ListBox.Item>
										))}
									</ListBox>
								</Select.Popover>
							</Select>
							{channel.selectedRevisionId !== channel.activeRevisionId && canPublish && (
								<Button
									variant='secondary'
									className='self-start'
									isDisabled={busy || dirty}
									onPress={() =>
										void act("Couldn't change the active version", async () => {
											await api("/notification-channels/" + channel.id, { method: "PATCH", json: { expectedVersion: channel.version, activeRevisionId: channel.selectedRevisionId } });
											receive(await api("/notification-channels/" + channel.id));
										})
									}
								>
									Make active
								</Button>
							)}
						</div>
					)}
				</div>
			) : (
				<div className='flex flex-col gap-4'>
					{readOnly && !preview && (
						<Button variant='secondary' className='self-start' isDisabled={busy || !canTest} onPress={runPreview}>
							<IconPlayerPlay size={16} aria-hidden='true' />
							Preview
						</Button>
					)}
					{!readOnly && !preview && <p className='text-muted text-sm'>Preview runs the code in the editor with a sample alert. Nothing is sent.</p>}
					{preview && (
						<div className='flex min-w-0 flex-col gap-3'>
							<div className='bg-success-soft flex min-w-0 items-start gap-2 rounded-xl px-3 py-2.5'>
								<IconCircleCheck size={18} aria-hidden='true' className='text-success mt-0.5 shrink-0' />
								<div className='flex min-w-0 flex-col'>
									<span className='text-sm font-medium'>{decisionLabel(preview.decision.kind)}</span>
									<span className='text-muted text-xs'>{dirty ? "Preview of unsaved code · nothing sent" : "Preview · nothing sent"}</span>
								</div>
							</div>
							{preview.email && <iframe title='Notification email preview' sandbox='' className='border-border h-96 w-full rounded-lg border bg-white' srcDoc={"<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:;\">" + preview.email.html} />}
							<section aria-label='Logs' className='flex flex-col gap-1'>
								<h3 className='text-muted text-xs font-medium uppercase'>Logs</h3>
								<ScrollShadow className='max-h-48'>
									{preview.logs.length ? (
										<ul className='flex flex-col gap-1 font-mono text-xs'>
											{preview.logs.map((log, index) => (
												<li key={index} className='break-words'>
													<span className={log.level === "error" ? "text-danger" : log.level === "warn" ? "text-warning" : "text-muted"}>{log.level}</span> {log.message}
												</li>
											))}
										</ul>
									) : (
										<p className='text-muted text-sm'>No logs.</p>
									)}
								</ScrollShadow>
							</section>
						</div>
					)}
					{channel && !forking && (
						<div className='border-border flex flex-col gap-1 border-t pt-3'>
							<Button variant='secondary' className='self-start' isDisabled={busy || dirty || !canSendTest} onPress={sendTest}>
								{kind === "email" ? "Send test email" : "Send published test"}
							</Button>
							<p className='text-muted text-xs'>{kind === "email" ? "Sends to " + me.user.email : "Sends the active version to its endpoint."}</p>
						</div>
					)}
				</div>
			)}
		</>
	);

	return (
		<Page title={title} meta={chips} actions={actions}>
			{unsavedDialog}
			<EditorPanes listLabel='Notification modules' fileOpen list={list} editor={editor} inspector={inspector} />
		</Page>
	);
}
