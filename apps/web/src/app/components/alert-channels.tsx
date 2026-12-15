"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button, Description, FieldError, Form, Label, Modal, Spinner, TextField } from "@heroui/react";
import { IconBrandDiscord, IconBrandSlack, IconBrandTeams, IconPlus, IconWebhook } from "@tabler/icons-react";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { DialogFooter } from "@components/ui/dialog-form";
import { OptionCards } from "@components/ui/option-cards";
import { PageSection } from "@components/ui/page-section";
import { EmptyState, ErrorState } from "@components/ui/page-state";
import { PlainInput } from "@components/ui/plain-input";
import { ResourceTable } from "@components/ui/resource-table";
import { RowMenu, type RowMenuItem } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import { InheritedHeading, ScopeName } from "@components/scoped-settings";
import { alertPresetLabels, alertPresets, alertUrlProblem, type AlertChannel, type AlertChannelRule, type AlertPreset } from "@contracts/alert-channels";
import type { AlertTestResult } from "@contracts/notifications";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { pluralize, ruleSentence } from "@lib/format";
import type { ApiResource } from "@lib/use-api-resource";

type PresetIconProps = { preset: AlertPreset };

const icons = {
	slack: IconBrandSlack,
	discord: IconBrandDiscord,
	teams: IconBrandTeams,
	webhook: IconWebhook,
};

export function PresetIcon({ preset }: PresetIconProps) {
	const Icon = icons[preset];

	return <Icon size={16} aria-hidden='true' className='text-muted shrink-0' />;
}

/** Where to get the URL, under the field. */
const urlHints: Record<AlertPreset, string> = {
	slack: "In your Slack app, open Incoming Webhooks and add one for the channel.",
	discord: "In the channel settings, open Integrations and copy a webhook URL.",
	teams: "In Teams, open Workflows and create a webhook for the channel.",
	webhook: "Gets a POST request with JSON for every alert.",
};

const placeholders: Record<AlertPreset, string> = {
	slack: "https://hooks.slack.com/services/…",
	discord: "https://discord.com/api/webhooks/…",
	teams: "https://…",
	webhook: "https://example.com/alerts",
};

function reason(cause: unknown) {
	return cause instanceof Error ? cause.message : "Try again.";
}

type DialogShellProps = { title: string; onClose: () => void; children: ReactNode };

function DialogShell({ title, onClose, children }: DialogShellProps) {
	return (
		<Modal
			isOpen
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size='lg'>
					<Modal.Dialog className='flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading className='break-words'>{title}</Modal.Heading>
						</Modal.Header>
						{children}
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

type ChannelDialogProps = {
	/** Adds to this scope, such as `/projects/<id>`. */
	address: string;
	/** Changes this channel instead of adding one. */
	change?: { channel: AlertChannel; field: "name" | "url" };
	onClose: () => void;
	onSaved: (channel: AlertChannel) => void;
};

/** Adds a channel, renames one or replaces its URL. The stored URL is never shown again, so replacing starts empty. */
export function AlertChannelDialog({ address, change, onClose, onSaved }: ChannelDialogProps) {
	const [preset, setPreset] = useState<AlertPreset>(change?.channel.preset ?? "slack");
	const [name, setName] = useState(change?.channel.name ?? alertPresetLabels.slack);
	const [named, setNamed] = useState(false);
	const [url, setUrl] = useState("");
	const [errors, setErrors] = useState<{ name?: string; url?: string }>({});
	const [busy, setBusy] = useState(false);

	const withName = change?.field !== "url";
	const withUrl = change?.field !== "name";
	const title = !change ? "Add channel" : change.field === "name" ? "Rename channel" : `Replace the URL of ${change.channel.name}`;
	const failure = !change ? "Couldn't add the channel" : change.field === "name" ? "Couldn't rename the channel" : "Couldn't replace the URL";

	function choose(next: AlertPreset) {
		setPreset(next);
		if (!named) setName(alertPresetLabels[next]);
		setErrors({});
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy) return;
		const found = {
			name: withName && !name.trim() ? "Enter a name." : undefined,
			url: withUrl ? (url.trim() ? (alertUrlProblem(preset, url) ?? undefined) : "Paste a webhook URL.") : undefined,
		};
		setErrors(found);
		if (found.name || found.url) return;

		setBusy(true);
		try {
			const saved = change ? await api<AlertChannel>("/alert-channels/" + change.channel.id, { method: "PATCH", json: withName ? { name } : { url } }) : await api<AlertChannel>(address + "/alert-channels", { method: "POST", json: { preset, name, url } });
			onSaved(saved);
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "name_conflict") setErrors({ name: cause.message });
			else if (cause instanceof ApiFailure && cause.code === "invalid_target") setErrors({ url: cause.message });
			else notify.failed(failure, { description: reason(cause) });
		} finally {
			setBusy(false);
		}
	}

	return (
		<DialogShell title={title} onClose={() => !busy && onClose()}>
			<Modal.Body className='min-h-0 overflow-y-auto'>
				<Form id='alert-channel' autoComplete='off' validationBehavior='aria' onSubmit={(event) => void submit(event)} className='flex flex-col gap-4'>
					{!change && <OptionCards label='Service' value={preset} onChange={(next) => choose(next as AlertPreset)} options={alertPresets.map((id) => ({ id, title: alertPresetLabels[id], icon: <PresetIcon preset={id} /> }))} />}
					{withName && (
						<TextField
							value={name}
							maxLength={100}
							isInvalid={Boolean(errors.name)}
							onChange={(next) => {
								setName(next);
								setNamed(true);
								setErrors((current) => ({ ...current, name: undefined }));
							}}
						>
							<Label>Name</Label>
							<PlainInput />
							<FieldError>{errors.name}</FieldError>
						</TextField>
					)}
					{withUrl && (
						<TextField
							value={url}
							isInvalid={Boolean(errors.url)}
							onChange={(next) => {
								setUrl(next);
								setErrors((current) => ({ ...current, url: undefined }));
							}}
						>
							<Label>Webhook URL</Label>
							<PlainInput mono inputMode='url' placeholder={placeholders[preset]} />
							{errors.url ? <FieldError>{errors.url}</FieldError> : <Description>{urlHints[preset]}</Description>}
						</TextField>
					)}
				</Form>
			</Modal.Body>
			<DialogFooter form='alert-channel' busy={busy} submitLabel={!change ? "Add channel" : change.field === "name" ? "Rename channel" : "Replace URL"} onCancel={onClose} />
		</DialogShell>
	);
}

type TestResultsProps = { results: AlertTestResult[] };

/** One line per channel: what happened and, when it failed, why. */
function TestResults({ results }: TestResultsProps) {
	return (
		<ul aria-label='Test results' className='flex min-w-0 flex-col gap-2'>
			{results.map((result) => (
				<li key={result.channel} className='bg-surface-secondary flex min-w-0 flex-col gap-1 rounded-2xl px-3 py-2 text-sm'>
					<span className='flex min-w-0 items-center gap-2'>
						<span className='min-w-0 flex-1 truncate font-medium'>{result.name}</span>
						<StatusChip domain='alertTest' status={result.status} />
					</span>
					{result.message && <span className='text-muted text-xs break-words'>{result.message}</span>}
				</li>
			))}
		</ul>
	);
}

type TestOutcomeProps = { results: AlertTestResult[] | null; error: string };

/** The latest results and, when the sample could not go out at all, why. */
export function TestOutcome({ results, error }: TestOutcomeProps) {
	const outcome = useRef<HTMLDivElement>(null);

	// The results can land below the visible part of a scrolling dialog, which looks as if nothing happened.
	useEffect(() => {
		if (results || error) outcome.current?.scrollIntoView({ block: "nearest" });
	}, [results, error]);

	return (
		<div ref={outcome} aria-live='polite' className='flex min-w-0 flex-col gap-2'>
			{error && <p className='text-danger text-sm'>{error}</p>}
			{results && <TestResults results={results} />}
		</div>
	);
}

export type RuleTest = {
	ruleId?: string;
	endpointId: string | null;
	count: number;
	windowSeconds: number;
	severity: "info" | "warning" | "critical";
	channels: string[];
	alertChannelIds: string[];
};

/** Sends the sample and keeps the latest results; a failed request keeps the earlier ones and says why next to them. */
export function useRuleTest(address: string) {
	const [testing, setTesting] = useState(false);
	const [results, setResults] = useState<AlertTestResult[] | null>(null);
	const [error, setError] = useState("");

	async function send(test: RuleTest) {
		setTesting(true);
		setError("");
		try {
			setResults((await api<{ results: AlertTestResult[] }>(address + "/notification-rules/test", { method: "POST", json: test })).results);
		} catch (cause) {
			setError(`Couldn't send the test alert. ${reason(cause)}`);
		} finally {
			setTesting(false);
		}
	}

	return {
		testing,
		results,
		send,
		error,
		clear: () => {
			setResults(null);
			setError("");
		},
	};
}

type RuleTestDialogProps = {
	address: string;
	test: RuleTest;
	/** The channels the sample goes to, by name. */
	names: string[];
	onClose: () => void;
};

/** Test alert from the rule list: names the channels first, then shows what happened to each. */
export function RuleTestDialog({ address, test, names, onClose }: RuleTestDialogProps) {
	const { testing, results, error, send } = useRuleTest(address);

	return (
		<DialogShell title='Send test alert' onClose={() => !testing && onClose()}>
			<Modal.Body className='flex min-h-0 flex-col gap-3 overflow-y-auto'>
				<p className='text-sm'>Sends a sample marked as a test to {new Intl.ListFormat("en", { type: "conjunction" }).format(names)}. It doesn&apos;t count as a failure.</p>
				<TestOutcome results={results} error={error} />
			</Modal.Body>
			<DialogFooter submitLabel={results ? "Send again" : "Send test alert"} busy={testing} cancelLabel={results ? "Close" : "Cancel"} onCancel={onClose} onSubmit={() => void send(test)} />
		</DialogShell>
	);
}

function usedBy(rules: AlertChannelRule[]) {
	return rules.length ? pluralize(rules.length, "rule") : "Not used yet";
}

type RemoveChannelDialogProps = { channel: AlertChannel; onClose: () => void; onRemoved: () => void };

function RemoveChannelDialog({ channel, onClose, onRemoved }: RemoveChannelDialogProps) {
	const { rules } = channel;

	async function remove() {
		try {
			await api("/alert-channels/" + channel.id, { method: "DELETE" });
			onRemoved();
		} catch (cause) {
			notify.failed("Couldn't remove the channel", { description: reason(cause) });
			throw cause;
		}
	}

	return (
		<ConfirmDialog isOpen onClose={onClose} title={`Remove ${channel.name}?`} confirmLabel='Remove channel' onConfirm={remove}>
			{rules.length === 0 ? (
				<p>No rule uses this channel. You need the webhook URL to add it again.</p>
			) : (
				<div className='flex min-w-0 flex-col gap-2'>
					<p>{rules.length === 1 ? "This rule stops posting here:" : `These ${rules.length} rules stop posting here:`}</p>
					<ul aria-label='Rules that use this channel' className='text-foreground max-h-40 list-disc overflow-y-auto pl-5'>
						{rules.map((rule) => (
							<li key={rule.id} className='break-words'>
								{ruleSentence(rule)} in {rule.scopeName}
							</li>
						))}
					</ul>
					<p>{rules.length === 1 ? "It stays on and still alerts the inbox and its other channels." : "They stay on and still alert the inbox and their other channels."}</p>
				</div>
			)}
		</ConfirmDialog>
	);
}

type AlertChannelsProps = {
	address: string;
	scopeType: "project" | "workspace";
	scopeName: string;
	workspace?: { id: string; name: string };
	canManage: boolean;
	list: ApiResource<AlertChannel[]>;
	/** Called after a change, so the rules that use the channels refresh as well. */
	onChanged: () => void;
};

/** The channels of a project or workspace: add, rename, replace the URL, test and remove. */
export function AlertChannels({ address, scopeType, scopeName, workspace, canManage, list, onChanged }: AlertChannelsProps) {
	const [dialog, setDialog] = useState<{ kind: "add" } | { kind: "name" | "url" | "remove"; channel: AlertChannel } | null>(null);
	const [testing, setTesting] = useState<string | null>(null);

	const channels = list.data ?? [];
	const own = channels.filter((channel) => channel.scope.type === scopeType);
	const inherited = channels.filter((channel) => channel.scope.type !== scopeType);

	async function test(channel: AlertChannel) {
		setTesting(channel.id);
		try {
			const result = await api<AlertTestResult>(`/alert-channels/${channel.id}/test`, { method: "POST" });
			if (result.status === "sent") notify.done(`Test alert sent to ${channel.name}`);
			else notify.failed(`Couldn't send to ${channel.name}`, { description: result.message ?? undefined, retry: () => void test(channel) });
		} catch (cause) {
			notify.failed("Couldn't send the test alert", { description: reason(cause) });
		} finally {
			setTesting(null);
		}
	}

	const menu = (channel: AlertChannel): RowMenuItem[] => [
		{
			id: "test",
			label: "Send test alert",
			isDisabled: testing !== null,
			onAction: () => void test(channel),
		},
		{ id: "rename", label: "Rename", onAction: () => setDialog({ kind: "name", channel }) },
		{ id: "url", label: "Replace URL", onAction: () => setDialog({ kind: "url", channel }) },
		{
			id: "remove",
			label: "Remove channel",
			danger: true,
			onAction: () => setDialog({ kind: "remove", channel }),
		},
	];

	const table = (label: string, rows: AlertChannel[]) => (
		<ResourceTable
			label={label}
			rows={rows}
			getId={(channel) => channel.id}
			columns={[
				{
					id: "name",
					label: "Channel",
					render: (channel) => (
						<span className='flex min-w-0 items-center gap-2'>
							{testing === channel.id ? <Spinner size='sm' aria-label='Sending a test alert' /> : <PresetIcon preset={channel.preset} />}
							<span className='flex min-w-0 flex-col'>
								<span className='truncate font-medium'>{channel.name}</span>
								<span className='text-muted truncate text-xs'>{[alertPresetLabels[channel.preset], channel.host].filter(Boolean).join(" · ")}</span>
							</span>
						</span>
					),
				},
				{
					id: "used",
					label: "Used by",
					width: 140,
					render: (channel) => <span className='text-muted text-sm'>{channel.canManage ? usedBy(channel.rules) : "From the workspace"}</span>,
				},
			]}
			renderMenu={rows.some((channel) => channel.canManage) ? (channel) => <RowMenu label={`Actions for ${channel.name}`} items={menu(channel)} /> : undefined}
			mobile={(channel) => ({ title: channel.name, leading: <PresetIcon preset={channel.preset} />, detail: [alertPresetLabels[channel.preset], channel.canManage ? usedBy(channel.rules) : ""].filter(Boolean).join(" · ") })}
		/>
	);

	const saved = () => {
		setDialog(null);
		onChanged();
	};

	const add = (
		<Button variant='secondary' onPress={() => setDialog({ kind: "add" })}>
			<IconPlus size={18} aria-hidden='true' />
			Add channel
		</Button>
	);

	return (
		<PageSection id='channels' title='Channels' description={`Where rules in ${scopeName} can post alerts`} actions={canManage && list.data ? add : undefined}>
			{!list.data && list.error ? (
				<ErrorState title='Channels are unavailable.' description={list.error.message} retryLabel='Retry loading channels' onRetry={() => void list.refresh()} />
			) : channels.length === 0 ? (
				<EmptyState title='No channels yet' description={canManage ? "Paste a Slack, Discord, Microsoft Teams or webhook URL to post alerts there." : `Owners and admins of ${scopeName} can add one.`} />
			) : (
				<div className='flex min-w-0 flex-col gap-6'>
					{inherited.length > 0 && workspace && (
						<div className='flex min-w-0 flex-col gap-2'>
							<InheritedHeading type='workspace' name={workspace.name} href={inherited.some((channel) => channel.canManage) ? `/workspaces/${workspace.id}/notifications#channels` : undefined} label={`Open channels of ${workspace.name}`} />
							{table(`Channels from ${workspace.name}`, inherited)}
						</div>
					)}
					{own.length > 0 && (
						<div className='flex min-w-0 flex-col gap-2'>
							{inherited.length > 0 && <ScopeName type={scopeType} name={scopeName} className='px-1 text-sm font-medium' />}
							{table("Channels", own)}
						</div>
					)}
				</div>
			)}

			{dialog && dialog.kind !== "remove" && <AlertChannelDialog address={address} change={dialog.kind === "add" ? undefined : { channel: dialog.channel, field: dialog.kind }} onClose={() => setDialog(null)} onSaved={saved} />}
			{dialog?.kind === "remove" && <RemoveChannelDialog channel={dialog.channel} onClose={() => setDialog(null)} onRemoved={saved} />}
		</PageSection>
	);
}
