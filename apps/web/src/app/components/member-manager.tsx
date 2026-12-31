"use client";

import { useCallback, useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import { Avatar, Button, Checkbox, CheckboxGroup, FieldError, Form, Label, Link as HeroLink, ListBox, Modal, Select, Tabs, Tag, TagGroup, TextField, Tooltip } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { IconLock, IconUserPlus, IconUsers } from "@tabler/icons-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDashboard, useEdition } from "@components/shell/dashboard-context";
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
import { pluralize } from "@lib/format";
import { RelativeTime } from "@components/ui/relative-time";
import { StatusChip } from "@components/ui/status-chip";
import { EditionLink } from "@components/edition-link";
import { includesEdition, roleEdition, type Edition } from "@contracts/editions";
import type { Permission } from "@contracts/permissions";
import type { ScopeRef } from "@domain/authorization";

type Member = {
	user_id: string;
	name: string;
	email: string;
	role_preset: string;
	permissions: Permission[];
	inherited_permissions: Permission[];
	/** The strongest role a parent scope gives this person, and where it is set. */
	inherited_role: string | null;
	inherited_from: { type: ScopeRef["type"]; id: string } | null;
	version: number | null;
};

type Invitation = {
	id: string;
	email: string;
	expires_at: string;
	expired?: boolean;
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

/** One line per role, matching the presets in `rolePermissions` and docs/permissions.md. */
const roleDescriptions: Record<string, string> = {
	owner: "Everything, including transferring ownership",
	admin: "Everything except transferring ownership",
	operator: "Read events and payloads, replay, pause routes, read and test code",
	viewer: "See routes, events and alerts, not payloads",
	custom: "Pick individual permissions",
};

const rolesGuideUrl = "https://github.com/payloadbay/payloadbay/blob/master/docs/permissions.md#roles-and-access";

const inlineRoles = ["admin", "operator", "viewer"];

/** The roles this person may hand out: only what the edition includes, Owner only with ownership transfer and always last. */
function roleOptions(held: readonly Permission[], edition: Edition) {
	return [...["admin", "operator", "viewer", "custom"].filter((role) => includesEdition(edition, roleEdition(role))), ...(held.includes("ownership.transfer") ? ["owner"] : [])];
}

type EditionNoteProps = {
	edition: Edition;
	basis: "plan" | "license";
	billingHref?: string;
	canGive: boolean;
};

/** Says which roles are missing and why, so a short list does not look broken. */
function EditionNote({ edition, basis, billingHref, canGive }: EditionNoteProps) {
	if (includesEdition(edition, "enterprise")) return null;
	const needed = basis === "plan" ? "the Business plan" : "a Business license";
	const missing = includesEdition(edition, "business") ? `Custom permissions need ${basis === "plan" ? "the Enterprise plan" : "an Enterprise license"}.` : canGive ? `Admin, Operator and Viewer need ${needed}.` : `Without ${needed}, only owners can give access.`;

	return (
		<p className='text-muted text-xs'>
			{missing} <EditionLink basis={basis} billingHref={billingHref} className='text-xs' />
		</p>
	);
}

function article(role: string) {
	return role === "admin" || role === "operator" || role === "owner" ? "an" : "a";
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function initials(name: string) {
	const parts = name.trim().split(/\s+/).filter(Boolean);

	return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

function message(cause: unknown, fallback: string) {
	return cause instanceof Error ? cause.message : fallback;
}

/** Members of a scope: direct, inherited and invited people in one list. Everyone who can see the scope sees it; only `members.manage` changes it. */
export function MemberManager({ scope: chosen, held: chosenHeld }: { scope?: ScopeRef; held?: Permission[] }) {
	const { me, projects, workspaces, reload } = useDashboard();
	const router = useRouter();

	/** Your own access changed: refresh what the shell knows and go somewhere you can still open. */
	async function leaveTo() {
		await reload().catch(() => undefined);
		router.push("/");
	}

	const scope = useMemo(() => chosen ?? { type: "instance" as const, id: me.instanceId }, [chosen, me.instanceId]);

	const { edition } = useEdition(scope);

	const held = chosenHeld ?? me.permissions;
	const canManage = held.includes("members.manage");

	const lineage = useScopeLineage(scope.type === "instance" ? "instance" : scope.type, scope.id);

	const current = lineage.at(-1);
	const parents = scope.type === "instance" ? [] : lineage.slice(0, -1);
	const scopeName = scope.type === "instance" ? "Payload Bay" : (current?.name ?? scopeNouns[scope.type]);

	const [tab, setTab] = useState<AccessTab>("all");
	const [editing, setEditing] = useState<Member | null>(null);
	const [inviting, setInviting] = useState(false);
	const [revoking, setRevoking] = useState<Invitation | null>(null);
	const [removing, setRemoving] = useState<Member | null>(null);
	const [savingRole, setSavingRole] = useState<string | null>(null);

	const query = "scopeType=" + scope.type + "&scopeId=" + scope.id;

	const memberList = useApiResource<Member[]>("/members?" + query);
	// Pending invitations are an admin concern; people who can only read the list don't load them.
	const invitationList = useApiResource<Invitation[]>(canManage ? "/invitations?" + query : null);

	const members = useMemo(() => memberList.data ?? [], [memberList.data]);

	const invitations = useMemo(() => invitationList.data ?? [], [invitationList.data]);

	const loading = memberList.isLoading || (canManage && invitationList.isLoading);
	const loadFailure = memberList.error ?? (canManage ? invitationList.error : null);
	const loadError = !memberList.data || (canManage && !invitationList.data) ? (loadFailure ? message(loadFailure, "Members unavailable") : "") : "";
	const isRefreshing = memberList.isRefreshing || invitationList.isRefreshing;
	const refreshMembers = memberList.refresh;
	const refreshInvitations = invitationList.refresh;

	/** The latest grants, read directly, so a role change is saved against the current version. */
	const read = useCallback(async () => ({ rows: await api<Member[]>("/members?" + query) }), [query]);

	const refresh = useCallback(async () => {
		await Promise.all([refreshMembers(), canManage ? refreshInvitations() : undefined]);
	}, [refreshMembers, refreshInvitations, canManage]);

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

	const owners = members.filter((member) => member.role_preset === "owner" || member.inherited_role === "owner");
	const askName = owners.find((member) => member.user_id !== me.user.id)?.name;

	function parentName(ref: Member["inherited_from"]) {
		return (ref && parents.find((parent) => parent.type === ref.type && parent.id === ref.id)?.name) ?? parents.map((parent) => parent.name).join(" or ");
	}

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
			notify.done(`${member.name} is now ${article(role)} ${roleLabels[role]}`, {
				undo: !includesEdition(edition, roleEdition(previous.role))
					? undefined
					: () =>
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

	async function resend(invitation: Invitation) {
		try {
			const sent = await api<{ url: string }>("/invitations/" + invitation.id + "/resend", { method: "POST" });
			await refresh();
			notify.done(`Invitation sent again to ${invitation.email}`, { description: "The earlier link no longer works.", action: { label: "Copy link", onPress: () => void copyLink(sent.url) } });
		} catch (cause) {
			notify.failed("Couldn't resend the invitation", { description: message(cause, "Try again."), retry: () => void resend(invitation) });
		}
	}

	/** Removes a direct grant. Undo restores it, except when you removed yourself and can no longer manage members. */
	async function remove() {
		if (!removing) return;
		const member = removing;
		const self = member.user_id === me.user.id;
		try {
			await api("/members", { method: "DELETE", version: member.version ?? undefined, json: { scope, userId: member.user_id } });
		} catch (cause) {
			notify.failed(self ? `Couldn't leave ${scopeName}` : `Couldn't remove ${member.name}`, { description: message(cause, "Try again.") });
			throw cause;
		}

		if (self) {
			await leaveTo();

			return;
		}

		// Confirm at once; the list refreshes behind the toast, so a slow reload can't delay or swallow it.
		notify.done(`${member.name} was removed from ${scopeName}`, {
			undo: !includesEdition(edition, roleEdition(member.role_preset))
				? undefined
				: () =>
						void applyRole(member.user_id, member.role_preset, member.permissions).catch((cause) => {
							notify.failed("Couldn't restore the access", { description: message(cause, "Try again.") });
						}),
		});
		void refresh();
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
						<span className='truncate'>{roleLabels[member.inherited_role ?? ""] ?? "Inherited"}</span>
					</Tooltip.Trigger>
					<Tooltip.Content>Set in {parentName(member.inherited_from)}</Tooltip.Content>
				</Tooltip>
			);

		// Your own role and read-only lists show the role as text; changing your own role goes through the row menu.
		if (member.role_preset === "owner" || !canManage || member.user_id === me.user.id || !includesEdition(edition, "business")) return <span className='truncate'>{roleLabels[member.role_preset] ?? member.role_preset}</span>;

		return <RoleSelect member={member} isDisabled={savingRole === member.user_id} onChange={(role) => void changeRole(member, role)} />;
	}

	function renderAccess(row: Row) {
		if (row.kind === "invitation") {
			const names = row.invitation.grants.map(grantScopeName);

			return (
				<span className='flex min-w-0 items-center gap-2'>
					<StatusChip domain='access' status={row.invitation.expired ? "expired" : "pending"} />
					<span className='text-muted min-w-0 truncate text-xs'>
						{row.invitation.expired ? "Expired " : "Expires "}
						<RelativeTime value={row.invitation.expires_at} />
						{names.length > 0 && names[0] !== scopeName ? ` · ${names.join(", ")}` : ""}
					</span>
				</span>
			);
		}

		if (row.access === "inherited") return <InheritedFrom parents={parents} />;

		const stronger = row.member.inherited_role && (roleRank[row.member.inherited_role] ?? 0) > (roleRank[row.member.role_preset] ?? 0);

		return (
			<span className='flex min-w-0 items-center gap-1.5 text-sm'>
				<span className='shrink-0'>Direct</span>
				{scope.type !== "instance" && current && (
					<>
						<span className='text-muted'>·</span>
						<ScopeName type={current.type} name={current.name} />
					</>
				)}
				{stronger && (
					<span className='text-muted min-w-0 truncate'>
						· {roleLabels[row.member.inherited_role ?? ""]} via {parentName(row.member.inherited_from)}
					</span>
				)}
			</span>
		);
	}

	function menuItems(row: Row): RowMenuItem[] {
		if (row.kind === "invitation")
			return [
				{
					id: "resend",
					label: "Resend invitation",
					description: "Sends a new link that works for 7 days",
					onAction: () => void resend(row.invitation),
				},
				{
					id: "revoke",
					label: "Revoke invitation",
					danger: true,
					onAction: () => setRevoking(row.invitation),
				},
			];

		const self = row.member.user_id === me.user.id;
		const items: RowMenuItem[] = [];

		if (canManage)
			items.push({
				id: "permissions",
				label: self ? "Change your role" : "Edit permissions",
				description: row.access === "inherited" ? `Adds access in ${scopeName}` : undefined,
				onAction: () => setEditing(row.member),
			});

		if (row.access === "inherited") for (const parent of parents) items.push({ id: "open-" + parent.id, label: `Open in ${parent.name}`, href: parent.href + "/members" });

		if (row.access === "direct" && row.member.version !== null && (canManage || self))
			items.push({
				id: "remove",
				label: self ? `Leave ${scopeName}` : scope.type === "instance" ? "Remove instance role" : `Remove from ${scopeName}`,
				danger: true,
				onAction: () => setRemoving(row.member),
			});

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
			width: 280,
			render: renderAccess,
		},
	];

	const title = scope.type === "instance" ? "Instance members" : "Members";

	const inviteButton = canManage ? (
		<Button onPress={() => setInviting(true)}>
			<IconUserPlus size={18} aria-hidden='true' />
			Invite member
		</Button>
	) : undefined;

	const removingSelf = removing?.user_id === me.user.id;
	const inheritedNote = parents.length ? ` Access inherited from ${parents.map((parent) => parent.name).join(" or ")} stays.` : "";

	return (
		<Page
			title={title}
			description={canManage ? `People with access to ${scopeName}` : `People with access to ${scopeName}. ${askName ? `Ask ${askName} to change access.` : "Ask an owner or admin to change access."}`}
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
					{showTabs && <QuickTabs label='Filter members by access' value={activeTab} onChange={(value) => setTab(value as AccessTab)} tabs={[{ id: "all", label: "All", count: counts.all }, { id: "direct", label: "Direct", count: counts.direct }, ...(scope.type === "instance" ? [] : [{ id: "inherited", label: "Inherited", count: counts.inherited }]), ...(canManage ? [{ id: "invited", label: "Invited", count: counts.invited }] : [])]} />}
					<ResourceTable
						label={activeTab === "invited" ? "Pending invitations" : "Members"}
						rows={visible}
						getId={(row) => row.id}
						columns={columns}
						renderMenu={(row) => {
							const items = menuItems(row);

							return items.length ? <RowMenu label={"Actions for " + (row.kind === "invitation" ? row.invitation.email : row.member.name)} items={items} /> : null;
						}}
						mobile={(row) => ({
							leading: <Avatar size='sm'>{<Avatar.Fallback>{initials(row.kind === "invitation" ? row.invitation.email : row.member.name)}</Avatar.Fallback>}</Avatar>,
							title: row.kind === "invitation" ? row.invitation.email : row.member.name,
							meta: row.kind === "invitation" ? (row.invitation.expired ? "Expired" : "Invited") : row.access === "inherited" ? (roleLabels[row.member.inherited_role ?? ""] ?? "Inherited") : (roleLabels[row.member.role_preset] ?? row.member.role_preset),
							detail: row.kind === "invitation" ? <RelativeTime value={row.invitation.expires_at} /> : row.access === "inherited" ? `From ${parentName(row.member.inherited_from)}` : `Direct · ${scopeName}`,
						})}
						empty={<EmptyState title={activeTab === "invited" ? "No pending invitations" : activeTab === "inherited" ? "Nobody inherits access" : "No direct members"} description={activeTab === "inherited" ? `Access set in ${parents.map((parent) => parent.name).join(" or ") || "a parent"} shows here.` : "Switch to All to see everyone."} />}
					/>
				</div>
			)}

			{canManage && (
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
			)}

			<PermissionsDialog
				member={editing}
				scope={scope}
				held={held}
				isSelf={editing?.user_id === me.user.id}
				onClose={() => setEditing(null)}
				onSaved={async (member, keptManage) => {
					if (!keptManage) {
						await leaveTo();

						return;
					}

					await refresh();
					notify.done(`Permissions saved for ${member.name}`);
				}}
			/>

			<ConfirmDialog isOpen={revoking !== null} onClose={() => setRevoking(null)} title={`Revoke the invitation for ${revoking?.email ?? ""}?`} confirmLabel='Revoke invitation' onConfirm={revoke}>
				The invitation link stops working. You can invite them again later.
			</ConfirmDialog>

			<ConfirmDialog isOpen={removing !== null} onClose={() => setRemoving(null)} title={removingSelf ? `Leave ${scopeName}?` : scope.type === "instance" ? `Remove the instance role of ${removing?.name ?? ""}?` : `Remove ${removing?.name ?? ""} from ${scopeName}?`} confirmLabel={removingSelf ? `Leave ${scopeName}` : "Remove"} onConfirm={remove}>
				{scope.type === "instance" ? (removingSelf ? "You lose your instance role. Access to organizations, workspaces and projects stays." : "They lose their instance role. Access to organizations, workspaces and projects stays.") : removingSelf ? `You lose access to its events, code and secrets.${inheritedNote} Someone who manages members has to add you again.` : `They lose access to its events, code and secrets.${inheritedNote}`}
			</ConfirmDialog>
		</Page>
	);
}

async function copyLink(url: string) {
	try {
		await navigator.clipboard.writeText(url);
		notify.done("Invite link copied");
	} catch {
		notify.failed("Couldn't copy the link", { description: "Copy it from the invitation email instead." });
	}
}

const roleRank: Record<string, number> = {
	owner: 4,
	admin: 3,
	operator: 2,
	viewer: 1,
	custom: 0,
};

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

/** The inline role choice for a direct member. Saves on choose. A custom grant shows as text: it is edited in the permissions dialog. */
function RoleSelect({ member, isDisabled, onChange }: { member: Member; isDisabled: boolean; onChange: (role: string) => void }) {
	if (member.role_preset === "custom") return <span className='truncate'>{roleLabels.custom}</span>;
	const value = inlineRoles.includes(member.role_preset) ? member.role_preset : null;

	return (
		<Select aria-label={"Role for " + member.name} variant='secondary' className='w-36' value={value} placeholder='No role' isDisabled={isDisabled} onChange={(key) => key && onChange(String(key))}>
			<Select.Trigger>
				<Select.Value className='truncate' />
				<Select.Indicator />
			</Select.Trigger>
			<Select.Popover>
				<ListBox>
					{inlineRoles.map((role) => (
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

function CompareRolesLink() {
	return (
		<HeroLink href={rolesGuideUrl} target='_blank' rel='noreferrer' className='text-xs'>
			Compare roles
			<HeroLink.Icon />
		</HeroLink>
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
	const { edition, basis, billingHref } = useEdition(scope);

	const [emails, setEmails] = useState<string[]>([]);
	const [draft, setDraft] = useState("");
	const [emailError, setEmailError] = useState("");

	const roles = roleOptions(held, edition);
	const defaultRole = roles.includes("viewer") ? "viewer" : (roles[0] ?? "");

	const [chosenRole, setRole] = useState(defaultRole);
	const [selected, setSelected] = useState<Permission[]>(me.roles[defaultRole] ?? []);
	const [access, setAccess] = useState<"scope" | "projects">(scope.type === "instance" ? "projects" : "scope");
	const [projectIds, setProjectIds] = useState<string[]>([]);
	const [projectError, setProjectError] = useState("");
	const [busy, setBusy] = useState(false);

	// The edition can change while this page is open; fall back to a role that can still be given.
	const role = roles.includes(chosenRole) ? chosenRole : defaultRole;

	const assignable = projects.filter((project) => project.permissions.includes("members.manage") && (scope.type === "instance" || (scope.type === "organization" && project.organization_id === scope.id) || (scope.type === "workspace" && project.workspace_id === scope.id)));
	const byWorkspace = [...new Set(assignable.map((project) => project.workspace_id))].map((id) => ({ id, name: workspaces.find((workspace) => workspace.id === id)?.name ?? "Workspace", projects: assignable.filter((project) => project.workspace_id === id) }));

	function reset() {
		setEmails([]);
		setDraft("");
		setEmailError("");
		setRole(defaultRole);
		setSelected(me.roles[defaultRole] ?? []);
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
		const links: { email: string; url: string }[] = [];
		let reason = "";
		for (const email of recipients) {
			try {
				const sent = await api<{ url?: string }>("/invitations", { method: "POST", json: { scope, email, grants: targets.map((target) => ({ scope: target, role, permissions })) } });
				if (sent?.url) links.push({ email, url: sent.url });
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
		// The new rows show the invitations; the toast only offers the link for sharing in chat.
		if (links.length === 1) notify.done(`Invitation sent to ${links[0].email}`, { action: { label: "Copy link", onPress: () => void copyLink(links[0].url) } });
	}

	const count = pending.length;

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
											<CheckboxGroup
												aria-label='Projects'
												variant='secondary'
												value={projectIds}
												isInvalid={Boolean(projectError)}
												onChange={(values) => {
													setProjectError("");
													setProjectIds(values);
												}}
												className='flex min-w-0 flex-col gap-3'
											>
												{byWorkspace.map((workspace) => {
													const ids = workspace.projects.map((project) => project.id);
													const all = ids.every((id) => projectIds.includes(id));

													return (
														<div key={workspace.id} className='flex min-w-0 flex-col gap-1.5'>
															<div className='flex min-w-0 items-center justify-between gap-2'>
																<p className='min-w-0 truncate text-sm font-medium'>{workspace.name}</p>
																{ids.length > 1 && (
																	<Button size='sm' variant='ghost' onPress={() => (setProjectError(""), setProjectIds((previous) => (all ? previous.filter((id) => !ids.includes(id)) : [...new Set([...previous, ...ids])])))}>
																		{all ? "Clear" : "Select all"}
																	</Button>
																)}
															</div>
															{workspace.projects.map((project) => (
																<Checkbox variant='secondary' key={project.id} value={project.id}>
																	<Checkbox.Content className='min-w-0'>
																		<Checkbox.Control>
																			<Checkbox.Indicator />
																		</Checkbox.Control>
																		<Label className='truncate'>{project.name}</Label>
																	</Checkbox.Content>
																</Checkbox>
															))}
														</div>
													);
												})}
												{!assignable.length && (
													<p className='text-muted text-sm'>
														No projects you can manage here yet.{" "}
														{scope.type === "workspace" && (
															<Link href={`/workspaces/${scope.id}`} className='text-accent hover:underline'>
																Create a project
															</Link>
														)}
													</p>
												)}
												<FieldError className='min-h-4'>{projectError}</FieldError>
											</CheckboxGroup>
										)}
									</div>
								)}

								<div className='flex min-w-0 flex-col gap-1.5'>
									{roles.length > 0 && (
										<OptionCards
											label='Role'
											value={role}
											onChange={(next) => {
												setRole(next);
												if (next !== "custom") setSelected(me.roles[next] ?? []);
											}}
											options={roles.map((id) => ({ id, title: roleLabels[id], description: roleDescriptions[id] }))}
										/>
									)}
									<EditionNote edition={edition} basis={basis} billingHref={billingHref} canGive={roles.length > 0} />
									<CompareRolesLink />
								</div>

								{role === "custom" && <PermissionChecklist label='Permissions' scopeType={scope.type} available={held} selected={selected} onChange={(permission, checked) => setSelected((previous) => (checked ? [...new Set([...previous, permission])] : previous.filter((item) => item !== permission)))} />}
							</Form>
						</Modal.Body>
						<DialogFooter form='invite-members' busy={busy} isDisabled={roles.length === 0} submitLabel={count > 1 ? `Send ${count} invitations` : "Send invitation"} onCancel={close} />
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
	/** Your own row: saving can take away your own access, so the dialog says so and offers no Undo. */
	isSelf: boolean;
	onClose: () => void;
	/** `keptManage` is false when you just removed your own right to manage members. */
	onSaved: (member: Member, keptManage: boolean) => Promise<void>;
};

function PermissionsDialog({ member, scope, held, isSelf, onClose, onSaved }: PermissionsDialogProps) {
	const { me } = useDashboard();
	const { edition, basis, billingHref } = useEdition(scope);

	const [role, setRole] = useState("viewer");
	const [selected, setSelected] = useState<Permission[]>([]);
	const [busy, setBusy] = useState(false);
	const [shown, setShown] = useState<string | null>(null);

	const roles = roleOptions(held, edition);
	const canCustomize = includesEdition(edition, "enterprise");

	if (member && shown !== member.user_id) {
		setShown(member.user_id);
		if (member.role_preset in roleDescriptions) {
			setRole(member.role_preset);
			setSelected(member.permissions);
		} else {
			// No direct role yet: start from the smallest one that can be given here.
			const first = canCustomize ? "custom" : roles.includes("viewer") ? "viewer" : (roles[0] ?? "");
			setRole(first);
			setSelected(first === "custom" ? member.permissions : (me.roles[first] ?? []));
		}
	}

	function close() {
		if (busy) return;
		setShown(null);
		onClose();
	}

	const losesManage = isSelf && !selected.includes("members.manage") && !(member?.inherited_permissions ?? []).includes("members.manage");
	const givable = roles.length > 0;
	// The current role stays selectable even if it could not be given again.
	if (member && member.role_preset in roleDescriptions && !roles.includes(member.role_preset)) roles.push(member.role_preset);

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
			await onSaved(member, !losesManage);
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
							<Modal.Heading className='truncate'>{isSelf ? "Your role" : `Permissions for ${member?.name ?? ""}`}</Modal.Heading>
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
										// Going back to existing custom permissions that can't be edited here has to restore them unchanged.
										else if (!canCustomize) setSelected(member?.permissions ?? []);
									}}
								>
									<Label>Role preset</Label>
									<Select.Trigger>
										<Select.Value />
										<Select.Indicator />
									</Select.Trigger>
									<Select.Popover>
										<ListBox>
											{roles.map((id) => (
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
								<CompareRolesLink />
								<EditionNote edition={edition} basis={basis} billingHref={billingHref} canGive={givable} />
								{losesManage && <p className='text-warning text-sm'>You will lose access to members in this place. Another admin will have to restore it.</p>}
								<PermissionChecklist
									label='Permissions'
									scopeType={scope.type}
									available={held}
									locked={member?.inherited_permissions ?? []}
									selected={selected}
									isDisabled={role === "owner" || !canCustomize}
									onChange={(permission, checked) => {
										setRole("custom");
										setSelected((previous) => (checked ? [...new Set([...previous, permission])] : previous.filter((item) => item !== permission)));
									}}
								/>
							</Form>
						</Modal.Body>
						<DialogFooter form='member-permissions' busy={busy} isDisabled={roles.length === 0} variant={losesManage ? "danger" : "primary"} submitLabel={losesManage ? "Save and lose access" : "Save permissions"} onCancel={close} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
