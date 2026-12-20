"use client";

import type { ReactNode } from "react";
import { Checkbox, Chip, FieldError, Label, Tooltip } from "@heroui/react";
import { IconArrowUpRight, IconFolder, IconLock, IconRoute, IconServer, IconStack2 } from "@tabler/icons-react";
import Link from "next/link";
import { useDashboard } from "@components/shell/dashboard-context";
import { cn } from "@lib/cn";
import { permissionAppliesAt, permissionLabels, type Permission, type PermissionScopeType } from "@contracts/permissions";

/** Every scope a settings page can belong to, from the instance down to a single route. */
export type SettingsScopeType = "instance" | "organization" | "workspace" | "project" | "endpoint";

export type ScopeLevel = {
	type: SettingsScopeType;
	id: string;
	name: string;
	/** The scope's own overview page. */
	href: string;
};

const scopePaths: Record<Exclude<SettingsScopeType, "endpoint" | "instance">, string> = {
	organization: "/organizations/",
	workspace: "/workspaces/",
	project: "/projects/",
};

/** The scope's base URL; settings pages append their own segment ("/members"). */
export function scopeHref(type: SettingsScopeType, id: string, projectId?: string) {
	if (type === "instance") return "/organizations";
	if (type === "endpoint") return projectId ? `/projects/${projectId}/routes/${id}` : "#";

	return scopePaths[type] + id;
}

/** Plain noun for a scope type, used in sentences ("Entire workspace"). */
export const scopeNouns: Record<SettingsScopeType, string> = {
	instance: "instance",
	organization: "organization",
	workspace: "workspace",
	project: "project",
	endpoint: "route",
};

/**
 * The scope and its parents, organization first, using the names the signed-in
 * user can already see. Routes need their project, because the dashboard only
 * lists projects.
 */
export function useScopeLineage(type: SettingsScopeType, id: string, options: { projectId?: string; endpointName?: string } = {}): ScopeLevel[] {
	const { organizations, workspaces, projects } = useDashboard();

	if (type === "instance")
		return [
			{
				type,
				id,
				name: "Payload Bay",
				href: "/organizations",
			},
		];

	const projectId = type === "project" ? id : type === "endpoint" ? options.projectId : undefined;
	const project = projectId ? projects.find((item) => item.id === projectId) : undefined;
	const workspaceId = type === "workspace" ? id : project?.workspace_id;
	const workspace = workspaceId ? workspaces.find((item) => item.id === workspaceId) : undefined;
	const organizationId = type === "organization" ? id : (workspace?.organization_id ?? project?.organization_id);
	const organization = organizationId ? organizations.find((item) => item.id === organizationId) : undefined;

	const levels: ScopeLevel[] = [];

	if (organizationId)
		levels.push({
			type: "organization",
			id: organizationId,
			name: organization?.name ?? "Organization",
			href: scopeHref("organization", organizationId),
		});
	if (workspaceId && type !== "organization")
		levels.push({
			type: "workspace",
			id: workspaceId,
			name: workspace?.name ?? "Workspace",
			href: scopeHref("workspace", workspaceId),
		});
	if (projectId && (type === "project" || type === "endpoint"))
		levels.push({
			type: "project",
			id: projectId,
			name: project?.name ?? "Project",
			href: scopeHref("project", projectId),
		});
	if (type === "endpoint")
		levels.push({
			type,
			id,
			name: options.endpointName ?? "Route",
			href: scopeHref("endpoint", id, projectId),
		});

	return levels;
}

/** The scope's own icon, one per concept: the organization's initial, a stack, a folder, a route. */
type ScopeIconProps = {
	type: SettingsScopeType;
	name: string;
	className?: string;
};

export function ScopeIcon({ type, name, className }: ScopeIconProps) {
	if (type === "organization")
		return (
			<span aria-hidden='true' className={cn("bg-accent text-accent-foreground inline-flex size-4 shrink-0 items-center justify-center rounded text-[0.625rem] font-semibold uppercase", className)}>
				{name.trim().charAt(0) || "O"}
			</span>
		);

	const Icon = type === "workspace" ? IconStack2 : type === "project" ? IconFolder : type === "endpoint" ? IconRoute : IconServer;

	return <Icon size={16} aria-hidden='true' className={cn("text-muted shrink-0", className)} />;
}

/** A scope named with its icon, optionally linking to it. Long names truncate with a tooltip. */
type ScopeNameProps = {
	type: SettingsScopeType;
	name: string;
	href?: string;
	className?: string;
};

export function ScopeName({ type, name, href, className }: ScopeNameProps) {
	const content = (
		<>
			<ScopeIcon type={type} name={name} />
			<span className='min-w-0 truncate'>{name}</span>
		</>
	);

	return (
		<Tooltip delay={500}>
			<Tooltip.Trigger className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
				{href ? (
					<Link href={href} className='inline-flex min-w-0 items-center gap-1.5 hover:underline'>
						{content}
					</Link>
				) : (
					content
				)}
			</Tooltip.Trigger>
			<Tooltip.Content>{name}</Tooltip.Content>
		</Tooltip>
	);
}

/**
 * The group heading for inherited items: "From <scope>", locked, with a link to
 * the page where they are set.
 */
type InheritedHeadingProps = {
	type: SettingsScopeType;
	name: string;
	href?: string;
	label: string;
	children?: ReactNode;
};

export function InheritedHeading({ type, name, href, label, children }: InheritedHeadingProps) {
	return (
		<div className='flex min-w-0 items-center gap-2 px-1 text-sm'>
			<IconLock size={14} aria-hidden='true' className='text-muted shrink-0' />
			<span className='text-muted shrink-0'>From</span>
			<ScopeName type={type} name={name} className='font-medium' />
			{children}
			{href && (
				<Link href={href} aria-label={label} className='button button--ghost button--sm button--icon-only ml-auto shrink-0'>
					<IconArrowUpRight size={16} aria-hidden='true' />
				</Link>
			)}
		</div>
	);
}

/** Small "You" marker next to the signed-in user's own row. */
export function YouChip() {
	return (
		<Chip size='sm' variant='soft' className='shrink-0'>
			<Chip.Label>You</Chip.Label>
		</Chip>
	);
}

export { permissionLabels };

/** Permissions grouped by area, so checklists read the same in every dialog. */
export const permissionGroups: { label: string; permissions: Permission[] }[] = [
	{ label: "Events", permissions: ["metadata.read", "payload.read", "events.replay"] },
	{ label: "Routes", permissions: ["endpoints.pause", "endpoints.configure", "destinations.configure"] },
	{ label: "Code", permissions: ["code.read", "code.edit", "code.publish", "code.test", "code.test.effects"] },
	{ label: "Secrets", permissions: ["secrets.use", "secrets.manage"] },
	{ label: "Access", permissions: ["members.manage", "members.admit", "ownership.transfer", "audit.read", "settings.manage", "tokens.manage", "organizations.create", "workspaces.create", "projects.create"] },
	{ label: "Notifications", permissions: ["notifications.read", "notifications.rules.manage"] },
	{ label: "Platform", permissions: ["jobs.read", "jobs.manage"] },
];

type PermissionChecklistProps = {
	/** Accessible name and legend: "Permissions". */
	label: string;
	selected: Permission[];
	onChange: (permission: Permission, checked: boolean) => void;
	/** Only these can be chosen; the rest are hidden. */
	available: readonly Permission[];
	/** Granted elsewhere: shown checked and locked. */
	locked?: readonly Permission[];
	/** Hides permissions that mean nothing at this level, such as creating organizations inside a project. */
	scopeType?: PermissionScopeType;
	isDisabled?: boolean;
	/** One line under the list, in reserved space, when the choice is invalid. */
	errorMessage?: string;
};

/** A few permissions have consequences worth one line under their name. */
export const permissionHints: Partial<Record<Permission, string>> = {
	"code.test.effects": "Tests can send real requests and notifications",
	"secrets.manage": "Can read and replace stored secrets",
	"ownership.transfer": "Can make others owners and remove owners",
};

/**
 * Permissions grouped by area, each with a plain label; the API key is in a tooltip for API users.
 * Shows only what the user may hand out at this level; locked permissions come from a parent scope.
 */
export function PermissionChecklist({ label, selected, onChange, available: offered, locked: inheritedFrom = [], scopeType, isDisabled = false, errorMessage }: PermissionChecklistProps) {
	const applies = (permission: Permission) => !scopeType || permissionAppliesAt(permission, scopeType);

	const available = offered.filter(applies);
	const locked = inheritedFrom.filter(applies);
	const groups = permissionGroups.map((group) => ({ ...group, permissions: group.permissions.filter((permission) => available.includes(permission) || locked.includes(permission)) })).filter((group) => group.permissions.length > 0);
	const count = new Set([...selected, ...locked].filter((permission) => available.includes(permission) || locked.includes(permission))).size;
	const total = new Set([...available, ...locked]).size;

	return (
		<fieldset className='flex min-w-0 flex-col gap-3' aria-invalid={errorMessage ? true : undefined}>
			<legend className='mb-1 flex w-full items-center justify-between gap-2 text-sm font-medium'>
				<span>{label}</span>
				<span className='text-muted text-xs font-normal tabular-nums'>
					{count} of {total} selected
				</span>
			</legend>
			<div className='grid min-w-0 gap-4 md:grid-cols-2'>
				{groups.map((group) => (
					<div key={group.label} role='group' aria-label={group.label} className='flex min-w-0 flex-col gap-1.5'>
						<p className='text-muted text-xs font-medium'>{group.label}</p>
						{group.permissions.map((permission) => {
							const inherited = locked.includes(permission);

							return (
								<Checkbox key={permission} variant='secondary' isSelected={inherited || selected.includes(permission)} isDisabled={isDisabled || inherited || !available.includes(permission)} onChange={(checked) => onChange(permission, checked)}>
									<Checkbox.Content className='min-w-0'>
										<Checkbox.Control>
											<Checkbox.Indicator />
										</Checkbox.Control>
										<span className='flex min-w-0 flex-1 flex-col'>
											<Tooltip delay={600}>
												<Tooltip.Trigger className='min-w-0'>
													<Label className='block min-w-0 truncate'>{permissionLabels[permission]}</Label>
												</Tooltip.Trigger>
												<Tooltip.Content>
													<span className='font-mono text-xs'>{permission}</span>
												</Tooltip.Content>
											</Tooltip>
											{(inherited || permissionHints[permission]) && <span className='text-muted min-w-0 truncate text-xs'>{inherited ? "Set in a parent scope" : permissionHints[permission]}</span>}
										</span>
									</Checkbox.Content>
								</Checkbox>
							);
						})}
					</div>
				))}
			</div>
			<FieldError className='min-h-4 px-0'>{errorMessage}</FieldError>
		</fieldset>
	);
}
