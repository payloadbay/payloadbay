"use client";

import Image from "next/image";
import type { MouseEvent } from "react";
import { Link } from "react-aria-components";
import { ScrollShadow } from "@heroui/react";
import { IconArrowUp, IconSelector } from "@tabler/icons-react";
import { SidebarNavigation } from "@components/ui/sidebar-navigation";
import { cn } from "@lib/cn";
import { formatNumber } from "@lib/format";
import { AccountMenu } from "./account-menu";
import { scopeNames, type DashboardData, type NavigationModel, type ScopeKind, type ScopeSegment } from "./navigation-model";
import { ScopeSwitcher, ScopeTile } from "./scope-switcher";

/** The switcher level behind a scope segment, or null when there is nothing to switch to. */
export function switchLevel(segment: ScopeSegment, model: NavigationModel, data: DashboardData) {
	if (segment.kind === "organization") return data.organizations.length > 1 || model.instanceAccess ? "organization" : null;
	if (segment.kind === "workspace" || segment.kind === "project" || segment.kind === "route") return segment.kind;

	return null;
}

function isPlainClick(event: MouseEvent) {
	return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}

export type ShellNavigationProps = {
	model: NavigationModel;
	data: DashboardData;
	collapsed: boolean;
	placement: "sidebar" | "drawer";
	recentProjectIds: string[];
	onNavigate: (href: string) => void;
};

type ScopeCardProps = {
	kind: ScopeKind;
	name: string;
	collapsed: boolean;
	drawer: boolean;
	/** Only a card that opens the switcher shows the switcher chevron. */
	switchable: boolean;
};

function ScopeCard({ kind, name, collapsed, drawer, switchable }: ScopeCardProps) {
	return (
		<>
			<ScopeTile kind={kind} label={name} />
			{!collapsed && (
				<>
					<span className='flex min-w-0 flex-1 flex-col text-left'>
						<span className='text-muted text-[11px] leading-4 font-normal'>{scopeNames[kind]}</span>
						<span className='truncate text-[13px] leading-5 font-semibold'>{name}</span>
					</span>
					{switchable && (drawer ? <span className='bg-default text-muted shrink-0 rounded-full px-2 py-0.5 text-xs font-medium'>Switch</span> : <IconSelector size={16} aria-hidden='true' className='text-muted shrink-0' />)}
				</>
			)}
		</>
	);
}

/**
 * The scope sidebar: brand, the scope header card (opens the switcher), the scope's groups, and a footer
 * with the account menu. In the mobile drawer it also names the ancestors and offers "Up to <parent>".
 */
export function ShellNavigation({ model, data, collapsed, placement, recentProjectIds, onNavigate }: ShellNavigationProps) {
	const drawer = placement === "drawer";
	const current = model.trail.at(-1);
	const level = current ? switchLevel(current, model, data) : null;
	const ancestors = model.trail.slice(0, -1);

	// The child lists of an organization show how many entries they hold, as in the approved scope sidebar.
	const organizationId = model.kind === "organization" ? model.currentOrganization?.id : undefined;
	const childCounts: Record<string, number> = organizationId
		? {
				projects: data.projects.filter((project) => project.organization_id === organizationId).length,
				organization: data.workspaces.filter((workspace) => workspace.organization_id === organizationId).length,
			}
		: {};

	const cardClass = cn("bg-surface flex h-auto min-h-12 w-full min-w-0 items-center justify-start gap-2.5 rounded-xl px-2.5 py-2 font-normal", collapsed && "min-h-9 justify-center p-1.5");

	return (
		<div className={cn("flex h-full min-h-0 flex-col px-2.5 py-3", collapsed && "px-1.5")}>
			<Link href='/' aria-label='Payload Bay home' className={cn("mb-2 flex h-9 shrink-0 items-center rounded-xl px-2 outline-offset-2", drawer && "mr-12", collapsed && "justify-center px-0")} onClick={(event) => isPlainClick(event) && (event.preventDefault(), onNavigate("/"))}>
				{collapsed ? <Image src='/brand/payloadbay-icon-dark-transparent.svg' alt='' width={26} height={26} /> : <Image src='/brand/payloadbay-logo-dark-transparent.svg' alt='' width={132} height={29} priority />}
			</Link>

			{drawer && ancestors.length > 0 && (
				<p className='text-muted m-0 truncate px-2.5 pb-1.5 text-xs' title={ancestors.map((segment) => segment.label).join(" / ")}>
					{ancestors.map((segment) => segment.label).join(" / ")}
				</p>
			)}

			<div className='mb-2.5 shrink-0'>
				{level && current ? (
					<ScopeSwitcher level={level} data={data} model={model} recentProjectIds={recentProjectIds} label={"Switch " + scopeNames[current.kind].toLowerCase()} triggerClassName={cardClass}>
						<ScopeCard kind={model.kind} name={model.scopeName} collapsed={collapsed} drawer={drawer} switchable />
					</ScopeSwitcher>
				) : (
					<div className={cardClass}>
						<ScopeCard kind={model.kind} name={model.scopeName} collapsed={collapsed} drawer={false} switchable={false} />
					</div>
				)}
			</div>

			{/* HeroUI's ScrollShadow: a fade at the edge that has more items instead of a native scrollbar. */}
			<ScrollShadow hideScrollBar size={32} className='-mx-1 min-h-0 flex-1 overscroll-contain px-1 pb-4'>
				<SidebarNavigation
					label={scopeNames[model.kind] + " navigation"}
					title=''
					collapsed={collapsed}
					size={drawer ? "lg" : "md"}
					groups={model.groups.map((group) => ({
						label: group.label,
						items: group.items.map((item) => ({
							id: item.id,
							href: item.href,
							label: item.label,
							icon: <item.icon size={18} />,
							trailing: childCounts[item.id] ? <span className='tabular-nums'>{formatNumber(childCounts[item.id])}</span> : undefined,
						})),
					}))}
					activeId={model.activeId}
					onNavigate={(event, item) => {
						if (!isPlainClick(event)) return;
						event.preventDefault();
						onNavigate(item.href);
					}}
				/>
			</ScrollShadow>

			<footer className='border-separator flex shrink-0 flex-col gap-0.5 border-t pt-2'>
				{drawer && model.up && (
					<Link href={model.up.href} className='text-foreground/80 hover:bg-default flex h-10 min-w-0 items-center gap-2.5 rounded-[10px] px-2.5 text-sm no-underline -outline-offset-2' onClick={(event) => isPlainClick(event) && (event.preventDefault(), onNavigate(model.up!.href))}>
						<IconArrowUp size={18} aria-hidden='true' className='text-muted shrink-0' />
						<span className='min-w-0 truncate'>{model.up.label}</span>
					</Link>
				)}
				<AccountMenu me={data.me} instanceAccess={model.instanceAccess} collapsed={collapsed} />
			</footer>
		</div>
	);
}
