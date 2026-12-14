"use client";

import { useMemo, useState, type FormEvent } from "react";
import { Button, Chip, FieldError, Form, Label, ListBox, Modal, Select, TextField, Tooltip } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { IconBook, IconKey } from "@tabler/icons-react";
import Link from "next/link";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState, NoAccessState } from "@components/ui/page-state";
import { DialogFooter } from "@components/ui/dialog-form";
import { ResourceTable, type ResourceColumn } from "@components/ui/resource-table";
import { RowMenu } from "@components/ui/row-menu";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { SecretRevealDialog } from "@components/ui/secret-reveal-dialog";
import { OptionCards } from "@components/ui/option-cards";
import { StatusChip } from "@components/ui/status-chip";
import { RelativeTime } from "@components/ui/relative-time";
import { RefreshHint } from "@components/ui/refresh-hint";
import { PermissionChecklist, permissionGroups, permissionLabels } from "@components/scoped-settings";
import { api } from "@lib/api-client";
import { useApiResource } from "@lib/use-api-resource";
import { notify } from "@lib/feedback";
import { formatDate, pluralize } from "@lib/format";
import { permissions as allPermissions, type Permission } from "@contracts/permissions";

type KeyMetadata = {
	id: string;
	name: string;
	permissions: Permission[];
	workspace_ids: string[] | null;
	expires_at: string;
	revoked_at: string | null;
	created_at?: string;
};

type KeyRow = KeyMetadata & { status: "active" | "expired" | "revoked" };

type Preset = "full" | "read" | "custom";

const expiryChoices = [7, 30, 90, 365];

const day = 86_400_000;

/** Milliseconds since the epoch, `days` from now. Kept outside components so render stays pure. */
function fromNow(days = 0) {
	return Date.now() + days * day;
}

function presetOf(permissions: readonly Permission[], available: readonly Permission[]): Preset {
	const set = new Set(permissions);
	const readOnly = available.filter((permission) => permission.endsWith(".read"));

	if (available.every((permission) => set.has(permission)) && set.size === available.length) return "full";
	if (readOnly.length > 0 && readOnly.every((permission) => set.has(permission)) && set.size === readOnly.length) return "read";

	return "custom";
}

function accessLabel(permissions: readonly Permission[], available: readonly Permission[]) {
	const preset = presetOf(permissions, available);

	if (preset === "full") return "Full access";
	if (preset === "read") return "Read only";

	return `Custom · ${pluralize(permissions.length, "permission")}`;
}

/** The same credential workflow serves personal and organization, workspace and project settings. */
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
						name: "your account",
						permissions: [...allPermissions] as Permission[],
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

	const [creating, setCreating] = useState(false);
	const [created, setCreated] = useState<{
		secret: string;
		name: string;
		access: string;
		expires: string;
	} | null>(null);
	const [revoking, setRevoking] = useState<KeyRow | null>(null);
	const [viewing, setViewing] = useState<KeyRow | null>(null);
	const [showInactive, setShowInactive] = useState(false);

	const tokensPath = scope ? `/tokens?${new URLSearchParams({ scopeType: scope.type, scopeId: scope.id })}` : null;

	const tokens = useApiResource<KeyMetadata[]>(tokensPath);

	// Status is derived on each render, so a key that expires while the page is open reads as expired.
	const keys: KeyRow[] | null = tokens.data ? tokens.data.map((item) => ({ ...item, status: item.revoked_at ? "revoked" : new Date(item.expires_at).getTime() <= fromNow() ? "expired" : "active" })) : null;

	async function revoke() {
		if (!scope || !revoking) return;
		try {
			await api("/tokens", { method: "DELETE", json: { scope: scope.type === "personal" ? { type: "personal" } : { type: scope.type, id: scope.id }, id: revoking.id } });
			await tokens.refresh();
		} catch (cause) {
			notify.failed(`Couldn't revoke ${revoking.name}`, { description: cause instanceof Error ? cause.message : "Try again." });
			throw cause;
		}
	}

	const available = scope?.permissions ?? [];
	const activeKeys = keys?.filter((key) => key.status === "active") ?? [];
	const inactiveKeys = keys?.filter((key) => key.status !== "active") ?? [];
	const shown = showInactive ? [...activeKeys, ...inactiveKeys] : activeKeys;
	const inactiveNoun = inactiveKeys.every((key) => key.status === "revoked") ? "revoked key" : inactiveKeys.every((key) => key.status === "expired") ? "expired key" : "revoked or expired key";
	const title = type === "personal" ? "Personal API keys" : "API keys";
	const description = type === "personal" ? "Keys that act as your account, with your current access" : `Keys for automation in ${scope?.name ?? context?.name ?? "this " + type}`;

	const newKey = (
		<Button onPress={() => setCreating(true)}>
			<IconKey size={18} aria-hidden='true' />
			New API key
		</Button>
	);

	const columns: ResourceColumn<KeyRow>[] = [
		{
			id: "name",
			label: "Name",
			render: (key) => (
				<span className='flex min-w-0 flex-col'>
					<span className='truncate font-medium'>{key.name}</span>
					{key.created_at && (
						<span className='text-muted truncate text-xs'>
							{me.user.name} · {formatDate(key.created_at)}
						</span>
					)}
				</span>
			),
		},
		{
			id: "access",
			label: "Access",
			width: 200,
			render: (key) => <AccessChip permissions={key.permissions} available={available} workspaces={key.workspace_ids?.length} />,
		},
		{
			id: "expires",
			label: "Expires",
			width: 180,
			render: (key) => <ExpiresAt value={key.expires_at} status={key.status} />,
		},
		{
			id: "status",
			label: "Status",
			width: 110,
			optional: true,
			render: (key) => <StatusChip domain='access' status={key.status} />,
		},
	];

	return (
		<Page
			className='max-w-5xl'
			title={title}
			description={description}
			actions={
				scope && keys && keys.length > 0 ? (
					<>
						<RefreshHint isRefreshing={tokens.isRefreshing} />
						{newKey}
					</>
				) : undefined
			}
		>
			{!scope ? (
				<NoAccessState title='No API key access' />
			) : !keys && !tokens.error ? (
				<ResourceTable label='API keys' rows={[]} getId={(key: KeyRow) => key.id} columns={columns} mobile={() => ({ title: "" })} isLoading />
			) : !keys ? (
				<ErrorState title='API keys are unavailable.' description={tokens.error?.message || undefined} onRetry={() => void tokens.refresh()} />
			) : keys.length === 0 ? (
				<EmptyState
					title='No API keys'
					description={type === "personal" ? "Create a key to call the API as your account." : `Create a key to call the API from CI, scripts or other services. Keys only reach ${scope.name}.`}
					icon={<IconKey aria-hidden='true' />}
					action={
						<div className='flex flex-wrap items-center justify-center gap-2'>
							{newKey}
							<Link href='/docs/api' className='button button--ghost'>
								<IconBook size={18} aria-hidden='true' />
								API reference
							</Link>
						</div>
					}
				/>
			) : (
				<div className='flex min-w-0 flex-col gap-3'>
					<ResourceTable
						label='API keys'
						rows={shown}
						getId={(key) => key.id}
						columns={columns}
						renderMenu={(key) => (
							<RowMenu
								label={"Actions for " + key.name}
								items={[
									{ id: "view", label: "View permissions", onAction: () => setViewing(key) },
									{
										id: "revoke",
										label: "Revoke key",
										danger: true,
										isDisabled: key.status === "revoked",
										description: key.status === "revoked" ? "Already revoked" : undefined,
										onAction: () => setRevoking(key),
									},
								]}
							/>
						)}
						mobile={(key) => ({
							title: key.name,
							meta: <StatusChip domain='access' status={key.status} />,
							detail: (
								<>
									<span className='truncate'>{accessLabel(key.permissions, available)}</span>
									<span>·</span>
									<span className='shrink-0'>
										{key.status === "revoked" && key.revoked_at ? (
											<>
												Revoked <RelativeTime value={key.revoked_at} />
											</>
										) : (
											(key.status === "expired" ? "Expired " : "Expires ") + formatDate(key.expires_at)
										)}
									</span>
								</>
							),
						})}
						empty={<EmptyState title='No active API keys' description='All keys here are revoked or expired.' action={newKey} />}
					/>
					{inactiveKeys.length > 0 && (
						<Button variant='ghost' size='sm' className='self-start' onPress={() => setShowInactive((value) => !value)}>
							{`${showInactive ? "Hide" : "Show"} ${pluralize(inactiveKeys.length, inactiveNoun)}`}
						</Button>
					)}
				</div>
			)}

			{scope && (
				<CreateKeyDialog
					isOpen={creating}
					onClose={() => setCreating(false)}
					scope={scope}
					onCreated={(result) => {
						setCreating(false);
						setCreated(result);
						void tokens.refresh();
					}}
				/>
			)}

			<SecretRevealDialog isOpen={created !== null} onClose={() => setCreated(null)} title='API key created' label='API key' secret={created?.secret ?? ""}>
				<div className='flex min-w-0 flex-col gap-1'>
					<p className='text-muted text-xs'>Use as a bearer token</p>
					<code className='bg-surface-secondary block truncate rounded-lg px-3 py-2 font-mono text-xs'>Authorization: Bearer {created ? created.secret.slice(0, 8) + "…" + created.secret.slice(-4) : ""}</code>
				</div>
				<dl className='grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm'>
					<dt className='text-muted'>Name</dt>
					<dd className='truncate'>{created?.name}</dd>
					<dt className='text-muted'>Access</dt>
					<dd className='truncate'>
						{created?.access} in {scope?.name}
					</dd>
					<dt className='text-muted'>Expires</dt>
					<dd>{created?.expires}</dd>
				</dl>
			</SecretRevealDialog>

			<ConfirmDialog isOpen={revoking !== null} onClose={() => setRevoking(null)} title={`Revoke ${revoking?.name ?? "API key"}?`} confirmLabel='Revoke key' onConfirm={revoke}>
				Requests using this key stop working immediately. This can&apos;t be undone.
			</ConfirmDialog>

			<Modal
				isOpen={viewing !== null}
				onOpenChange={(open) => {
					if (!open) setViewing(null);
				}}
			>
				<Modal.Backdrop>
					<Modal.Container placement='auto' size='md'>
						<Modal.Dialog className='flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col'>
							<Modal.CloseTrigger />
							<Modal.Header>
								<Modal.Heading className='truncate'>Permissions of {viewing?.name}</Modal.Heading>
							</Modal.Header>
							<Modal.Body className='min-h-0 overflow-y-auto'>
								<div className='flex flex-col gap-4'>
									{permissionGroups
										.map((group) => ({ ...group, permissions: group.permissions.filter((permission) => viewing?.permissions.includes(permission)) }))
										.filter((group) => group.permissions.length > 0)
										.map((group) => (
											<div key={group.label} className='flex flex-col gap-1'>
												<p className='text-muted text-xs font-medium tracking-wide uppercase'>{group.label}</p>
												{group.permissions.map((permission) => (
													<p key={permission} className='flex min-w-0 items-baseline justify-between gap-3 text-sm'>
														<span className='truncate'>{permissionLabels[permission]}</span>
														<span className='text-muted shrink-0 font-mono text-xs'>{permission}</span>
													</p>
												))}
											</div>
										))}
									{viewing?.permissions.length === 0 && <p className='text-muted text-sm'>This key has no permissions.</p>}
								</div>
							</Modal.Body>
							<Modal.Footer>
								<Button variant='secondary' slot='close'>
									Close
								</Button>
							</Modal.Footer>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>
		</Page>
	);
}

function AccessChip({ permissions, available, workspaces }: { permissions: Permission[]; available: readonly Permission[]; workspaces?: number }) {
	const label = accessLabel(permissions, available);

	return (
		<Tooltip delay={300}>
			<Tooltip.Trigger className='flex min-w-0'>
				<Chip size='sm' variant='soft' className='max-w-full'>
					<Chip.Label className='truncate'>
						{label}
						{workspaces ? ` · ${pluralize(workspaces, "workspace")}` : ""}
					</Chip.Label>
				</Chip>
			</Tooltip.Trigger>
			<Tooltip.Content className='max-w-xs'>{permissions.length ? permissions.map((permission) => permissionLabels[permission]).join(", ") : "No permissions"}</Tooltip.Content>
		</Tooltip>
	);
}

function ExpiresAt({ value, status }: { value: string; status: KeyRow["status"] }) {
	const remaining = Math.ceil((new Date(value).getTime() - fromNow()) / day);

	return (
		<span className='flex min-w-0 items-center gap-2'>
			<span className='truncate'>{formatDate(value)}</span>
			{status === "active" && remaining <= 14 && <span className='text-warning shrink-0 text-xs'>{remaining <= 1 ? <RelativeTime value={value} /> : `in ${remaining} days`}</span>}
		</span>
	);
}

type CreatedKey = {
	secret: string;
	name: string;
	access: string;
	expires: string;
};

type CreateKeyDialogProps = {
	isOpen: boolean;
	onClose: () => void;
	scope: {
		type: string;
		id: string;
		name: string;
		permissions: Permission[];
	};
	onCreated: (result: CreatedKey) => void;
};

function CreateKeyDialog({ isOpen, onClose, scope, onCreated }: CreateKeyDialogProps) {
	const [name, setName] = useState("");
	const [nameError, setNameError] = useState("");
	const [days, setDays] = useState("90");
	const [preset, setPreset] = useState<Preset>("full");
	const [selected, setSelected] = useState<Permission[]>([]);
	const [permissionError, setPermissionError] = useState("");
	const [busy, setBusy] = useState(false);

	const readOnly = scope.permissions.filter((permission) => permission.endsWith(".read"));
	const chosen = preset === "full" ? scope.permissions : preset === "read" ? readOnly : selected;

	const expiresOn = (choice: string) => formatDate(fromNow(Number(choice)));

	function reset() {
		setName("");
		setNameError("");
		setDays("90");
		setPreset("full");
		setSelected([]);
		setPermissionError("");
	}

	function close() {
		if (busy) return;
		reset();
		onClose();
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const trimmed = name.trim();
		if (!trimmed) {
			setNameError("Enter a name, for example the service that uses the key.");

			return;
		}

		if (chosen.length === 0) {
			setPermissionError("Choose at least one permission.");

			return;
		}

		setBusy(true);
		try {
			const result = await api<{ secret: string }>("/tokens", {
				method: "POST",
				json: {
					scope: scope.type === "personal" ? { type: "personal" } : { type: scope.type, id: scope.id },
					name: trimmed,
					permissions: chosen,
					expiresAt: new Date(fromNow(Number(days))).toISOString(),
				},
			});
			const summary = {
				secret: result.secret,
				name: trimmed,
				access: accessLabel(chosen, scope.permissions),
				expires: expiresOn(days),
			};
			setBusy(false);
			reset();
			onCreated(summary);
		} catch (cause) {
			setBusy(false);
			notify.failed("Couldn't create the API key", { description: cause instanceof Error ? cause.message : "Try again." });
		}
	}

	return (
		<Modal
			isOpen={isOpen}
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size='lg'>
					<Modal.Dialog className='flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>New API key</Modal.Heading>
						</Modal.Header>
						<Modal.Body className='min-h-0 overflow-y-auto'>
							<Form id='create-api-key' onSubmit={(event) => void submit(event)} className='flex flex-col gap-5' validationBehavior='aria'>
								<div className='grid min-w-0 gap-4 sm:grid-cols-[minmax(0,1fr)_14rem]'>
									<TextField
										maxLength={100}
										value={name}
										onChange={(value) => {
											setName(value);
											setNameError("");
										}}
										isInvalid={Boolean(nameError)}
									>
										<Label>Name</Label>
										<PlainInput variant='secondary' placeholder='CI deploy' />
										<FieldError>{nameError}</FieldError>
									</TextField>
									<Select variant='secondary' value={days} onChange={(key) => setDays(String(key ?? "90"))}>
										<Label>Expires</Label>
										<Select.Trigger>
											<Select.Value className='truncate' />
											<Select.Indicator />
										</Select.Trigger>
										<Select.Popover>
											<ListBox>
												{expiryChoices.map((choice) => (
													<ListBox.Item key={choice} id={String(choice)} textValue={`${choice} days · ${expiresOn(String(choice))}`}>
														{choice} days · {expiresOn(String(choice))}
														<ListBox.ItemIndicator />
													</ListBox.Item>
												))}
											</ListBox>
										</Select.Popover>
									</Select>
								</div>
								<OptionCards
									label={scope.type === "personal" ? "Access" : `Access in ${scope.name}`}
									columns={3}
									value={preset}
									onChange={(next) => {
										setPreset(next as Preset);
										setPermissionError("");
										if (next === "custom" && selected.length === 0) setSelected(readOnly);
									}}
									options={[
										{ id: "full", title: "Full access", description: scope.type === "personal" ? "Everything your account can do" : "Everything you can do here" },
										{
											id: "read",
											title: "Read only",
											description: "View events and configuration",
											isDisabled: readOnly.length === 0,
										},
										{ id: "custom", title: "Custom", description: "Choose permissions" },
									]}
								/>
								{preset === "custom" && (
									<PermissionChecklist
										label='Permissions'
										available={scope.permissions}
										selected={selected}
										onChange={(permission, checked) => {
											setPermissionError("");
											setSelected((previous) => (checked ? [...new Set([...previous, permission])] : previous.filter((item) => item !== permission)));
										}}
									/>
								)}
								{permissionError && <p className='text-danger -mt-3 text-xs'>{permissionError}</p>}
							</Form>
						</Modal.Body>
						<DialogFooter form='create-api-key' busy={busy} submitLabel='Create API key' onCancel={close} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
