"use client";

import { useMemo, useState, type FormEvent } from "react";
import { Accordion, Button, Checkbox, CheckboxGroup, Chip, FieldError, Form, Label, ListBox, Modal, Select, TextField, Tooltip, type Key } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { IconBook, IconKey } from "@tabler/icons-react";
import Link from "next/link";
import { Focusable } from "react-aria-components";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState, NoAccessState } from "@components/ui/page-state";
import { DialogFooter } from "@components/ui/dialog-form";
import { ResourceTable, type ResourceColumn } from "@components/ui/resource-table";
import { RowMenu } from "@components/ui/row-menu";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { SecretRevealDialog } from "@components/ui/secret-reveal-dialog";
import { Segment } from "@components/ui/segment";
import { cn } from "@lib/cn";
import { StatusChip } from "@components/ui/status-chip";
import { RelativeTime } from "@components/ui/relative-time";
import { RefreshHint } from "@components/ui/refresh-hint";
import { CopyableValue } from "@components/ui/copyable-value";
import { permissionGroups, permissionHints, permissionLabels } from "@components/scoped-settings";
import { api } from "@lib/api-client";
import { useApiResource } from "@lib/use-api-resource";
import { notify } from "@lib/feedback";
import { formatDate, pluralize } from "@lib/format";
import { permissionAppliesAt, permissions as allPermissions, type Permission } from "@contracts/permissions";

type KeyMetadata = {
	id: string;
	name: string;
	permissions: Permission[];
	workspace_ids: string[] | null;
	expires_at: string;
	revoked_at: string | null;
	created_at?: string;
	/** Who created the key; scoped key lists show every key of the scope. */
	created_by?: string | null;
	/** The readable ends of the key; null for keys created before they were stored. */
	key_prefix?: string | null;
	key_last_four?: string | null;
	last_used_at?: string | null;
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

/** "pb_…a1b2", enough to match a key found in a log or a config file; nothing for keys created before the ends were stored. */
function maskedKey(key: KeyMetadata) {
	return key.key_last_four ? `${key.key_prefix ?? ""}…${key.key_last_four}` : undefined;
}

function KeyIdentifier({ apiKey }: { apiKey: KeyMetadata }) {
	const masked = maskedKey(apiKey);

	if (masked) return <CopyableValue value={masked} label='Key' copy={false} />;

	return (
		<Tooltip delay={300}>
			<Focusable>
				<span tabIndex={0} className='text-muted truncate'>
					Not recorded
				</span>
			</Focusable>
			<Tooltip.Content className='max-w-xs'>Created before Payload Bay kept the end of each key. The key itself still works.</Tooltip.Content>
		</Tooltip>
	);
}

/** An older key without a recorded use may have been used before uses were recorded, so it doesn't claim "Never". */
function LastUsed({ apiKey }: { apiKey: KeyMetadata }) {
	if (apiKey.last_used_at) return <RelativeTime value={apiKey.last_used_at} />;

	return <span className='text-muted truncate'>{maskedKey(apiKey) ? "Never" : "Not recorded"}</span>;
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
							// Keys only get rights that mean something at their level; instance rights never reach a project key.
							permissions: context.permissions.filter((permission) => permissionAppliesAt(permission, type)),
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
	const description = type === "personal" ? "Keys that act as your account, with your current access" : `All keys for automation in ${scope?.name ?? context?.name ?? "this " + type}, whoever created them`;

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
							{key.created_by ?? me.user.name} · {formatDate(key.created_at)}
						</span>
					)}
				</span>
			),
		},
		{
			id: "key",
			label: "Key",
			width: 130,
			render: (key) => <KeyIdentifier apiKey={key} />,
		},
		{
			id: "access",
			label: "Access",
			width: 170,
			render: (key) => <AccessChip permissions={key.permissions} available={available} workspaces={key.workspace_ids?.length} />,
		},
		{
			id: "expires",
			label: "Expires",
			width: 170,
			render: (key) => <ExpiresAt value={key.expires_at} status={key.status} />,
		},
		{
			id: "last-used",
			label: "Last used",
			width: 130,
			optional: true,
			render: (key) => <LastUsed apiKey={key} />,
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
				<NoAccessState
					title={`You can't manage API keys in ${context?.name ?? "this " + type}`}
					description={`This needs the Manage API keys permission. Ask an owner or admin of ${context?.name ?? "this " + type}, or use a personal key that acts with your own access.`}
					action={
						<Link href='/account/api-keys' className='button button--secondary'>
							Personal API keys
						</Link>
					}
				/>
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
								<span className='flex min-w-0 flex-col gap-1'>
									<span className='flex min-w-0 items-center gap-2'>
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
									</span>
									<span className='flex min-w-0 items-center gap-2'>
										<span className='shrink-0 font-mono'>{maskedKey(key) ?? "Key end not recorded"}</span>
										<span>·</span>
										<span className='truncate'>
											{key.last_used_at ? (
												<>
													Used <RelativeTime value={key.last_used_at} />
												</>
											) : maskedKey(key) ? (
												"Never used"
											) : (
												"Last use not recorded"
											)}
										</span>
									</span>
								</span>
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

			<SecretRevealDialog isOpen={created !== null} onClose={() => setCreated(null)} title='Save your API key' label='API key' secret={created?.secret ?? ""}>
				<div className='flex min-w-0 flex-col gap-1'>
					<p className='text-muted text-xs'>Try it: a first request with this key</p>
					<CopyableValue label='Example request' tail={24} value={created ? exampleRequest(created.secret, scope) : ""} />
					<Link href='/docs/api' className='text-accent self-start text-xs hover:underline'>
						API reference
					</Link>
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

/** A request that works for this key's scope, with the full key, so the reveal ends with something runnable. */
function exampleRequest(secret: string, scope: { type: string; id: string } | undefined) {
	const origin = typeof window === "undefined" ? "" : window.location.origin;
	const path = scope?.type === "project" ? `/api/v1/projects/${scope.id}/endpoints` : scope?.type === "workspace" ? `/api/v1/projects?workspaceId=${scope.id}` : scope?.type === "organization" ? "/api/v1/workspaces" : "/api/v1/me";

	return `curl -H "Authorization: Bearer ${secret}" ${origin}${path}`;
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

/** Areas of the permission list that this key can get anything in, each with the rights it offers here. */
function accessAreas(available: readonly Permission[]) {
	return permissionGroups.map((group) => ({ label: group.label, permissions: group.permissions.filter((permission) => available.includes(permission)) })).filter((area) => area.permissions.length > 0);
}

function CreateKeyDialog({ isOpen, onClose, scope, onCreated }: CreateKeyDialogProps) {
	const readOnly = scope.permissions.filter((permission) => permission.endsWith(".read"));
	const areas = accessAreas(scope.permissions);

	const [name, setName] = useState("");
	const [nameError, setNameError] = useState("");
	const [days, setDays] = useState("90");
	const [selected, setSelected] = useState<Permission[]>(readOnly);
	// Custom stays chosen while someone edits, even when the edit lands on a preset again.
	const [editing, setEditing] = useState(false);
	const [expanded, setExpanded] = useState<Set<Key>>(new Set());
	const [permissionError, setPermissionError] = useState("");
	const [workspaceMode, setWorkspaceMode] = useState<"all" | "selected">("all");
	const [workspaceIds, setWorkspaceIds] = useState<string[]>([]);
	const [workspaceError, setWorkspaceError] = useState("");
	const [busy, setBusy] = useState(false);

	const { workspaces } = useDashboard();

	const organizationWorkspaces = scope.type === "organization" ? workspaces.filter((workspace) => workspace.organization_id === scope.id) : [];

	const preset: Preset = editing ? "custom" : presetOf(selected, scope.permissions);

	const expiresOn = (choice: string) => formatDate(fromNow(Number(choice)));

	function reset() {
		setName("");
		setNameError("");
		setDays("90");
		setSelected(readOnly);
		setEditing(false);
		setExpanded(new Set());
		setWorkspaceMode("all");
		setWorkspaceIds([]);
		setWorkspaceError("");
		setPermissionError("");
	}

	function close() {
		if (busy) return;
		reset();
		onClose();
	}

	function choosePreset(next: string) {
		setPermissionError("");
		if (next === "custom") {
			// Custom means editing, so every area opens with its permissions.
			setEditing(true);
			setExpanded(new Set(areas.map((area) => area.label)));

			return;
		}

		setEditing(false);
		setSelected(next === "full" ? scope.permissions : readOnly);
	}

	function toggle(permission: Permission, checked: boolean) {
		setPermissionError("");
		setEditing(true);
		setSelected((previous) => (checked ? [...new Set([...previous, permission])] : previous.filter((item) => item !== permission)));
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const trimmed = name.trim();
		if (!trimmed) {
			setNameError("Enter a name, for example the service that uses the key.");

			return;
		}

		if (selected.length === 0) {
			setPermissionError("Choose at least one permission.");

			return;
		}

		if (workspaceMode === "selected" && workspaceIds.length === 0) {
			setWorkspaceError("Choose at least one workspace.");

			return;
		}

		setBusy(true);
		try {
			const result = await api<{ secret: string }>("/tokens", {
				method: "POST",
				json: {
					scope: scope.type === "personal" ? { type: "personal" } : { type: scope.type, id: scope.id },
					name: trimmed,
					permissions: selected,
					expiresAt: new Date(fromNow(Number(days))).toISOString(),
					...(workspaceMode === "selected" ? { workspaceIds } : {}),
				},
			});
			const summary = {
				secret: result.secret,
				name: trimmed,
				access: accessLabel(selected, scope.permissions) + (workspaceMode === "selected" ? ` · ${pluralize(workspaceIds.length, "workspace")}` : ""),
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
						<Modal.Header className='flex flex-col gap-1'>
							<Modal.Heading>New API key</Modal.Heading>
							<p className='text-muted text-sm'>{scope.type === "personal" ? "Acts as your account, with at most your own access." : `Only reaches ${scope.name}.`}</p>
						</Modal.Header>
						<Modal.Body className='min-h-0 overflow-y-auto'>
							<Form id='create-api-key' onSubmit={(event) => void submit(event)} className='flex min-w-0 flex-col gap-6' validationBehavior='aria'>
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
										<PlainInput variant='secondary' placeholder='e.g. CI deploy' />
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

								<section aria-labelledby='key-access-label' className='flex min-w-0 flex-col gap-3'>
									<div className='flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2'>
										<Label id='key-access-label'>Permissions</Label>
										<Segment
											label='Permissions'
											value={preset}
											onChange={choosePreset}
											className='w-full sm:w-fit'
											itemClassName='flex-1 px-3 sm:flex-none'
											items={[
												{ id: "read", label: "Read only", isDisabled: readOnly.length === 0 },
												{ id: "full", label: "Full access" },
												{ id: "custom", label: "Custom" },
											]}
										/>
									</div>
									<Accordion allowsMultipleExpanded expandedKeys={expanded} onExpandedChange={setExpanded} variant='surface' className='min-w-0'>
										{areas.map((area) => {
											const granted = area.permissions.filter((permission) => selected.includes(permission));

											return (
												<Accordion.Item key={area.label} id={area.label}>
													<Accordion.Heading>
														<Accordion.Trigger className='flex w-full min-w-0 items-center gap-3 text-left'>
															<span className='flex min-w-0 flex-1 flex-col'>
																<span className='text-foreground text-sm font-medium'>{area.label}</span>
																{/* An open area shows its checkboxes, so the summary would only repeat them. */}
																{!expanded.has(area.label) && <span className='text-muted truncate text-xs'>{granted.length ? granted.map((permission) => permissionLabels[permission]).join(", ") : "No access"}</span>}
															</span>
															<span className={cn("shrink-0 text-xs tabular-nums", granted.length ? "text-foreground" : "text-muted")}>{granted.length === area.permissions.length ? "All" : `${granted.length} of ${area.permissions.length}`}</span>
															<Accordion.Indicator />
														</Accordion.Trigger>
													</Accordion.Heading>
													<Accordion.Panel>
														<Accordion.Body>
															<div role='group' aria-label={area.label} className='flex min-w-0 flex-col gap-2 pb-1'>
																{area.permissions.map((permission) => (
																	<Checkbox key={permission} variant='secondary' isSelected={selected.includes(permission)} onChange={(checked) => toggle(permission, checked)}>
																		<Checkbox.Content className='min-w-0'>
																			<Checkbox.Control>
																				<Checkbox.Indicator />
																			</Checkbox.Control>
																			<span className='flex min-w-0 flex-1 flex-col'>
																				<Label className='block min-w-0 truncate'>{permissionLabels[permission]}</Label>
																				{permissionHints[permission] && <span className='text-muted min-w-0 truncate text-xs'>{permissionHints[permission]}</span>}
																			</span>
																		</Checkbox.Content>
																	</Checkbox>
																))}
															</div>
														</Accordion.Body>
													</Accordion.Panel>
												</Accordion.Item>
											);
										})}
									</Accordion>
									{permissionError && <FieldError className='px-0'>{permissionError}</FieldError>}
								</section>

								{organizationWorkspaces.length > 1 && (
									<section aria-labelledby='key-workspaces-label' className='flex min-w-0 flex-col gap-3'>
										<div className='flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2'>
											<Label id='key-workspaces-label'>Workspaces</Label>
											<Segment
												label='Workspaces'
												value={workspaceMode}
												onChange={(key) => (setWorkspaceMode(key === "selected" ? "selected" : "all"), setWorkspaceError(""))}
												className='w-full sm:w-fit'
												itemClassName='flex-1 px-3 sm:flex-none'
												items={[
													{ id: "all", label: "All workspaces" },
													{ id: "selected", label: "Selected" },
												]}
											/>
										</div>
										{workspaceMode === "selected" && (
											<CheckboxGroup aria-label='Workspaces' variant='secondary' value={workspaceIds} isInvalid={Boolean(workspaceError)} onChange={(values) => (setWorkspaceError(""), setWorkspaceIds(values))} className='flex min-w-0 flex-col gap-1.5'>
												{organizationWorkspaces.map((workspace) => (
													<Checkbox key={workspace.id} variant='secondary' value={workspace.id}>
														<Checkbox.Content className='min-w-0'>
															<Checkbox.Control>
																<Checkbox.Indicator />
															</Checkbox.Control>
															<Label className='truncate'>{workspace.name}</Label>
														</Checkbox.Content>
													</Checkbox>
												))}
												<FieldError className='min-h-4'>{workspaceError}</FieldError>
											</CheckboxGroup>
										)}
									</section>
								)}
							</Form>
						</Modal.Body>
						<DialogFooter form='create-api-key' busy={busy} submitLabel='Create API key' onCancel={close} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
