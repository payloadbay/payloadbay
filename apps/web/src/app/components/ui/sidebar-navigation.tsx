"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Button, Tooltip } from "@heroui/react";
import { IconArrowLeft } from "@tabler/icons-react";
import { Link } from "react-aria-components";

export type SidebarItem = {
	id: string;
	label: string;
	href: string;
	pageId?: string;
	icon: ReactNode;
	/** A count, dot or chip at the end of the row. */
	trailing?: ReactNode;
};

export type SidebarNavigationProps = {
	label: string;
	title: string;
	collapsed: boolean;
	side?: "left" | "right";
	groups: Array<{ label: string; items: SidebarItem[] }>;
	activeId?: string;
	back?: { label: string; accessibleLabel: string; onPress: () => void };
	onNavigate?: (event: MouseEvent, item: SidebarItem) => void;
	/** Row height: 32 px in the desktop sidebar, 40 px touch rows in the mobile drawer. */
	size?: "md" | "lg";
};

export function SidebarNavigation({ label, title, collapsed, side = "left", groups, activeId, back, onNavigate, size = "md" }: SidebarNavigationProps) {
	return (
		<nav aria-label={label} data-collapsed={collapsed} className='group/nav text-foreground flex flex-col'>
			{back && (
				<Button variant='ghost' className='m-3 max-w-[calc(100%-24px)] group-data-[collapsed=true]/nav:m-1 group-data-[collapsed=true]/nav:my-2 group-data-[collapsed=true]/nav:w-[38px] group-data-[collapsed=true]/nav:min-w-[38px] group-data-[collapsed=true]/nav:p-0' aria-label={back.accessibleLabel} onPress={back.onPress}>
					<IconArrowLeft size={16} />
					<span className='group-data-[collapsed=true]/nav:hidden'>{back.label}</span>
				</Button>
			)}
			{title && <h3 className='m-0 px-8 pt-8 pb-6 text-lg font-semibold group-data-[collapsed=true]/nav:hidden'>{title}</h3>}
			{groups.map((group) => (
				<section key={group.label || "primary"} aria-label={group.label || label}>
					{group.label && <p className='text-muted m-0 truncate px-2.5 pt-3.5 pb-1.5 text-[11px] font-medium tracking-wide group-data-[collapsed=true]/nav:hidden'>{group.label}</p>}
					{group.label && <hr aria-hidden='true' className='border-separator mx-2 my-2 hidden group-data-[collapsed=true]/nav:block' />}
					<div className='flex flex-col gap-0.5'>
						{group.items.map((item) => (
							<Tooltip key={item.id} delay={0} isDisabled={!collapsed}>
								<Link
									href={item.href}
									aria-label={item.label}
									aria-current={activeId === item.id ? "page" : undefined}
									data-size={size}
									className='group/item text-foreground/80 hover:bg-default hover:text-foreground aria-[current=page]:bg-default aria-[current=page]:text-foreground flex h-8 min-h-8 w-full min-w-0 items-center justify-start gap-2.5 rounded-[10px] px-2.5 text-[13.5px] font-normal no-underline -outline-offset-2 aria-[current=page]:font-medium data-[size=lg]:h-10 data-[size=lg]:min-h-10 data-[size=lg]:text-sm group-data-[collapsed=true]/nav:mx-auto group-data-[collapsed=true]/nav:size-9 group-data-[collapsed=true]/nav:justify-center group-data-[collapsed=true]/nav:p-0 [&_svg]:size-[18px] [&_svg]:shrink-0'
									onClick={(event) => onNavigate?.(event, item)}
								>
									<span aria-hidden='true' className='text-muted group-aria-[current=page]/item:text-foreground flex shrink-0 items-center'>
										{item.icon}
									</span>
									<span className='min-w-0 flex-1 truncate group-data-[collapsed=true]/nav:hidden'>{item.label}</span>
									{item.trailing && <span className='text-muted ml-auto flex shrink-0 items-center text-[11px] group-data-[collapsed=true]/nav:hidden'>{item.trailing}</span>}
								</Link>
								<Tooltip.Content placement={side === "left" ? "right" : "left"}>{item.label}</Tooltip.Content>
							</Tooltip>
						))}
					</div>
				</section>
			))}
		</nav>
	);
}

export interface SidebarPage {
	id: string;
	title: string;
	parentId?: string;
	groups: SidebarNavigationProps["groups"];
}

export interface ContextualSidebarProps extends Omit<SidebarNavigationProps, "groups" | "title" | "back"> {
	pages: SidebarPage[];
	defaultPageId: string;
	pageId?: string;
	onPageChange?: (id: string) => void;
}

export function ContextualSidebar({ pages, defaultPageId, pageId, onPageChange, onNavigate, ...props }: ContextualSidebarProps) {
	const [localPage, setLocalPage] = useState(defaultPageId);
	const [backwards, setBackwards] = useState(false);

	const reduced = useReducedMotion();

	const current = pages.find((page) => page.id === (pageId ?? localPage)) ?? pages[0];
	if (!current) return null;
	const parent = pages.find((page) => page.id === current.parentId);

	function change(id: string, back: boolean) {
		setBackwards(back);
		setLocalPage(id);
		onPageChange?.(id);
	}

	return (
		<AnimatePresence mode='wait' initial={false}>
			<motion.div key={current.id} initial={reduced ? { opacity: 0 } : { opacity: 0, x: backwards ? -16 : 16 }} animate={{ opacity: 1, x: 0 }} exit={reduced ? { opacity: 0 } : { opacity: 0, x: backwards ? 16 : -16 }} transition={{ duration: reduced ? 0 : 0.2 }}>
				<SidebarNavigation
					{...props}
					title={current.title}
					groups={current.groups}
					back={parent ? { label: parent.title, accessibleLabel: `Back to ${parent.title}`, onPress: () => change(parent.id, true) } : undefined}
					onNavigate={(event, item) => {
						if (item.pageId && pages.some((page) => page.id === item.pageId)) {
							event.preventDefault();
							change(item.pageId, false);
						} else onNavigate?.(event, item);
					}}
				/>
			</motion.div>
		</AnimatePresence>
	);
}
