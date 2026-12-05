"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertDialog, Button, Checkbox, Chip, FieldError, Form, Input, Label, Table, TextField, Modal, Select, ListBox } from "@heroui/react";
import { IconKey, IconKeyOff } from "@tabler/icons-react";

import { useDashboard } from "@components/shell/dashboard-context";
import { LoadingState } from "@components/ui/page-state";
import { ResourceEmptyState } from "@components/ui/resource-empty-state";
import { api } from "@lib/api-client";
import { useFeedbackToast } from "@lib/feedback";
import { permissions as allPermissions, type Permission } from "@contracts/permissions";

type KeyMetadata = {
	id: string;
	name: string;
	permissions: Permission[];
	workspace_ids: string[] | null;
	expires_at: string;
	revoked_at: string | null;
};

/** The same credential workflow serves personal and organization settings. */
export function ApiKeyManager({ organizationId, workspaceId, projectId }: { organizationId?: string; workspaceId?: string; projectId?: string }) {
	const { me, organizations, workspaces, projects } = useDashboard();

	const context = projectId ? projects.find((item) => item.id === projectId) : workspaceId ? workspaces.find((item) => item.id === workspaceId) : organizationId ? organizations.find((item) => item.id === organizationId) : null;
	const type = projectId ? "project" : workspaceId ? "workspace" : organizationId ? "organization" : "personal";

	const scope = useMemo(
		() =>
			type === "personal"
				? {
						type,
						id: me.instanceId,
						name: "Your account",
						permissions: [...allPermissions],
					}
				: context?.permissions.includes("tokens.manage")
					? {
							type,
							id: context.id,
							name: context.name,
							permissions: context.permissions,
						}
					: undefined,
		[type, me.instanceId, context],
	);

	const [loaded, setLoaded] = useState<{ key: string; items: (KeyMetadata & { expired: boolean })[] } | null>(null);
	const [failedRequest, setFailedRequest] = useState("");
	const [refresh, setRefresh] = useState(0);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [dialog, setDialog] = useState<"create" | "secret" | null>(null);
	const [name, setName] = useState("");
	const [days, setDays] = useState("30");
	const [selected, setSelected] = useState<Permission[]>([]);
	const [preset, setPreset] = useState("full");
	const [secret, setSecret] = useState("");
	const [busy, setBusy] = useState(false);
	const [revoking, setRevoking] = useState<KeyMetadata | null>(null);

	const scopeKey = scope ? `${scope.type}:${scope.id}` : "";
	const requestKey = `${scopeKey}:${refresh}`;
	const keys = loaded?.key === requestKey ? loaded.items : null;

	useFeedbackToast(error, notice, { error: "API key action failed", success: "API keys" });

	useEffect(() => {
		if (!scopeKey) return;
		let active = true;
		const [scopeType, scopeId] = scopeKey.split(":");
		api<KeyMetadata[]>(`/tokens?${new URLSearchParams({ scopeType, scopeId })}`)
			.then((result) => {
				if (active) {
					setLoaded({ key: requestKey, items: result.map((item) => ({ ...item, expired: new Date(item.expires_at).getTime() <= Date.now() })) });
					setError("");
				}
			})
			.catch((cause) => {
				if (active) {
					setError(cause instanceof Error ? cause.message : "API keys are unavailable");
					setFailedRequest(requestKey);
				}
			});

		return () => {
			active = false;
		};
	}, [scopeKey, requestKey]);

	function closeDialog() {
		if (busy) return;
		setDialog(null);
		setSecret("");
	}

	function startCreate() {
		setName("");
		setSelected([...(scope?.permissions ?? [])]);
		setPreset("full");
		setSecret("");
		setError("");
		setDialog("create");
	}

	const handleCreate = useCallback(
		async (event: FormEvent<HTMLFormElement>) => {
			event.preventDefault();
			if (!scope) return;
			setBusy(true);
			setError("");
			setNotice("");
			try {
				const result = await api<{ secret: string }>("/tokens", {
					method: "POST",
					json: {
						scope: scope.type === "personal" ? { type: "personal" } : { type: scope.type, id: scope.id },
						name,
						permissions: selected,
						expiresAt: new Date(Date.now() + Number(days) * 86400000).toISOString(),
					},
				});
				setSecret(result.secret);
				setDialog("secret");
				setRefresh((value) => value + 1);
			} catch (cause) {
				setError(cause instanceof Error ? cause.message : "API key could not be created");
			} finally {
				setBusy(false);
			}
		},
		[scope, name, selected, days],
	);

	async function revoke() {
		if (!scope || !revoking) return;
		setBusy(true);
		setError("");
		setNotice("");
		try {
			await api("/tokens", { method: "DELETE", json: { scope: scope.type === "personal" ? { type: "personal" } : { type: scope.type, id: scope.id }, id: revoking.id } });
			setRevoking(null);
			setRefresh((value) => value + 1);
			setNotice("API key revoked.");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "API key could not be revoked");
		} finally {
			setBusy(false);
		}
	}

	async function copy() {
		try {
			await navigator.clipboard.writeText(secret);
			setNotice("API key copied.");
		} catch {
			setError("Copy was unavailable. Select and copy the key manually.");
		}
	}

	return (
		<section className='flex min-w-0 max-w-4xl flex-col gap-6'>
			<header>
				<h1 className='text-3xl font-semibold'>{type === "personal" ? "Personal API keys" : `${type[0].toUpperCase() + type.slice(1)} API keys`}</h1>
				<p className='text-muted mt-2'>
					{type === "personal" ? (
						"Keys act as your account, with your current access. Choose a preset to restrict a key."
					) : (
						<>
							Keys created here are limited to <strong>{scope?.name ?? "this " + type}</strong> and your current permissions.
						</>
					)}
				</p>
			</header>
			{!scope ? (
				<p>No scopes allow you to manage API keys. Ask an administrator for token-management permission.</p>
			) : (
				<>
					{keys && keys.length > 0 && (
						<div className='flex flex-wrap items-end gap-3'>
							<Button onPress={startCreate}>Create API key</Button>
						</div>
					)}
					{!keys && failedRequest !== requestKey ? (
						<LoadingState label='Loading API keys…' />
					) : !keys ? (
						<div className='flex min-h-32 flex-col items-center justify-center gap-3'>
							<p>API keys are unavailable.</p>
							<Button variant='secondary' onPress={() => setRefresh((value) => value + 1)}>
								Try again
							</Button>
						</div>
					) : keys.length === 0 ? (
						<ResourceEmptyState className='border-border rounded-xl border border-dashed py-12' title={<>No API keys yet</>} description={<>{type === "personal" ? "Create a key to call the API as your account, optionally with reduced permissions." : "Create a key to call the API within this " + type + "."}</>} icon={<IconKey aria-hidden='true' />} action={<Button onPress={startCreate}>Create API key</Button>} />
					) : (
						<Table>
							<Table.ScrollContainer>
								<Table.Content aria-label='API keys' className='w-full min-w-[22rem] sm:min-w-[34rem]'>
									<Table.Header>
										<Table.Column isRowHeader>Name</Table.Column>
										<Table.Column>Access</Table.Column>
										<Table.Column className='hidden sm:table-cell'>Expires</Table.Column>
										<Table.Column>Status</Table.Column>
										<Table.Column className='text-right'>Actions</Table.Column>
									</Table.Header>
									<Table.Body>
										{keys.map((key) => (
											<Table.Row key={key.id} id={key.id}>
												<Table.Cell>
													{key.name}
													<p className='text-muted text-xs sm:hidden'>Expires {new Date(key.expires_at).toLocaleDateString()}</p>
												</Table.Cell>
												<Table.Cell>
													<p className='max-w-64 text-xs'>{key.permissions.join(", ") || "No permissions"}</p>
													{key.workspace_ids && (
														<p className='text-muted text-xs'>
															{key.workspace_ids.length} selected {key.workspace_ids.length === 1 ? "workspace" : "workspaces"}
														</p>
													)}
												</Table.Cell>
												<Table.Cell className='hidden sm:table-cell'>{new Date(key.expires_at).toLocaleDateString()}</Table.Cell>
												<Table.Cell>
													<Chip size='sm' color={key.revoked_at || key.expired ? "default" : "success"}>
														{key.revoked_at ? "Revoked" : key.expired ? "Expired" : "Active"}
													</Chip>
												</Table.Cell>
												<Table.Cell className='text-right [&>div]:justify-end'>
													<Button size='sm' variant='danger-soft' isIconOnly aria-label={"Revoke " + key.name} isDisabled={Boolean(key.revoked_at)} onPress={() => setRevoking(key)}>
														<IconKeyOff size={18} aria-hidden='true' />
													</Button>
												</Table.Cell>
											</Table.Row>
										))}
									</Table.Body>
								</Table.Content>
							</Table.ScrollContainer>
						</Table>
					)}
				</>
			)}
			<Modal
				isOpen={dialog !== null}
				onOpenChange={(open) => {
					if (!open) closeDialog();
				}}
			>
				<Modal.Backdrop>
					<Modal.Container placement='auto' size='lg'>
						<Modal.Dialog className='max-h-[calc(100dvh-2rem)] w-full max-w-xl'>
							<Modal.CloseTrigger />
							<Modal.Header>
								<Modal.Heading>{dialog === "secret" ? "Save your API key" : "Create API key"}</Modal.Heading>
							</Modal.Header>
							<Modal.Body className='overflow-y-auto'>
								{dialog === "secret" ? (
									<div className='flex flex-col gap-4'>
										<p>Copy this key now. It will not be shown again. Keep it in your secret manager.</p>
										<TextField isReadOnly value={secret}>
											<Label>New API key</Label>
											<Input variant='secondary' className='font-mono' />
										</TextField>
										<Button variant='secondary' onPress={copy}>
											Copy key
										</Button>
									</div>
								) : (
									<Form id='create-api-key' onSubmit={(event) => void handleCreate(event)} className='flex flex-col gap-5'>
										<TextField isRequired maxLength={100} value={name} onChange={setName}>
											<Label>Key name</Label>
											<Input variant='secondary' />
											<FieldError />
										</TextField>
										<Select variant='secondary' id='api-key-expiry' value={days} onChange={(key) => setDays(String(key ?? ""))}>
											<Label htmlFor='api-key-expiry'>Expires after</Label>
											<Select.Trigger>
												<Select.Value />
												<Select.Indicator />
											</Select.Trigger>
											<Select.Popover>
												<ListBox>
													{[7, 30, 90, 365].map((day) => (
														<ListBox.Item key={day} id={String(day)}>
															{day} days
															<ListBox.ItemIndicator />
														</ListBox.Item>
													))}
												</ListBox>
											</Select.Popover>
										</Select>
										<Select
											variant='secondary'
											id='key-access-preset'
											value={preset}
											onChange={(key) => {
												const next = String(key ?? "");
												setPreset(next);
												setSelected(next === "read" ? (scope?.permissions ?? []).filter((permission) => permission.endsWith(".read")) : [...(scope?.permissions ?? [])]);
											}}
										>
											<Label htmlFor='key-access-preset'>Access preset</Label>
											<Select.Trigger>
												<Select.Value />
												<Select.Indicator />
											</Select.Trigger>
											<Select.Popover>
												<ListBox>
													<ListBox.Item id='full'>
														{type === "personal" ? "All my access" : "All permitted actions"}
														<ListBox.ItemIndicator />
													</ListBox.Item>
													<ListBox.Item id='read'>
														Read only
														<ListBox.ItemIndicator />
													</ListBox.Item>
													<ListBox.Item id='custom'>
														Custom permissions
														<ListBox.ItemIndicator />
													</ListBox.Item>
												</ListBox>
											</Select.Popover>
										</Select>
										{preset === "custom" && (
											<fieldset className='flex flex-col gap-2'>
												<legend className='mb-2 font-medium'>Permissions</legend>
												<p className='text-muted mb-2 text-sm'>Choose only the operations this integration needs.</p>
												{scope?.permissions.map((permission) => (
													<Checkbox variant='secondary' key={permission} isSelected={selected.includes(permission)} onChange={(checked) => setSelected((previous) => (checked ? [...previous, permission] : previous.filter((item) => item !== permission)))}>
														<Checkbox.Content>
															<Checkbox.Control>
																<Checkbox.Indicator />
															</Checkbox.Control>
															{permission}
														</Checkbox.Content>
													</Checkbox>
												))}
											</fieldset>
										)}
									</Form>
								)}
							</Modal.Body>
							<Modal.Footer>
								{dialog === "secret" ? (
									<Button onPress={closeDialog}>I saved this key</Button>
								) : (
									<>
										<Button variant='ghost' isDisabled={busy} onPress={closeDialog}>
											Cancel
										</Button>
										<Button type='submit' form='create-api-key' isPending={busy} isDisabled={selected.length === 0}>
											Create key
										</Button>
									</>
								)}
							</Modal.Footer>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>
			<AlertDialog
				isOpen={revoking !== null}
				onOpenChange={(open) => {
					if (!open && !busy) setRevoking(null);
				}}
			>
				<AlertDialog.Backdrop isKeyboardDismissDisabled={false}>
					<AlertDialog.Container placement='auto' size='lg'>
						<AlertDialog.Dialog className='max-h-[calc(100dvh-2rem)] w-full max-w-md'>
							<AlertDialog.Header>
								<AlertDialog.Icon status='danger' />
								<AlertDialog.Heading>Revoke API key</AlertDialog.Heading>
							</AlertDialog.Header>
							<AlertDialog.Body>
								<p>Revoke {revoking?.name}? Requests using this key will stop working immediately.</p>
							</AlertDialog.Body>
							<AlertDialog.Footer>
								<Button variant='ghost' isDisabled={busy} onPress={() => setRevoking(null)}>
									Cancel
								</Button>
								<Button variant='danger' isPending={busy} onPress={revoke}>
									Revoke key
								</Button>
							</AlertDialog.Footer>
						</AlertDialog.Dialog>
					</AlertDialog.Container>
				</AlertDialog.Backdrop>
			</AlertDialog>
		</section>
	);
}
