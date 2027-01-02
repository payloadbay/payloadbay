"use client";

import { useEffect, useRef, type HTMLAttributes, type ReactNode } from "react";
import { EmptyState } from "@heroui/react";

export interface ResourceEmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
	title: ReactNode;
	description?: ReactNode;
	/** Move focus to the title on mount, for full-page states a screen reader should announce. */
	focusTitle?: boolean;
	icon?: ReactNode;
	/** A drawing above the title instead of the small icon, for pages of their own. */
	scene?: ReactNode;
	action?: ReactNode;
}

export function ResourceEmptyState({ title, description, focusTitle = false, icon, scene, action, className = "", ...props }: ResourceEmptyStateProps) {
	const heading = useRef<HTMLHeadingElement>(null);

	useEffect(() => {
		if (focusTitle) heading.current?.focus();
	}, [focusTitle]);

	return (
		<EmptyState {...props} className={`flex flex-col items-center gap-3 px-4 py-8 text-center ${className}`}>
			{scene && <div className='mb-3 flex justify-center'>{scene}</div>}
			{icon && !scene && (
				<span aria-hidden='true' className='flex size-12 items-center justify-center rounded-full bg-default text-foreground'>
					{icon}
				</span>
			)}
			<h3 ref={heading} tabIndex={focusTitle ? -1 : undefined} className='text-base font-semibold text-foreground outline-none'>
				{title}
			</h3>
			{description != null && <p className='text-sm text-muted'>{description}</p>}
			{action}
		</EmptyState>
	);
}
