"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Modal, TextField, Label, Input, Form, FieldError } from "@heroui/react";
import { IconMail, IconPlayerPause, IconPlayerPlay, IconPencil, IconPlus, IconWebhook, IconEye } from "@tabler/icons-react";
import { DialogFooter } from "@components/ui/dialog-form";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState, NoAccessState } from "@components/ui/page-state";
import { ResourceTable } from "@components/ui/resource-table";
import { RowMenu, type RowMenuItem } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import { OptionCards } from "@components/ui/option-cards";
import { api } from "@lib/api-client";
import { useApiResource } from "@lib/use-api-resource";
import { RefreshHint } from "@components/ui/refresh-hint";
import { notify } from "@lib/feedback";
import type { ChannelSummary } from "@domain/notification-channels";

const origin = (channel: ChannelSummary) => (channel.builtin ? "Built-in template" : channel.originKey ? `Forked from ${channel.originKey === "smtp" ? "Email" : "a module"}` : "Custom");

/** Active / Paused for things that can be switched off. */
function OnOffChip({ active }: { active: boolean }) {
	return active ? <StatusChip domain='toggle' status='active' dot /> : <StatusChip domain='toggle' status='paused' dot />;
}

export default function NotificationChannelsPage() {
	const { me } = useDashboard();
	const router = useRouter();

	const { data, error, isLoading, isRefreshing, refresh, mutate } = useApiResource<ChannelSummary[]>("/notification-channels");

	const channels = data ?? [];

	const [creating, setCreating] = useState(false);
	const [name, setName] = useState("");
	const [nameError, setNameError] = useState("");
	const [kind, setKind] = useState("email");
	const [toggling, setToggling] = useState<string | null>(null);

	const canRead = me.permissions.includes("code.read");
	const canCreate = me.permissions.includes("code.publish") && me.permissions.includes("code.edit");

	async function setEnabled(channel: ChannelSummary, enabled: boolean, undoable = true) {
		setToggling(channel.id);
		try {
			const current = await api<ChannelSummary>("/notification-channels/" + channel.id);
			await api("/notification-channels/" + channel.id, { method: "PATCH", json: { expectedVersion: current.version, enabled } });
			const updated = await api<ChannelSummary>("/notification-channels/" + channel.id);
			mutate((previous = []) => previous.map((item) => (item.id === channel.id ? { ...item, enabled: updated.enabled, version: updated.version } : item)));
			if (undoable) notify.done(`${channel.name} ${enabled ? "resumed" : "paused"}`, { undo: () => void setEnabled(channel, !enabled, false) });
		} catch (cause) {
			notify.failed(`Couldn't ${enabled ? "resume" : "pause"} ${channel.name}`, { description: cause instanceof Error ? cause.message : undefined, retry: () => void setEnabled(channel, enabled, undoable) });
		} finally {
			setToggling(null);
		}
	}

	function openEditor() {
		if (!name.trim()) {
			setNameError("Enter a module name.");

			return;
		}

		router.push("/admin/notification-channels/new?kind=" + kind + "&name=" + encodeURIComponent(name.trim()));
	}

	if (!me.permissions.includes("settings.manage"))
		return (
			<Page title='Notification modules'>
				<NoAccessState title='Notification modules are restricted' description='Ask an instance owner for permission to manage instance settings.' />
			</Page>
		);

	const menuItems = (channel: ChannelSummary): RowMenuItem[] => [
		{
			id: "open",
			label: channel.builtin ? "View and fork" : "Edit",
			icon: channel.builtin ? <IconEye /> : <IconPencil />,
			href: "/admin/notification-channels/" + channel.id,
			isDisabled: !canRead,
			description: canRead ? undefined : "Needs code access",
		},
		...(channel.builtin
			? []
			: [
					{
						id: "toggle",
						label: channel.enabled ? "Pause" : "Resume",
						icon: channel.enabled ? <IconPlayerPause /> : <IconPlayerPlay />,
						isDisabled: toggling !== null,
						onAction: () => void setEnabled(channel, !channel.enabled),
					},
				]),
	];

	return (
		<Page
			title='Notification modules'
			meta={<RefreshHint isRefreshing={isRefreshing} />}
			actions={
				canCreate && (
					<Button onPress={() => setCreating(true)}>
						<IconPlus size={18} aria-hidden='true' />
						New module
					</Button>
				)
			}
		>
			{error && !data ? (
				<ErrorState title='Notification modules are unavailable.' description={error.message} onRetry={() => void refresh()} />
			) : (
				<ResourceTable<ChannelSummary>
					label='Notification modules'
					isLoading={isLoading}
					rows={channels}
					getId={(channel) => channel.id}
					getHref={canRead ? (channel) => "/admin/notification-channels/" + channel.id : undefined}
					columns={[
						{
							id: "module",
							label: "Module",
							render: (channel) => (
								<span className='flex min-w-0 items-center gap-3'>
									<span className='bg-surface-secondary text-muted flex size-8 shrink-0 items-center justify-center rounded-lg [&>svg]:size-4' aria-hidden='true'>
										{channel.kind === "email" ? <IconMail /> : <IconWebhook />}
									</span>
									<span className='flex min-w-0 flex-col'>
										<span className='truncate font-medium'>{channel.name}</span>
										<span className='text-muted truncate text-xs'>{origin(channel)}</span>
									</span>
								</span>
							),
						},
						{
							id: "transport",
							label: "Transport",
							width: 150,
							render: (channel) => (channel.kind === "email" ? "Email" : "HTTP"),
						},
						{
							id: "version",
							label: "Version",
							width: 150,
							optional: true,
							render: (channel) => (channel.builtin ? <span className='text-muted'>Built-in</span> : <span className='tabular-nums'>v{channel.activeVersion}</span>),
						},
						{
							id: "status",
							label: "Status",
							width: 130,
							render: (channel) => <OnOffChip active={channel.enabled} />,
						},
					]}
					renderMenu={(channel) => <RowMenu label={"Actions for " + channel.name} items={menuItems(channel)} />}
					mobile={(channel) => ({
						title: channel.name,
						meta: <OnOffChip active={channel.enabled} />,
						detail: `${channel.kind === "email" ? "Email" : "HTTP"} · ${channel.builtin ? "Built-in" : `v${channel.activeVersion}`} · ${origin(channel)}`,
						leading: channel.kind === "email" ? <IconMail size={20} aria-hidden='true' className='text-muted' /> : <IconWebhook size={20} aria-hidden='true' className='text-muted' />,
					})}
					empty={<EmptyState title='No notification modules yet' description='Add a module to send alerts by email or HTTP.' />}
				/>
			)}

			<Modal.Backdrop
				isOpen={creating}
				onOpenChange={(open) => {
					setCreating(open);
					if (!open) setNameError("");
				}}
			>
				<Modal.Container placement='auto'>
					<Modal.Dialog className='w-full sm:max-w-lg'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>New module</Modal.Heading>
						</Modal.Header>
						<Form
							onSubmit={(event) => {
								event.preventDefault();
								openEditor();
							}}
						>
							<Modal.Body className='flex flex-col gap-4'>
								<TextField
									value={name}
									onChange={(value) => {
										setName(value);
										setNameError("");
									}}
									maxLength={100}
									isInvalid={Boolean(nameError)}
								>
									<Label>Module name</Label>
									<Input variant='secondary' />
									<FieldError>{nameError}</FieldError>
								</TextField>
								<OptionCards
									label='Transport'
									value={kind}
									onChange={setKind}
									options={[
										{
											id: "email",
											title: "Email",
											description: "Email content",
											icon: <IconMail />,
										},
										{
											id: "webhook",
											title: "HTTP",
											description: "Custom HTTP delivery",
											icon: <IconWebhook />,
										},
									]}
								/>
							</Modal.Body>
							<DialogFooter submit submitLabel='Open editor' onCancel={() => setCreating(false)} />
						</Form>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Page>
	);
}
