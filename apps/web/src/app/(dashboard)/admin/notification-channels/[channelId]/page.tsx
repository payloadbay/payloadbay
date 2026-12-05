"use client";

import { use, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button, ScrollShadow, TextField, Label, Input, Chip, Select, ListBox } from "@heroui/react";

import { useDashboard } from "@components/shell/dashboard-context";
import { CodeEditor } from "@components/code-editor";
import { SecretBindings } from "@components/secret-bindings";
import { Page } from "@components/ui/page-header";
import { PageSection } from "@components/ui/page-section";
import { ErrorState, LoadingState } from "@components/ui/page-state";
import { useUnsavedChanges } from "@components/unsaved-changes";
import { IconGitFork } from "@tabler/icons-react";
import type { CompilationDiagnostic } from "@contracts/compilation";
import { api, ApiFailure } from "@lib/api-client";
import { useFeedbackToast } from "@lib/feedback";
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

export default function NotificationModulePage({ params }: { params: Promise<{ channelId: string }> }) {
	const { channelId } = use(params);

	const query = useSearchParams();
	const router = useRouter();
	const { me } = useDashboard();

	const [channel, setChannel] = useState<Channel | null>(null);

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
	const [error, setError] = useState("");
	const [attempt, setAttempt] = useState(0);
	const [notice, setNotice] = useState("");
	const [diagnostics, setDiagnostics] = useState<CompilationDiagnostic[]>([]);
	const [preview, setPreview] = useState<Preview | null>(null);
	const [forking, setForking] = useState(false);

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
	const readOnly = channel?.builtin && !forking;
	const canPublish = me.permissions.includes("code.publish") && me.permissions.includes("code.edit");

	const { dialog: unsavedDialog } = useUnsavedChanges(!loading && dirty);

	// A failed first load is explained inline with a retry; the toast covers later action failures.
	useFeedbackToast(source ? error : "", notice);

	const receive = useCallback((data: Channel) => {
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
					if (active) setError(cause.message);
				},
			)
			.finally(() => {
				if (active) setLoading(false);
			});

		return () => {
			active = false;
		};
	}, [channelId, receive, attempt]);

	async function act(task: () => Promise<void>) {
		setBusy(true);
		setError("");
		setNotice("");
		setDiagnostics([]);
		try {
			await task();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Module operation failed");
			if (cause instanceof ApiFailure) setDiagnostics(cause.diagnostics ?? []);
		} finally {
			setBusy(false);
		}
	}

	async function publish() {
		await act(async () => {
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
			setNotice("Published v" + saved.activeVersion + ". Queued messages keep their pinned version.");
		});
	}

	if (loading) return <LoadingState label='Loading notification module…' />;
	if (error && !source)
		return (
			<ErrorState
				size='page'
				title='Module unavailable'
				description={error}
				retryLabel='Retry loading module'
				onRetry={() => {
					setError("");
					setLoading(true);
					setAttempt((value) => value + 1);
				}}
			/>
		);

	return (
		<Page title={channelId === "new" ? "Create notification module" : name} description='Customize how this alert is delivered. Recipients and sending credentials are managed by the installation.'>
			{unsavedDialog}
			<div className='flex flex-wrap items-center gap-3'>
				{channel?.builtin && <Chip>{forking ? "Fork draft" : "Built-in template"}</Chip>}
				{channel && !channel.builtin && !forking && (
					<Button
						variant='secondary'
						isDisabled={busy}
						onPress={() =>
							void act(async () => {
								await api("/notification-channels/" + channel.id, { method: "PATCH", json: { expectedVersion: channel.version, enabled: !channel.enabled } });
								receive(await api("/notification-channels/" + channel.id));
							})
						}
					>
						{channel.enabled ? "Pause module" : "Enable module"}
					</Button>
				)}
			</div>
			<TextField value={name} onChange={setName} isReadOnly={Boolean(readOnly)} maxLength={100}>
				<Label>Module name</Label>
				<Input variant='secondary' />
			</TextField>
			{channel && !channel.builtin && !forking && (
				<Select variant='secondary' aria-label='Module version' value={channel.selectedRevisionId ?? ""} isDisabled={busy || dirty} onChange={(key) => void act(async () => receive(await api("/notification-channels/" + channel.id + "?revisionId=" + String(key ?? ""))))}>
					<Label>Version</Label>
					<Select.Trigger>
						<Select.Value />
						<Select.Indicator />
					</Select.Trigger>
					<Select.Popover>
						<ListBox>
							{channel.revisions.map((revision, index) => (
								<ListBox.Item key={revision.id} id={revision.id}>
									v{revision.version}
									{revision.id === channel.activeRevisionId ? " / Active" : ""}
									{index === 0 ? " / Latest" : ""}
									<ListBox.ItemIndicator />
								</ListBox.Item>
							))}
						</ListBox>
					</Select.Popover>
				</Select>
			)}
			{channel && !channel.builtin && channel.selectedRevisionId !== channel.activeRevisionId && !forking && canPublish && (
				<Button
					variant='secondary'
					isDisabled={busy || dirty}
					onPress={() =>
						void act(async () => {
							await api("/notification-channels/" + channel.id, { method: "PATCH", json: { expectedVersion: channel.version, activeRevisionId: channel.selectedRevisionId } });
							receive(await api("/notification-channels/" + channel.id));
						})
					}
				>
					Use selected version
				</Button>
			)}
			<PageSection title='Script'>
				<CodeEditor
					label='Notification module source'
					diagnostics={diagnostics}
					value={source}
					onChange={(next) => {
						setSource(next);
						setDiagnostics([]);
					}}
					readOnly={Boolean(readOnly) || !canPublish}
					helperScope={scope}
					onSave={() => {
						if (!readOnly && canPublish) void publish();
					}}
				/>
			</PageSection>
			{!readOnly && <SecretBindings scope={scope} bindings={secretBindings} onChange={setSecretBindings} canUse={me.permissions.includes("secrets.use")} canManage={me.permissions.includes("secrets.manage")} disabled={busy || !canPublish} />}
			<div className='flex flex-wrap justify-center gap-3 sm:justify-start'>
				{channel && canPublish && !forking && (
					<Button
						variant='secondary'
						isIconOnly
						aria-label='Fork module'
						onPress={() => {
							setForking(true);
							setName(channel.name + " copy");
						}}
					>
						<IconGitFork size={18} />
					</Button>
				)}
				{!readOnly && canPublish && (
					<Button isDisabled={busy || !name.trim()} onPress={() => void publish()}>
						Publish version
					</Button>
				)}
				<Button
					variant='secondary'
					isDisabled={busy || !me.permissions.includes("code.test")}
					onPress={() =>
						void act(async () =>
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
						)
					}
				>
					Preview output
				</Button>
				{channel && !forking && (
					<Button
						variant='secondary'
						isDisabled={busy || dirty || !me.permissions.includes("code.test.effects")}
						onPress={() =>
							void act(async () => {
								const queued = await api<{ recipient: string }>("/notification-channels/" + channel.id + "/test", { method: "POST" });
								setNotice("Queued a real test for " + queued.recipient + ". HTTP modules may contact their configured endpoint.");
							})
						}
					>
						Send published test
					</Button>
				)}
			</div>
			<p className='text-muted text-sm'>Preview output does not send a notification. Send published test delivers to your configured recipient.</p>
			{preview && (
				<PageSection card title={"Test result: " + preview.decision.kind}>
					<div className='flex flex-col gap-4'>
						{preview.email && <iframe title='Notification email preview' sandbox='' className='h-[560px] w-full rounded-lg border border-border' srcDoc={"<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:;\">" + preview.email.html} />}
						<ScrollShadow className='max-h-64'>
							<pre className='whitespace-pre-wrap text-sm'>{preview.logs.length ? preview.logs.map((log) => log.level + ": " + log.message).join("\n") : "No script logs."}</pre>
						</ScrollShadow>
					</div>
				</PageSection>
			)}
		</Page>
	);
}
