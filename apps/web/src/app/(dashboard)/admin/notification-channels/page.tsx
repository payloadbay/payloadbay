"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Table, Chip, Modal, TextField, Label, Input, Form, Select, ListBox } from "@heroui/react";

import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { ErrorState, LoadingState, NoAccessState } from "@components/ui/page-state";
import { api } from "@lib/api-client";
import { IconPencil } from "@tabler/icons-react";
import type { ChannelSummary } from "@domain/notification-channels";

export default function NotificationChannelsPage() {
	const { me } = useDashboard();
	const router = useRouter();

	const [channels, setChannels] = useState<ChannelSummary[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [attempt, setAttempt] = useState(0);
	const [creating, setCreating] = useState(false);
	const [name, setName] = useState("");
	const [kind, setKind] = useState("email");

	useEffect(() => {
		let active = true;
		api<ChannelSummary[]>("/notification-channels")
			.then(
				(rows) => {
					if (active) setChannels(rows);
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
	}, [attempt]);

	if (!me.permissions.includes("settings.manage"))
		return (
			<Page title='Notification modules'>
				<NoAccessState title='Notification modules are restricted' description='Instance settings permission is required.' />
			</Page>
		);

	return (
		<Page title='Notification modules' description='Customize how alerts are delivered with email or HTTP modules.' actions={me.permissions.includes("code.publish") && me.permissions.includes("code.edit") && <Button onPress={() => setCreating(true)}>Create module</Button>}>
			{loading ? (
				<LoadingState label='Loading notification modules…' />
			) : error ? (
				<ErrorState
					title='Notification modules are unavailable.'
					description={error}
					onRetry={() => {
						setError("");
						setLoading(true);
						setAttempt((value) => value + 1);
					}}
				/>
			) : (
				<Table>
					<Table.ScrollContainer>
						<Table.Content aria-label='Notification modules'>
							<Table.Header>
								<Table.Column isRowHeader>Module</Table.Column>
								<Table.Column>Transport</Table.Column>
								<Table.Column>Status</Table.Column>
								<Table.Column className='text-right'>Actions</Table.Column>
							</Table.Header>
							<Table.Body>
								{channels.map((channel) => (
									<Table.Row key={channel.id} id={channel.id}>
										<Table.Cell>
											<span className='font-medium'>{channel.name}</span>
											<p className='text-muted text-xs'>{channel.builtin ? "Built-in template" : `v${channel.activeVersion} / ${channel.originKey ? "Fork" : "Custom"}`}</p>
										</Table.Cell>
										<Table.Cell>{channel.kind === "email" ? "Email" : "Custom HTTP"}</Table.Cell>
										<Table.Cell>
											<Chip size='sm' color={channel.enabled ? "success" : "default"}>
												{channel.enabled ? "Enabled" : "Paused"}
											</Chip>
										</Table.Cell>
										<Table.Cell className='text-right [&>div]:justify-end'>
											<Link aria-disabled={!me.permissions.includes("code.read")} className='button button--ghost button--icon-only' aria-label={channel.builtin ? "View and fork" : "Edit module"} href={"/admin/notification-channels/" + channel.id}>
												<IconPencil size={18} aria-hidden='true' />
											</Link>
										</Table.Cell>
									</Table.Row>
								))}
							</Table.Body>
						</Table.Content>
					</Table.ScrollContainer>
				</Table>
			)}
			<Modal isOpen={creating} onOpenChange={setCreating}>
				<Modal.Backdrop>
					<Modal.Container>
						<Modal.Dialog className='max-h-[90dvh] w-[calc(100vw-2rem)] max-w-lg overflow-y-auto'>
							<Modal.CloseTrigger />
							<Modal.Header>
								<Modal.Heading>Create notification module</Modal.Heading>
							</Modal.Header>
							<Form
								onSubmit={(event) => {
									event.preventDefault();
									router.push("/admin/notification-channels/new?kind=" + kind + "&name=" + encodeURIComponent(name));
								}}
							>
								<Modal.Body className='flex flex-col gap-4'>
									<TextField isRequired value={name} onChange={setName} maxLength={100}>
										<Label>Module name</Label>
										<Input variant='secondary' />
									</TextField>
									<Select variant='secondary' aria-label='Transport' value={kind} onChange={(key) => setKind(String(key ?? ""))}>
										<Label>Transport</Label>
										<Select.Trigger>
											<Select.Value />
											<Select.Indicator />
										</Select.Trigger>
										<Select.Popover>
											<ListBox>
												<ListBox.Item id='email'>
													Email content
													<ListBox.ItemIndicator />
												</ListBox.Item>
												<ListBox.Item id='webhook'>
													Custom HTTP delivery
													<ListBox.ItemIndicator />
												</ListBox.Item>
											</ListBox>
										</Select.Popover>
									</Select>
								</Modal.Body>
								<Modal.Footer>
									<Button variant='secondary' onPress={() => setCreating(false)}>
										Cancel
									</Button>
									<Button type='submit'>Open editor</Button>
								</Modal.Footer>
							</Form>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>
		</Page>
	);
}
