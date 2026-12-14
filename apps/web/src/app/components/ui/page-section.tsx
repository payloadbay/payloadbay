"use client";

import type { ReactElement, ReactNode } from "react";
import { AppSection } from "@components/ui/app-section";
import { cn } from "@lib/cn";

export type PageSectionProps = {
	title: string;
	description?: string;
	actions?: ReactNode;
	children: ReactNode;
	/** Wrap the section in the shared settings card. Pass an icon to show it in the card header. */
	card?: boolean;
	icon?: ReactElement;
	footer?: ReactNode;
	className?: string;
	/** Anchor for links to this section, such as `#routes`. */
	id?: string;
};

/**
 * A titled block inside a page. Flat by default (heading with optional actions above the
 * content); `card` renders the shared section card used for settings groups.
 */
export function PageSection({ title, description, actions, children, card = false, icon, footer, className, id }: PageSectionProps) {
	if (card) {
		return (
			<AppSection icon={icon} title={title} description={description} actions={actions} footer={footer} className={className}>
				{children}
			</AppSection>
		);
	}

	return (
		<section id={id} className={id ? cn("scroll-mt-20", className) : className}>
			<div className='mb-3 flex flex-wrap items-center justify-between gap-3'>
				<div className='min-w-0'>
					<h2 className='text-xl font-semibold'>{title}</h2>
					{description && <p className='text-muted mt-1 text-sm'>{description}</p>}
				</div>
				{actions && <div className='flex flex-wrap items-center gap-2'>{actions}</div>}
			</div>
			{children}
		</section>
	);
}
