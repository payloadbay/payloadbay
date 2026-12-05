"use client";

import { Breadcrumbs, Dropdown } from "@heroui/react";
import { IconChevronRight } from "@tabler/icons-react";
import type { BreadcrumbItem } from "./route-labels";

/**
 * Full-width trail. The first and the two nearest levels stay visible; middle ancestors collapse
 * into a navigable menu on narrow screens.
 */
export function ShellBreadcrumbs({ items }: { items: BreadcrumbItem[] }) {
	return (
		<nav aria-label='Breadcrumbs' className='mb-6 w-full min-w-0'>
			<Breadcrumbs className='w-full min-w-0 flex-nowrap [&_[data-slot=breadcrumbs-item]]:min-w-0 [&_[data-slot=breadcrumbs-separator]]:shrink-0 [&_[data-slot=link]]:block [&_[data-slot=link]]:max-w-full [&_[data-slot=link]]:min-w-0 [&_[data-slot=link]]:truncate'>
				{items.flatMap((item, index) => {
					const collapsed = items.length > 3 && index > 0 && index < items.length - 2;
					const crumb = (
						<Breadcrumbs.Item key={item.href ?? item.label} href={item.href} className={collapsed ? "hidden min-w-0 shrink sm:flex" : index === 0 ? "shrink-0" : "min-w-0 shrink"}>
							{item.label}
						</Breadcrumbs.Item>
					);
					if (index !== 1 || items.length <= 3) return [crumb];

					return [
						<Breadcrumbs.Item key='collapsed-parents' className='shrink-0 sm:hidden'>
							{() => (
								<>
									<Dropdown>
										<Dropdown.Trigger aria-label='Parent pages' className='button button--ghost size-8'>
											…
										</Dropdown.Trigger>
										<Dropdown.Popover className='max-w-[calc(100vw-2rem)]'>
											<Dropdown.Menu aria-label='Parent pages'>
												{items.slice(1, -2).map((parent) => (
													<Dropdown.Item key={parent.href ?? parent.label} id={parent.href ?? parent.label} href={parent.href}>
														{parent.label}
													</Dropdown.Item>
												))}
											</Dropdown.Menu>
										</Dropdown.Popover>
									</Dropdown>
									<IconChevronRight aria-hidden='true' className='breadcrumbs__separator shrink-0' />
								</>
							)}
						</Breadcrumbs.Item>,
						crumb,
					];
				})}
			</Breadcrumbs>
		</nav>
	);
}
