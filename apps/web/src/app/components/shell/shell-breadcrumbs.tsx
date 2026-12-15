"use client";

import { Fragment, type MouseEvent } from "react";
import { Tooltip } from "@heroui/react";
import { IconSelector } from "@tabler/icons-react";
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
/** The earliest ancestors give way first (organization before workspace before project), so the scope in view stays readable. */
const ancestorShrink = ["shrink-[2]", "shrink-[3]", "shrink-[4]", "shrink-[5]"];

export function ScopeBar({ model, data, recentProjectIds, onNavigate }: ScopeBarProps) {
	const last = model.trail.length - 1;

	return (
		<nav aria-label='Breadcrumbs' className='min-w-0 flex-1'>
			<ol className='m-0 flex min-w-0 list-none items-center gap-0.5 p-0'>
				{model.trail.map((segment, index) => {
					const level = switchLevel(segment, model, data);
					const current = index === last;
					const page = current && !model.pageLabel;

					return (
						<Fragment key={segment.kind + (segment.id ?? "")}>
							{index > 0 && <Separator className='max-md:hidden' />}
							<li className={cn("flex min-w-0 items-center rounded-[10px]", current ? "shrink md:min-w-[6rem]" : cn("max-md:hidden md:min-w-[5rem]", ancestorShrink[Math.min(last - index, ancestorShrink.length) - 1]), current && "font-semibold")}>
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
									<ScopeSwitcher level={level} data={data} model={model} recentProjectIds={recentProjectIds} label={"Switch " + scopeNames[segment.kind].toLowerCase()} triggerClassName='text-muted -ml-1 size-7 min-w-7 shrink-0 rounded-lg p-0'>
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
						<li className='flex min-w-0 shrink-[3] max-md:hidden'>
							<Link href={model.pageParent.href} className='hover:bg-default flex h-8 min-w-0 items-center rounded-[10px] px-2 text-[13.5px] no-underline outline-offset-2' onClick={follow(onNavigate, model.pageParent.href)}>
								<span className='truncate'>{model.pageParent.label}</span>
							</Link>
						</li>
					</>
				)}
				{model.pageLabel && (
					<>
						<Separator className='max-md:hidden' />
						<li className='flex min-w-0 shrink-[3] items-center px-2 text-[13.5px] max-md:hidden'>
							<span aria-current='page' className='truncate'>
								{model.pageLabel}
							</span>
						</li>
					</>
				)}
			</ol>
		</nav>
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
