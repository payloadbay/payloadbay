"use client";

import { useCallback, useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import { Avatar, Button, Checkbox, FieldError, Form, Label, ListBox, Modal, Select, Tabs, Tag, TagGroup, TextField, Tooltip } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { IconLock, IconUserPlus, IconUsers } from "@tabler/icons-react";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState } from "@components/ui/page-state";
import { DialogFooter } from "@components/ui/dialog-form";
import { ResourceTable, type ResourceColumn } from "@components/ui/resource-table";
import { RowMenu, type RowMenuItem } from "@components/ui/row-menu";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { OptionCards } from "@components/ui/option-cards";
import { QuickTabs } from "@components/ui/filter-bar";
import { RefreshHint } from "@components/ui/refresh-hint";
import { PermissionChecklist, ScopeName, YouChip, scopeNouns, useScopeLineage, type ScopeLevel } from "@components/scoped-settings";
import { api } from "@lib/api-client";
import { useApiResource } from "@lib/use-api-resource";
import { notify } from "@lib/feedback";
import { formatDate, pluralize } from "@lib/format";
import type { Permission } from "@contracts/permissions";
import type { ScopeRef } from "@domain/authorization";

type Member = {
	user_id: string;
	name: string;
	email: string;
	role_preset: string;
	permissions: Permission[];
	inherited_permissions: Permission[];
	version: number | null;
};

type Invitation = {
	id: string;
	email: string;
	expires_at: string;
	grants: { scope: ScopeRef; role: string; permissions: Permission[] }[];
};

type Row =
	| {
			kind: "member";
			id: string;
			member: Member;
			access: "direct" | "inherited";
	  }
	| { kind: "invitation"; id: string; invitation: Invitation };

type AccessTab = "all" | "direct" | "inherited" | "invited";

const roleLabels: Record<string, string> = {
	owner: "Owner",
	admin: "Admin",
	operator: "Operator",
	viewer: "Viewer",
	custom: "Custom",
	member: "No role",
	inherited: "Inherited",
};

const roleDescriptions: Record<string, string> = {
	owner: "Everything, including transferring ownership",
	admin: "Members, settings, code and secrets",
	operator: "Replay, pause routes, edit and publish code",
	viewer: "Read events and configuration",
	custom: "Pick individual permissions",
};

const inlineRoles = ["admin", "operator", "viewer"];

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function initials(name: string) {
	const parts = name.trim().split(/\s+/).filter(Boolean);

	return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

function message(cause: unknown, fallback: string) {
	return cause instanceof Error ? cause.message : fallback;
}

/** Members of a scope: direct, inherited and invited people in one list. */
export function MemberManager({ scope: chosen, held: chosenHeld }: { scope?: ScopeRef; held?: Permission[] }) {
	const { me, projects, workspaces } = useDashboard();

	const scope = useMemo(() => chosen ?? { type: "instance" as const, id: me.instanceId }, [chosen, me.instanceId]);

	const held = chosenHeld ?? me.permissions;

	const lineage = useScopeLineage(scope.type === "instance" ? "instance" : scope.type, scope.id);

	const current = lineage.at(-1);
	const parents = scope.type === "instance" ? [] : lineage.slice(0, -1);
	const scopeName = scope.type === "instance" ? "Payload Bay" : (current?.name ?? scopeNouns[scope.type]);

	const [tab, setTab] = useState<AccessTab>("all");
	const [editing, setEditing] = useState<Member | null>(null);
	const [inviting, setInviting] = useState(false);
	const [revoking, setRevoking] = useState<Invitation | null>(null);
	const [savingRole, setSavingRole] = useState<string | null>(null);

	const query = "scopeType=" + scope.type + "&scopeId=" + scope.id;

	const memberList = useApiResource<Member[]>("/members?" + query);
	const invitationList = useApiResource<Invitation[]>("/invitations?" + query);

	const members = useMemo(() => memberList.data ?? [], [memberList.data]);

	const invitations = useMemo(() => invitationList.data ?? [], [invitationList.data]);

	const loading = memberList.isLoading || invitationList.isLoading;
	const loadFailure = memberList.error ?? invitationList.error;
	const loadError = !memberList.data || !invitationList.data ? (loadFailure ? message(loadFailure, "Members unavailable") : "") : "";
	const isRefreshing = memberList.isRefreshing || invitationList.isRefreshing;
	const refreshMembers = memberList.refresh;
	const refreshInvitations = invitationList.refresh;

	/** The latest grants, read directly, so a role change is saved against the current version. */
	const read = useCallback(async () => ({ rows: await api<Member[]>("/members?" + query) }), [query]);

	const refresh = useCallback(async () => {
		await Promise.all([refreshMembers(), refreshInvitations()]);
	}, [refreshMembers, refreshInvitations]);

	async function retry() {
		await refresh();
	}

	const rows: Row[] = useMemo(
		() => [
			...invitations.map((invitation) => ({ kind: "invitation" as const, id: "invitation:" + invitation.id, invitation })),
			...members.map((member) => ({
				kind: "member" as const,
				id: member.user_id,
				member,
				access: scope.type !== "instance" && member.version === null ? ("inherited" as const) : ("direct" as const),
			})),
		],
		[invitations, members, scope.type],
	);

	const counts = {
		all: rows.length,
		direct: rows.filter((row) => row.kind === "member" && row.access === "direct").length,
		inherited: rows.filter((row) => row.kind === "member" && row.access === "inherited").length,
		invited: invitations.length,
	};

	// The access tabs only help when the list mixes kinds of access; one kind needs no filter.
	const showTabs = [counts.direct, counts.inherited, counts.invited].filter((count) => count > 0).length > 1;
	const activeTab = showTabs ? tab : "all";

	const visible = rows.filter((row) => activeTab === "all" || (activeTab === "invited" ? row.kind === "invitation" : row.kind === "member" && row.access === activeTab));

	/** Saves a role and its preset permissions; the previous grant comes back with Undo. */
	async function applyRole(userId: string, role: string, permissions: Permission[]) {
		const fresh = await read();
		const member = fresh.rows.find((item) => item.user_id === userId);
		await api("/members", {
			method: "PUT",
			version: member?.version ?? undefined,
			json: {
				scope,
				userId,
				role,
				permissions,
			},
		});
		await refresh();
	}

	async function changeRole(member: Member, role: string) {
		if (role === member.role_preset) return;
		const previous = { role: member.role_preset, permissions: member.permissions };
		setSavingRole(member.user_id);
		try {
			await api("/members", {
				method: "PUT",
				version: member.version ?? undefined,
				json: {
					scope,
					userId: member.user_id,
					role,
					permissions: me.roles[role] ?? [],
				},
			});
			await refresh();
			notify.done(`${member.name} is now ${role === "admin" || role === "operator" ? "an" : "a"} ${roleLabels[role]}`, {
				undo: () =>
					void applyRole(member.user_id, previous.role, previous.permissions).catch((cause) => {
						notify.failed("Couldn't undo the role change", { description: message(cause, "Try again.") });
					}),
			});
		} catch (cause) {
			notify.failed("Couldn't change the role", { description: message(cause, "Try again."), retry: () => void changeRole(member, role) });
		} finally {
			setSavingRole(null);
		}
	}

	async function revoke() {
		if (!revoking) return;
		try {
			await api("/invitations/" + revoking.id, { method: "DELETE" });
			await refresh();
		} catch (cause) {
			notify.failed("Couldn't revoke the invitation", { description: message(cause, "Try again.") });
			throw cause;
		}
	}

	function grantScopeName(grant: Invitation["grants"][number]) {
		if (grant.scope.type === scope.type && grant.scope.id === scope.id) return scopeName;
		if (grant.scope.type === "project") return projects.find((project) => project.id === grant.scope.id)?.name ?? "Project";
		if (grant.scope.type === "workspace") return workspaces.find((workspace) => workspace.id === grant.scope.id)?.name ?? "Workspace";

		return scopeNouns[grant.scope.type];
	}

	function renderRole(row: Row) {
		if (row.kind === "invitation") {
			const roles = [...new Set(row.invitation.grants.map((grant) => roleLabels[grant.role] ?? grant.role))];

			return <span className='truncate'>{roles.join(", ")}</span>;
		}

		const { member } = row;

		if (row.access === "inherited")
			return (
				<Tooltip delay={300}>
					<Tooltip.Trigger className='text-muted inline-flex min-w-0 items-center gap-1.5'>
						<IconLock size={14} aria-hidden='true' className='shrink-0' />
						<span className='truncate'>Inherited</span>
					</Tooltip.Trigger>
					<Tooltip.Content>Set in {parents.map((parent) => parent.name).join(" or ")}</Tooltip.Content>
				</Tooltip>
			);

		if (member.role_preset === "owner") return <span>Owner</span>;

		return <RoleSelect member={member} isDisabled={savingRole === member.user_id} onChange={(role) => void changeRole(member, role)} />;
	}

	function renderAccess(row: Row) {
		if (row.kind === "invitation") {
			const names = row.invitation.grants.map(grantScopeName);

			return (
				<span className='flex min-w-0 flex-col'>
					<span className='text-accent truncate text-sm font-medium'>Invited</span>
					<span className='text-muted truncate text-xs'>
						Expires {formatDate(row.invitation.expires_at)}
						{names.length > 0 && names[0] !== scopeName ? ` · ${names.join(", ")}` : ""}
					</span>
				</span>
			);
		}

		if (row.access === "inherited") return <InheritedFrom parents={parents} />;

		return (
			<span className='flex min-w-0 items-center gap-1.5 text-sm'>
				<span className='shrink-0'>Direct</span>
				{scope.type !== "instance" && current && (
					<>
						<span className='text-muted'>·</span>
						<ScopeName type={current.type} name={current.name} />
					</>
				)}
			</span>
		);
	}

	function menuItems(row: Row): RowMenuItem[] {
		if (row.kind === "invitation")
			return [
				{
					id: "revoke",
					label: "Revoke invitation",
					danger: true,
					onAction: () => setRevoking(row.invitation),
				},
			];

		const items: RowMenuItem[] = [
			{
				id: "permissions",
				label: "Edit permissions",
				description: row.access === "inherited" ? `Adds access in ${scopeName}` : undefined,
				onAction: () => setEditing(row.member),
			},
		];

		if (row.access === "inherited") for (const parent of parents) items.push({ id: "open-" + parent.id, label: `Open in ${parent.name}`, href: parent.href + "/members" });

		return items;
	}

	const columns: ResourceColumn<Row>[] = [
		{
			id: "person",
			label: "Person",
			render: (row) => (row.kind === "invitation" ? <PersonCell name={row.invitation.email} detail='Invitation pending' /> : <PersonCell name={row.member.name} detail={row.member.email} you={row.member.user_id === me.user.id} />),
		},
		{
			id: "role",
			label: "Role",
			width: 180,
			render: renderRole,
		},
		{
			id: "access",
			label: "Access",
			width: 260,
			render: renderAccess,
		},
	];

	const title = scope.type === "instance" ? "Instance members" : "Members";

	const inviteButton = (
		<Button onPress={() => setInviting(true)}>
			<IconUserPlus size={18} aria-hidden='true' />
			Invite member
		</Button>
	);

	return (
		<Page
			title={title}
			description={`People with access to ${scopeName}`}
			actions={
				!loading && !loadError ? (
					<>
						<RefreshHint isRefreshing={isRefreshing} />
						{inviteButton}
					</>
				) : undefined
			}
		>
			{loading ? (
				<ResourceTable label='Members' rows={[]} getId={(row: Row) => row.id} columns={columns} mobile={() => ({ title: "" })} isLoading />
			) : loadError ? (
				<ErrorState title='Members unavailable' description={loadError} retryLabel='Retry loading members' onRetry={() => void retry()} />
			) : rows.length === 0 ? (
				<EmptyState title='No members yet' description={`Invite people to work in ${scopeName}.`} icon={<IconUsers aria-hidden='true' />} action={inviteButton} />
			) : (
				<div className='flex min-w-0 flex-col gap-4'>
					{showTabs && <QuickTabs label='Filter members by access' value={activeTab} onChange={(value) => setTab(value as AccessTab)} tabs={[{ id: "all", label: "All", count: counts.all }, { id: "direct", label: "Direct", count: counts.direct }, ...(scope.type === "instance" ? [] : [{ id: "inherited", label: "Inherited", count: counts.inherited }]), { id: "invited", label: "Invited", count: counts.invited }]} />}
					<ResourceTable
						label={activeTab === "invited" ? "Pending invitations" : "Members"}
						rows={visible}
						getId={(row) => row.id}
						columns={columns}
						renderMenu={(row) => <RowMenu label={"Actions for " + (row.kind === "invitation" ? row.invitation.email : row.member.name)} items={menuItems(row)} />}
						mobile={(row) => ({
							leading: <Avatar size='sm'>{<Avatar.Fallback>{initials(row.kind === "invitation" ? row.invitation.email : row.member.name)}</Avatar.Fallback>}</Avatar>,
							title: row.kind === "invitation" ? row.invitation.email : row.member.name,
							meta: row.kind === "invitation" ? "Invited" : row.access === "inherited" ? "Inherited" : (roleLabels[row.member.role_preset] ?? row.member.role_preset),
							detail: row.kind === "invitation" ? `Expires ${formatDate(row.invitation.expires_at)}` : row.access === "inherited" ? `From ${parents.map((parent) => parent.name).join(" or ")}` : `Direct · ${scopeName}`,
						})}
						empty={<EmptyState title={activeTab === "invited" ? "No pending invitations" : activeTab === "inherited" ? "Nobody inherits access" : "No direct members"} description={activeTab === "inherited" ? `Access set in ${parents.map((parent) => parent.name).join(" or ") || "a parent"} shows here.` : "Switch to All to see everyone."} />}
					/>
				</div>
			)}

			<InviteDialog
				isOpen={inviting}
				onClose={() => setInviting(false)}
				scope={scope}
				scopeName={scopeName}
				held={held}
				onSent={async () => {
					await refresh();
				}}
			/>

			<PermissionsDialog
				member={editing}
				scope={scope}
				held={held}
				onClose={() => setEditing(null)}
				onSaved={async (member) => {
					await refresh();
					notify.done(`Permissions saved for ${member.name}`);
				}}
			/>

			<ConfirmDialog isOpen={revoking !== null} onClose={() => setRevoking(null)} title={`Revoke the invitation for ${revoking?.email ?? ""}?`} confirmLabel='Revoke invitation' onConfirm={revoke}>
				The invitation link stops working. You can invite them again later.
			</ConfirmDialog>
		</Page>
	);
}

function PersonCell({ name, detail, you = false }: { name: string; detail: string; you?: boolean }) {
	return (
		<span className='flex min-w-0 items-center gap-3'>
			<Avatar size='sm' className='shrink-0'>
				<Avatar.Fallback>{initials(name)}</Avatar.Fallback>
			</Avatar>
			<span className='flex min-w-0 flex-col'>
				<span className='flex min-w-0 items-center gap-2'>
					<span className='truncate font-medium'>{name}</span>
					{you && <YouChip />}
				</span>
				<span className='text-muted truncate text-xs'>{detail}</span>
			</span>
		</span>
	);
}

function InheritedFrom({ parents }: { parents: ScopeLevel[] }) {
	if (parents.length === 1)
		return (
			<span className='flex min-w-0 items-center gap-1.5 text-sm'>
				<span className='text-muted shrink-0'>Inherited from</span>
				<ScopeName type={parents[0].type} name={parents[0].name} href={parents[0].href + "/members"} />
			</span>
		);

	return (
		<Tooltip delay={300}>
			<Tooltip.Trigger className='flex min-w-0 items-center gap-1.5 text-sm'>
				<span className='text-muted shrink-0'>Inherited from</span>
				<span className='truncate'>{parents.map((parent) => parent.name).join(" or ")}</span>
			</Tooltip.Trigger>
			<Tooltip.Content>Access set in {parents.map((parent) => parent.name).join(" or ")}. Open the row menu to go there.</Tooltip.Content>
		</Tooltip>
	);
}

/** The inline role choice for a direct member. Saves on choose. */
function RoleSelect({ member, isDisabled, onChange }: { member: Member; isDisabled: boolean; onChange: (role: string) => void }) {
	const value = inlineRoles.includes(member.role_preset) ? member.role_preset : member.role_preset === "custom" ? "custom" : null;

	return (
		<Select aria-label={"Role for " + member.name} variant='secondary' className='w-36' value={value} placeholder='No role' isDisabled={isDisabled} onChange={(key) => key && onChange(String(key))}>
			<Select.Trigger>
				<Select.Value className='truncate' />
				<Select.Indicator />
			</Select.Trigger>
			<Select.Popover>
				<ListBox disabledKeys={["custom"]}>
					{[...inlineRoles, ...(member.role_preset === "custom" ? ["custom"] : [])].map((role) => (
						<ListBox.Item key={role} id={role} textValue={roleLabels[role]}>
							{roleLabels[role]}
							<ListBox.ItemIndicator />
						</ListBox.Item>
					))}
				</ListBox>
			</Select.Popover>
		</Select>
	);
}

type InviteDialogProps = {
	isOpen: boolean;
	onClose: () => void;
	scope: ScopeRef;
	scopeName: string;
	held: Permission[];
	onSent: () => Promise<void>;
};

function InviteDialog({ isOpen, onClose, scope, scopeName, held, onSent }: InviteDialogProps) {
	const { me, projects, workspaces } = useDashboard();

	const [emails, setEmails] = useState<string[]>([]);
	const [draft, setDraft] = useState("");
	const [emailError, setEmailError] = useState("");
	const [role, setRole] = useState("viewer");
	const [selected, setSelected] = useState<Permission[]>(me.roles.viewer ?? []);
	const [access, setAccess] = useState<"scope" | "projects">(scope.type === "instance" ? "projects" : "scope");
	const [projectIds, setProjectIds] = useState<string[]>([]);
	const [projectError, setProjectError] = useState("");
	const [busy, setBusy] = useState(false);

	const assignable = projects.filter((project) => project.permissions.includes("members.manage") && (scope.type === "instance" || (scope.type === "organization" && project.organization_id === scope.id) || (scope.type === "workspace" && project.workspace_id === scope.id)));
	const byWorkspace = [...new Set(assignable.map((project) => project.workspace_id))].map((id) => ({ id, name: workspaces.find((workspace) => workspace.id === id)?.name ?? "Workspace", projects: assignable.filter((project) => project.workspace_id === id) }));

	function reset() {
		setEmails([]);
		setDraft("");
		setEmailError("");
		setRole("viewer");
		setSelected(me.roles.viewer ?? []);
		setAccess(scope.type === "instance" ? "projects" : "scope");
		setProjectIds([]);
		setProjectError("");
	}

	function close() {
		if (busy) return;
		reset();
		onClose();
	}

	/** Moves typed or pasted addresses into chips; keeps the invalid ones in the field. */
	function absorb(text: string, final = false) {
		const parts = text.split(/[\s,;]+/);
		const rest = final ? "" : (parts.pop() ?? "");
		const candidates = parts.map((part) => part.trim()).filter(Boolean);
		const valid = candidates.filter((part) => emailPattern.test(part));
		const invalid = candidates.filter((part) => !emailPattern.test(part));
		if (final && rest) (emailPattern.test(rest) ? valid : invalid).push(rest);
		setEmails((previous) => [...new Set([...previous, ...valid.map((item) => item.toLowerCase())])]);
		setDraft([...invalid, rest].filter(Boolean).join(", "));
		setEmailError(invalid.length ? `Check this address: ${invalid[0]}` : "");
	}

	function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
		if (event.key === "Enter" && draft.trim()) {
			event.preventDefault();
			absorb(draft, true);
		} else if (event.key === "Backspace" && !draft && emails.length) setEmails((previous) => previous.slice(0, -1));
	}

	const pending = draft.trim() && emailPattern.test(draft.trim()) ? [...emails, draft.trim().toLowerCase()] : emails;

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const recipients = [...new Set(pending)];
		if (!recipients.length) {
			setEmailError(draft.trim() ? `Check this address: ${draft.trim()}` : "Enter at least one email address.");

			return;
		}

		if (access === "projects" && scope.type !== "project" && projectIds.length === 0) {
			setProjectError("Choose at least one project.");

			return;
		}

		const targets: ScopeRef[] = access === "projects" && scope.type !== "project" ? projectIds.map((id) => ({ type: "project", id })) : [scope];
		const permissions = role === "custom" ? selected : (me.roles[role] ?? []);
		setBusy(true);
		const failed: string[] = [];
		let reason = "";
		for (const email of recipients) {
			try {
				await api("/invitations", { method: "POST", json: { scope, email, grants: targets.map((target) => ({ scope: target, role, permissions })) } });
			} catch (cause) {
				failed.push(email);
				reason = message(cause, "Try again.");
			}
		}

		setBusy(false);
		await onSent().catch(() => undefined);
		if (failed.length) {
			setEmails(failed);
			setDraft("");
			notify.failed(failed.length === 1 ? `Couldn't invite ${failed[0]}` : `Couldn't send ${pluralize(failed.length, "invitation")}`, { description: reason });

			return;
		}

		reset();
		onClose();
	}

	const count = pending.length;
	const roleOptions = [...(held.includes("ownership.transfer") ? ["owner"] : []), "admin", "operator", "viewer", "custom"];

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
							<Modal.Heading className='truncate'>Invite to {scopeName}</Modal.Heading>
						</Modal.Header>
						<Modal.Body className='min-h-0 overflow-y-auto'>
							<Form id='invite-members' className='flex flex-col gap-5' onSubmit={(event) => void submit(event)} validationBehavior='aria'>
								<TextField value={draft} onChange={(value) => (/[\s,;]/.test(value) ? absorb(value) : (setDraft(value), setEmailError("")))} isInvalid={Boolean(emailError)} onBlur={() => draft.trim() && absorb(draft, true)}>
									<Label>Email addresses</Label>
									{emails.length > 0 && (
										<TagGroup aria-label='Invited email addresses' size='sm' onRemove={(keys) => setEmails((previous) => previous.filter((email) => !keys.has(email)))}>
											<TagGroup.List className='flex flex-wrap gap-1'>
												{emails.map((email) => (
													<Tag key={email} id={email} textValue={email}>
														<span className='max-w-56 truncate'>{email}</span>
														<Tag.RemoveButton aria-label={"Remove " + email} />
													</Tag>
												))}
											</TagGroup.List>
										</TagGroup>
									)}
									<PlainInput variant='secondary' type='email' name='email' placeholder='name@example.com' onKeyDown={onKeyDown} aria-label='Email address' />
									{emailError ? <FieldError>{emailError}</FieldError> : <p className='text-muted text-xs'>Separate with commas or press Enter.</p>}
								</TextField>

								<OptionCards
									label='Role'
									value={role}
									onChange={(next) => {
										setRole(next);
										if (next !== "custom") setSelected(me.roles[next] ?? []);
									}}
									options={roleOptions.map((id) => ({ id, title: roleLabels[id], description: roleDescriptions[id] }))}
								/>

								{role === "custom" && <PermissionChecklist label='Permissions' available={held} selected={selected} onChange={(permission, checked) => setSelected((previous) => (checked ? [...new Set([...previous, permission])] : previous.filter((item) => item !== permission)))} />}

								{scope.type !== "project" && (
									<div className='flex min-w-0 flex-col gap-3'>
										<Label id='invite-access-label'>Access</Label>
										<Tabs selectedKey={access} onSelectionChange={(key) => (setAccess(key === "projects" ? "projects" : "scope"), setProjectError(""))} variant='secondary'>
											<Tabs.ListContainer className='w-full'>
												<Tabs.List aria-labelledby='invite-access-label' className='w-full'>
													<Tabs.Tab id='scope' className='min-w-0 flex-1'>
														<span className='truncate'>Entire {scopeNouns[scope.type]}</span>
														<Tabs.Indicator />
													</Tabs.Tab>
													<Tabs.Tab id='projects' className='min-w-0 flex-1'>
														<span className='truncate'>Selected projects</span>
														<Tabs.Indicator />
													</Tabs.Tab>
												</Tabs.List>
											</Tabs.ListContainer>
										</Tabs>
										{access === "projects" && (
											<div className='flex min-w-0 flex-col gap-3' role='group' aria-label='Projects'>
												{byWorkspace.map((workspace) => (
													<div key={workspace.id} className='flex min-w-0 flex-col gap-1.5'>
														<p className='text-muted truncate text-xs font-medium tracking-wide uppercase'>{workspace.name}</p>
														{workspace.projects.map((project) => (
															<Checkbox
																variant='secondary'
																key={project.id}
																isSelected={projectIds.includes(project.id)}
																onChange={(checked) => {
																	setProjectError("");
																	setProjectIds((previous) => (checked ? [...previous, project.id] : previous.filter((id) => id !== project.id)));
																}}
															>
																<Checkbox.Content className='min-w-0'>
																	<Checkbox.Control>
																		<Checkbox.Indicator />
																	</Checkbox.Control>
																	<Label className='truncate'>{project.name}</Label>
																</Checkbox.Content>
															</Checkbox>
														))}
													</div>
												))}
												{!assignable.length && <p className='text-muted text-sm'>No projects you can manage.</p>}
												{projectError && <p className='text-danger text-xs'>{projectError}</p>}
											</div>
										)}
									</div>
								)}
							</Form>
						</Modal.Body>
						<DialogFooter form='invite-members' busy={busy} submitLabel={count > 1 ? `Send ${count} invitations` : "Send invitation"} onCancel={close} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

type PermissionsDialogProps = {
	member: Member | null;
	scope: ScopeRef;
	held: Permission[];
	onClose: () => void;
	onSaved: (member: Member) => Promise<void>;
};

function PermissionsDialog({ member, scope, held, onClose, onSaved }: PermissionsDialogProps) {
	const { me } = useDashboard();

	const [role, setRole] = useState("viewer");
	const [selected, setSelected] = useState<Permission[]>([]);
	const [busy, setBusy] = useState(false);
	const [shown, setShown] = useState<string | null>(null);

	if (member && shown !== member.user_id) {
		setShown(member.user_id);
		setRole(["owner", "admin", "operator", "viewer", "custom"].includes(member.role_preset) ? member.role_preset : "custom");
		setSelected(member.permissions);
	}

	function close() {
		if (busy) return;
		setShown(null);
		onClose();
	}

	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!member) return;
		setBusy(true);
		try {
			await api("/members", {
				method: "PUT",
				version: member.version ?? undefined,
				json: {
					scope,
					userId: member.user_id,
					role,
					permissions: selected,
				},
			});
			setBusy(false);
			setShown(null);
			onClose();
			await onSaved(member);
		} catch (cause) {
			setBusy(false);
			notify.failed("Couldn't save permissions", { description: message(cause, "Try again.") });
		}
	}

	return (
		<Modal
			isOpen={member !== null}
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<Modal.Backdrop>
				<Modal.Container placement='auto' size='lg'>
					<Modal.Dialog className='flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading className='truncate'>Permissions for {member?.name}</Modal.Heading>
						</Modal.Header>
						<Modal.Body className='min-h-0 overflow-y-auto'>
							<Form id='member-permissions' className='flex flex-col gap-5' onSubmit={(event) => void save(event)}>
								<Select
									variant='secondary'
									fullWidth
									aria-label='Role preset'
									value={role}
									onChange={(key) => {
										const next = String(key ?? "");
										setRole(next);
										if (next !== "custom") setSelected(me.roles[next] ?? []);
									}}
								>
									<Label>Role preset</Label>
									<Select.Trigger>
										<Select.Value />
										<Select.Indicator />
									</Select.Trigger>
									<Select.Popover>
										<ListBox>
											{["owner", "admin", "operator", "viewer", "custom"].map((id) => (
												<ListBox.Item key={id} id={id} textValue={roleLabels[id]}>
													<span className='flex min-w-0 flex-col'>
														<span>{roleLabels[id]}</span>
														<span className='text-muted text-xs'>{roleDescriptions[id]}</span>
													</span>
													<ListBox.ItemIndicator />
												</ListBox.Item>
											))}
										</ListBox>
									</Select.Popover>
								</Select>
								<PermissionChecklist
									label='Permissions'
									available={held}
									locked={member?.inherited_permissions ?? []}
									selected={selected}
									isDisabled={role === "owner"}
									onChange={(permission, checked) => {
										setRole("custom");
										setSelected((previous) => (checked ? [...new Set([...previous, permission])] : previous.filter((item) => item !== permission)));
									}}
								/>
							</Form>
						</Modal.Body>
						<DialogFooter form='member-permissions' busy={busy} submitLabel='Save permissions' onCancel={close} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
