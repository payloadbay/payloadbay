"use client";

import { Fragment, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { Button, Dropdown, Tooltip } from "@heroui/react";
import { IconDots, IconSelector } from "@tabler/icons-react";
import { Link } from "react-aria-components";
import { cn } from "@lib/cn";
import { scopeNames, type DashboardData, type NavigationModel } from "./navigation-model";
import { ScopeSwitcher, ScopeTile } from "./scope-switcher";
import { switchLevel } from "./sidebar-nav";

export type ScopeBarProps = {
	model: NavigationModel;
	data: DashboardData;
	recentProjectIds: string[];
	onNavigate: (href: string) => void;
};

function follow(onNavigate: (href: string) => void, href: string) {
	return (event: MouseEvent) => {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
		event.preventDefault();
		onNavigate(href);
	};
}

function Separator({ className }: { className?: string }) {
	return (
		<li aria-hidden='true' className={cn("text-segment shrink-0 px-0.5 text-lg leading-none select-none", className)}>
			/
		</li>
	);
}

/**
 * The scope bar: organization / workspace / project / route, each name a link and each selector a switcher,
 * then the page name when the page isn't the scope's landing page. Phones show only the current scope as a
 * switcher pill; `ScopeCaption` names the ancestors above the page.
 */
/**
 * When the whole trail doesn't fit, crumbs after the first fold into a "…" menu, one at a time and only as many as
 * needed, then the first one too. A crumb is either shown in full or folded; the last one always stays.
 */
/** What the "…" takes, in pixels. */
const foldWidth = 47;

function useFolded(trail: NavigationModel["trail"]) {
	const navRef = useRef<HTMLElement>(null);
	const fullRef = useRef<HTMLOListElement>(null);
	const [hidden, setHidden] = useState(0);
	const [firstFolded, setFirstFolded] = useState(false);

	useLayoutEffect(() => {
		const nav = navRef.current;
		const full = fullRef.current;
		if (!nav || !full) return;

		const check = () => {
			const widths = [...full.children].map((item) => (item as HTMLElement).offsetWidth);
			let total = widths.reduce((sum, width) => sum + width, 0);
			let count = 0;
			while (total > nav.clientWidth && count < trail.length - 2) {
				total -= widths[1 + count] ?? 0;
				if (count === 0) total += foldWidth;
				count += 1;
			}

			setHidden(count);
			setFirstFolded(trail.length > 1 && total > nav.clientWidth);
		};

		check();
		const observer = new ResizeObserver(check);
		observer.observe(nav);
		observer.observe(full);

		return () => observer.disconnect();
	}, [trail]);

	return {
		navRef,
		fullRef,
		hidden,
		firstFolded,
	};
}

export function ScopeBar({ model, data, recentProjectIds, onNavigate }: ScopeBarProps) {
	const last = model.trail.length - 1;

	const { navRef, fullRef, hidden, firstFolded } = useFolded(model.trail);

	const middle = model.trail.slice(firstFolded ? 0 : 1, 1 + hidden);

	const folds = (index: number) => (index === 0 ? firstFolded : index <= hidden && index < last);

	return (
		<div className='relative min-w-0 flex-1'>
			{/* The trail at full width, unseen, to tell whether it fits. Outside the nav, so nothing finds a crumb twice. */}
			<ol ref={fullRef} aria-hidden='true' className='pointer-events-none invisible absolute top-0 left-0 m-0 flex list-none items-center gap-0.5 p-0 whitespace-nowrap max-md:hidden'>
				{model.trail.map((segment, index) => (
					<li key={segment.kind + (segment.id ?? "")} className={cn("flex shrink-0 items-center gap-0.5 text-[13.5px]", index === last && "font-semibold")}>
						{index > 0 && <span className='px-0.5 text-lg leading-none'>/</span>}
						<span className='flex h-8 items-center gap-2 px-2'>
							<ScopeTile kind={segment.kind} label={segment.label} />
							{segment.label}
						</span>
						{switchLevel(segment, model) && <span className='w-6' />}
					</li>
				))}
				{model.pageParent && <li className='shrink-0 px-4 text-[13.5px]'>/ {model.pageParent.label}</li>}
				{model.pageLabel && <li className='shrink-0 px-4 text-[13.5px]'>/ {model.pageLabel}</li>}
			</ol>
			<nav ref={navRef} aria-label='Breadcrumbs' className='min-w-0'>
				<ol className='m-0 flex min-w-0 list-none items-center gap-0.5 p-0'>
					{model.trail.map((segment, index) => {
						const level = switchLevel(segment, model);
						const current = index === last;
						const page = current && !model.pageLabel;
						if (folds(index))
							return index === (firstFolded ? 0 : 1) ? (
								<Fragment key='folded'>
									{index > 0 && <Separator className='max-md:hidden' />}
									<li className='flex shrink-0 items-center max-md:hidden'>
										<Dropdown>
											<Button isIconOnly variant='ghost' size='sm' aria-label='Show hidden breadcrumbs' className='text-muted size-8 min-w-8 rounded-[10px]'>
												<IconDots size={16} aria-hidden='true' />
											</Button>
											<Dropdown.Popover placement='bottom start' className='min-w-52'>
												<Dropdown.Menu aria-label='Folded breadcrumbs' onAction={(key) => onNavigate(String(key))}>
													{middle.map((item) => (
														<Dropdown.Item key={item.href} id={item.href} textValue={item.label}>
															<span className='flex min-w-0 items-center gap-2'>
																<ScopeTile kind={item.kind} label={item.label} />
																<span className='truncate'>{item.label}</span>
															</span>
														</Dropdown.Item>
													))}
												</Dropdown.Menu>
											</Dropdown.Popover>
										</Dropdown>
									</li>
								</Fragment>
							) : null;

						return (
							<Fragment key={segment.kind + (segment.id ?? "")}>
								{index > 0 && <Separator className='max-md:hidden' />}
								<li className={cn("flex min-w-0 items-center rounded-[10px]", current ? "max-md:shrink md:shrink-0" : cn("max-md:hidden", "shrink-0"), current && "font-semibold")}>
									<Tooltip delay={500}>
										<Link href={segment.href} aria-current={page ? "page" : undefined} className='hover:bg-default flex h-8 min-w-0 items-center gap-2 rounded-[10px] px-2 text-[13.5px] no-underline outline-offset-2 max-md:h-9 max-md:text-sm' onClick={follow(onNavigate, segment.href)}>
											<ScopeTile kind={segment.kind} label={segment.label} />
											<span className='min-w-0 truncate'>{segment.label}</span>
										</Link>
										<Tooltip.Content>
											{scopeNames[segment.kind]} · {segment.label}
										</Tooltip.Content>
									</Tooltip>
									{level && (
										<ScopeSwitcher level={level} data={data} model={model} recentProjectIds={recentProjectIds} label={"Switch " + level} triggerClassName='text-muted -ml-1 size-7 min-w-7 shrink-0 rounded-lg p-0'>
											<IconSelector size={15} aria-hidden='true' />
										</ScopeSwitcher>
									)}
								</li>
							</Fragment>
						);
					})}
					{model.pageParent && (
						<>
							<Separator className='max-md:hidden' />
							<li className='flex min-w-0 shrink max-md:hidden md:min-w-[5rem]'>
								<Link href={model.pageParent.href} className='hover:bg-default flex h-8 min-w-0 items-center rounded-[10px] px-2 text-[13.5px] no-underline outline-offset-2' onClick={follow(onNavigate, model.pageParent.href)}>
									<span className='truncate'>{model.pageParent.label}</span>
								</Link>
							</li>
						</>
					)}
					{model.pageLabel && (
						<>
							<Separator className='max-md:hidden' />
							<li className='flex max-w-48 min-w-0 shrink-0 items-center px-2 text-[13.5px] max-md:hidden'>
								<span aria-current='page' className='truncate'>
									{model.pageLabel}
								</span>
							</li>
						</>
					)}
				</ol>
			</nav>
		</div>
	);
}

/** Phones: the ancestors of the current scope as a caption above the page, each one a link. */
export function ScopeCaption({ model, onNavigate }: Pick<ScopeBarProps, "model" | "onNavigate">) {
	const ancestors = model.trail.slice(0, -1);
	if (!ancestors.length) return null;

	return (
		<nav aria-label='Parent scopes' className='text-muted mb-2 flex min-w-0 items-center gap-1 text-xs md:hidden'>
			{ancestors.map((segment, index) => (
				<Fragment key={segment.kind + (segment.id ?? "")}>
					{index > 0 && <span aria-hidden='true'>/</span>}
					<Link href={segment.href} className='min-w-0 truncate no-underline hover:underline' onClick={follow(onNavigate, segment.href)}>
						{segment.label}
					</Link>
				</Fragment>
			))}
		</nav>
	);
}
