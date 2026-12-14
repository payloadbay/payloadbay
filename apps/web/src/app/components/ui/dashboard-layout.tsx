"use client";

import { useEffect, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { Button, Drawer } from "@heroui/react";
import { IconMenu2 } from "@tabler/icons-react";
import { useReducedMotion } from "motion/react";
import { cn } from "@lib/cn";
import { useModB } from "./use-shortcuts";

export type DashboardLayoutProps = {
	fullscreen?: boolean;
	/** Let the page scroll with the document and keep the header sticky (the application shell). Default keeps the page inside the layout box. */
	pageScroll?: boolean;
	className?: string;
	/** Renders the navigation for the desktop sidebar (`collapsed` = icon rail) and for the mobile drawer. */
	navigation: (collapsed: boolean, placement: "sidebar" | "drawer") => ReactNode;
	children: ReactNode;
	brand: ReactNode;
	/** Renders the top bar. `expanded` is the navigation state for `aria-expanded`: the sidebar on desktop, the drawer on phones. */
	header?: (toggleNavigation: () => void, expanded: boolean) => ReactNode;
	navigationLabel: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onClosed: () => void;
	side?: "left" | "right";
	width?: number;
	mobileWidth?: string;
	background?: string;
	reduceMotion?: boolean;
};

const collapsedKey = "payloadbay:sidebar-collapsed";
const desktopQuery = "(min-width: 768px)";
const collapsedListeners = new Set<() => void>();

function subscribeDesktop(onChange: () => void) {
	const media = window.matchMedia(desktopQuery);
	media.addEventListener("change", onChange);

	return () => media.removeEventListener("change", onChange);
}

function subscribeCollapsed(onChange: () => void) {
	collapsedListeners.add(onChange);

	return () => void collapsedListeners.delete(onChange);
}

/** The icon rail is remembered across visits; storage can be unavailable (private mode), then the rail starts expanded. */
function readCollapsed() {
	try {
		return window.localStorage.getItem(collapsedKey) === "true";
	} catch {
		return false;
	}
}

function writeCollapsed(value: boolean) {
	try {
		window.localStorage.setItem(collapsedKey, String(value));
	} catch {
		// Not remembered when storage is unavailable.
	}

	for (const listener of collapsedListeners) listener();
}

export function DashboardLayout({ navigation, children, brand, header, navigationLabel, open, onClosed, onOpenChange: setOpen, fullscreen = true, pageScroll = false, side = "left", width = 240, mobileWidth = "min(80vw, 500px)", background = "var(--surface)", reduceMotion, className = "" }: DashboardLayoutProps) {
	const collapsed = useSyncExternalStore(subscribeCollapsed, readCollapsed, () => false);
	const desktop = useSyncExternalStore(
		subscribeDesktop,
		() => window.matchMedia(desktopQuery).matches,
		() => true,
	);

	function setCollapsed(update: (value: boolean) => boolean) {
		writeCollapsed(update(readCollapsed()));
	}

	const systemReduced = useReducedMotion();

	const reduced = reduceMotion ?? Boolean(systemReduced);

	useModB((event) => {
		event.preventDefault();
		if (window.matchMedia("(min-width: 768px)").matches) setCollapsed((value) => !value);
		else setOpen(!open);
	});

	useEffect(() => {
		const media = window.matchMedia("(max-width: 767.98px)");

		const onChange = () => {
			if (!media.matches) setOpen(false);
		};

		media.addEventListener("change", onChange);

		return () => media.removeEventListener("change", onChange);
	}, [setOpen]);

	function animateNavigation(overlay: HTMLElement, entering: boolean) {
		if (reduced) return;
		const dialog = overlay.querySelector<HTMLElement>('[data-slot="drawer-dialog"]');
		if (!dialog) return;
		const edge = side === "left" ? "-100%" : "100%";
		const from = entering ? `translateX(${edge})` : getComputedStyle(dialog).transform;
		const opacity = entering ? "0" : getComputedStyle(overlay).opacity;
		overlay.getAnimations().forEach((animation) => animation.cancel());
		dialog.getAnimations().forEach((animation) => animation.cancel());
		const timing = { duration: entering ? 280 : 200, easing: "cubic-bezier(.22,1,.36,1)" };
		const panelAnimation = dialog.animate([{ transform: from }, { transform: entering ? "translateX(0)" : `translateX(${edge})` }], timing);
		const backdropAnimation = overlay.animate([{ opacity }, { opacity: entering ? "1" : "0" }], timing);

		return Promise.all([panelAnimation.finished, backdropAnimation.finished])
			.then(() => {})
			.catch(() => {});
	}

	const content = navigation(collapsed, "sidebar");

	function toggleNavigation() {
		if (window.matchMedia("(min-width: 768px)").matches) setCollapsed((value) => !value);
		else setOpen(!open);
	}

	return (
		<div
			className={cn(
				"group/layout grid grid-cols-[minmax(0,1fr)] grid-rows-[60px_minmax(0,1fr)] overflow-hidden rounded-2xl border border-border bg-background",
				"h-96 md:grid-cols-[var(--navigation-width)_minmax(0,1fr)] md:transition-[grid-template-columns] md:duration-200",
				"data-[motion=reduced]:transition-none data-[side=right]:md:grid-cols-[minmax(0,1fr)_var(--navigation-width)]",
				"data-[collapsed=true]:md:grid-cols-[56px_minmax(0,1fr)] data-[collapsed=true]:data-[side=right]:md:grid-cols-[minmax(0,1fr)_56px]",
				fullscreen && "h-dvh w-full rounded-none border-0",
				pageScroll && "h-auto min-h-dvh grid-rows-[auto_minmax(0,1fr)] overflow-visible",
				className,
			)}
			data-side={side}
			data-collapsed={collapsed}
			data-motion={reduced ? "reduced" : "enabled"}
			style={{ "--navigation-width": `${width}px`, "--navigation-background": background } as CSSProperties}
		>
			<aside className={cn("hidden min-w-0 shrink-0 overflow-auto border-r border-separator bg-(--navigation-background) md:col-start-1 md:row-span-full md:block group-data-[side=right]/layout:md:col-start-2", pageScroll && "md:sticky md:top-0 md:h-dvh md:self-start")} aria-label={`${navigationLabel} sidebar`}>
				{content}
			</aside>
			<header className={cn("col-start-1 row-start-1 flex h-[60px] min-w-0 items-center gap-3 border-b border-border bg-background p-3 md:col-start-2 group-data-[side=right]/layout:md:col-start-1", pageScroll && "sticky top-0 z-40 h-auto border-0 p-0")}>
				{header ? (
					header(toggleNavigation, desktop ? !collapsed : open)
				) : (
					<>
						<Button isIconOnly variant='ghost' size='sm' aria-label='Open navigation' aria-expanded={open} className='md:hidden' onPress={toggleNavigation}>
							<IconMenu2 size={18} />
						</Button>
						<span className='font-medium'>{brand}</span>
					</>
				)}
			</header>
			<div className='col-start-1 row-start-2 flex min-h-0 min-w-0 md:col-start-2 group-data-[side=right]/layout:md:col-start-1'>
				<div className={cn("min-w-0 flex-1 overflow-auto p-4", pageScroll && "overflow-visible p-0")}>{children}</div>
			</div>
			<Drawer.Backdrop
				isOpen={open}
				onOpenChange={setOpen}
				className='bg-background/55 backdrop-blur-sm transition-none data-[entering=true]:opacity-100 data-[exiting=true]:opacity-100'
				onEnter={(element) => animateNavigation(element, true)}
				onExit={async (element) => {
					await animateNavigation(element, false);
					onClosed();
				}}
			>
				<Drawer.Content placement={side} className='top-[var(--dashboard-viewport-top,0px)] bottom-auto m-0 h-[var(--dashboard-viewport-height,100dvh)] max-h-[var(--dashboard-viewport-height,100dvh)] w-screen max-w-none rounded-none border-0 bg-transparent p-0 data-[motion=reduced]:animate-none data-[motion=reduced]:transition-none' data-motion={reduced ? "reduced" : "enabled"}>
					<Drawer.Dialog style={{ "--navigation-mobile-width": mobileWidth, "--navigation-background": background } as CSSProperties} className='h-full w-(--navigation-mobile-width) max-w-screen translate-none gap-0 rounded-none border-e border-border bg-(--navigation-background) p-0 transition-none data-[placement=right]:border-e-0 data-[placement=right]:border-s' aria-label={navigationLabel}>
						<Drawer.Heading className='sr-only'>{navigationLabel}</Drawer.Heading>
						<Drawer.Body className='w-full max-w-none overflow-y-auto bg-(--navigation-background) p-0 **:data-navigation-header:pt-14'>
							{navigation(false, "drawer")}
							<Drawer.CloseTrigger aria-label='Close navigation' className='absolute right-3 top-3' />
						</Drawer.Body>
					</Drawer.Dialog>
				</Drawer.Content>
			</Drawer.Backdrop>
		</div>
	);
}
