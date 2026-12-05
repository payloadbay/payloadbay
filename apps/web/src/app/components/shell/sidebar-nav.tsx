"use client";

import { Accordion, Button, Kbd } from "@heroui/react";
import { IconArrowLeft, IconSearch } from "@tabler/icons-react";
import { SidebarNavigation } from "@components/ui/sidebar-navigation";
import type { BrowseTarget, NavigationLink, NavigationModel } from "./navigation-model";

function NavigationSearch({ onSearch, collapsed }: { onSearch: () => void; collapsed: boolean }) {
	return (
		<Button variant='secondary' isIconOnly={collapsed} aria-label='Search pages and resources' aria-haspopup='dialog' className={collapsed ? "text-muted" : "text-muted w-full justify-start font-normal"} onPress={onSearch}>
			<IconSearch size={18} aria-hidden='true' className='shrink-0' />
			{!collapsed && (
				<>
					<span className='min-w-0 flex-1 truncate text-left'>Search…</span>
					<Kbd className='shrink-0'>
						<Kbd.Content>Ctrl</Kbd.Content>
						<Kbd.Content>K</Kbd.Content>
					</Kbd>
				</>
			)}
		</Button>
	);
}

export type ShellNavigationProps = {
	model: NavigationModel;
	pathname: string;
	collapsed: boolean;
	onSearch: () => void;
	onBrowse: (target: NonNullable<BrowseTarget>) => void;
	onNavigate: (href: string) => void;
};

/** The sidebar body: search launcher, scope header, grouped links and (at instance level) admin links. */
export function ShellNavigation({ model, pathname, collapsed, onSearch, onBrowse, onNavigate }: ShellNavigationProps) {
	const { scoped, scopeTitle, parentScope, groups, globalLinks, searchItems, routeSection } = model;

	const operations = searchItems.filter((item) => ["instance-audit", "instance-jobs"].includes(item.id));
	const access = searchItems.filter((item) => item.id === "instance-members");
	const configuration = searchItems.filter((item) => ["installation", "notification-modules"].includes(item.id));

	function renderLinks(label: string, items: NavigationLink[], isCollapsed: boolean) {
		return (
			<SidebarNavigation
				label={label}
				title=''
				collapsed={isCollapsed}
				groups={[{ label: "", items: items.map((item) => ({ ...item, icon: <item.icon size={18} /> })) }]}
				activeId={items.find((item) => item.href === pathname || item.href === pathname + "?section=" + routeSection || (item.id === "middleware" && pathname.startsWith("/code/endpoint/")))?.id}
				onNavigate={(event, item) => {
					if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
					event.preventDefault();
					onNavigate(item.href);
				}}
			/>
		);
	}

	return (
		<div className='flex h-full min-h-0 flex-col'>
			<div className='dashboard-navigation-header flex flex-col gap-3 px-3 py-4'>
				<NavigationSearch collapsed={collapsed} onSearch={onSearch} />
				{scoped && (
					<Button variant='ghost' size='sm' isIconOnly={collapsed} aria-label={"Back to " + parentScope.type} onPress={() => onBrowse(parentScope)}>
						<IconArrowLeft size={16} />
						{!collapsed && <>Back to {parentScope.type}</>}
					</Button>
				)}
				{scoped && !collapsed && <p className='text-lg font-semibold break-words'>{scopeTitle}</p>}
			</div>
			<div className='min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6'>
				{!scoped &&
					renderLinks(
						"Instance navigation",
						globalLinks.filter((item) => item.visible && item.id !== "instance-members"),
						collapsed,
					)}
				{scoped &&
					groups
						.filter((group) => group.items.some((item) => item.visible))
						.map((group) =>
							collapsed ? (
								<div key={group.label}>
									{renderLinks(
										group.label,
										group.items.filter((item) => item.visible),
										true,
									)}
								</div>
							) : (
								<Accordion key={scopeTitle + group.label + pathname + routeSection} defaultExpandedKeys={[group.label]} hideSeparator className='px-2'>
									<Accordion.Item id={group.label}>
										<Accordion.Heading>
											<Accordion.Trigger className='text-muted px-2 py-3 text-xs font-semibold whitespace-normal'>
												{group.label}
												<Accordion.Indicator />
											</Accordion.Trigger>
										</Accordion.Heading>
										<Accordion.Panel>
											{renderLinks(
												group.label,
												group.items.filter((item) => item.visible),
												false,
											)}
										</Accordion.Panel>
									</Accordion.Item>
								</Accordion>
							),
						)}
			</div>
			{!scoped && operations.length + access.length + configuration.length > 0 && (
				<footer className='border-border shrink-0 border-t py-3'>
					{[
						{ label: "Operations", links: operations },
						{ label: "Access", links: access },
						{ label: "Configuration", links: configuration },
					].map(({ label, links }) => {
						if (!links.length) return null;

						return (
							<section key={label}>
								{!collapsed && <p className='text-muted px-5 py-2 text-xs font-semibold'>{label}</p>}
								{renderLinks(label, links, collapsed)}
							</section>
						);
					})}
				</footer>
			)}
		</div>
	);
}
