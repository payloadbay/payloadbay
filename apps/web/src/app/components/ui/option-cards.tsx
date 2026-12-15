"use client";

import type { ReactNode } from "react";
import { Label, Radio, RadioGroup } from "@heroui/react";
import { cn } from "@lib/cn";

export type OptionCard = {
	id: string;
	title: string;
	/** A short label for the outcome, when the title alone is not enough. */
	description?: string;
	icon?: ReactNode;
	/** A chip such as "Recommended" or "Original". */
	badge?: ReactNode;
	isDisabled?: boolean;
};

type OptionCardsProps = {
	label: string;
	options: OptionCard[];
	value: string;
	onChange: (id: string) => void;
	/** Lay the cards out side by side on desktop. */
	columns?: 1 | 2 | 3;
	className?: string;
};

/**
 * A choice with consequences, as radio cards. Default to the safest option.
 *
 * Every card shows its radio (an empty ring when unselected) inline left of the
 * title, with the optional icon and badge on the same row and the description
 * left aligned below. HeroUI's `Radio` root is a column field wrapper and
 * `Radio.Content` is the clickable row, so the whole card body is the
 * `Radio.Content` and the root only draws the border.
 */
export function OptionCards({ label, options, value, onChange, columns = 2, className }: OptionCardsProps) {
	return (
		<RadioGroup value={value} onChange={onChange} className={cn("flex flex-col gap-1", className)}>
			<Label>{label}</Label>
			<div className={cn("grid gap-2", columns === 2 && "sm:grid-cols-2", columns === 3 && "sm:grid-cols-3")}>
				{options.map((option) => (
					<Radio key={option.id} value={option.id} isDisabled={option.isDisabled} className='border-border data-[selected=true]:border-accent mt-0! data-[selected=true]:bg-accent-soft flex h-full min-w-0 items-stretch gap-0 rounded-2xl border transition-colors data-[disabled=true]:opacity-50'>
						<Radio.Content className='flex w-full min-w-0 flex-1 flex-row items-start gap-3 px-3 py-2.5'>
							<Radio.Control className='ring-muted mt-0.5 shrink-0 ring-1 ring-inset in-data-[selected=true]:ring-0'>
								<Radio.Indicator />
							</Radio.Control>
							<span className='flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left'>
								<span className='flex w-full min-w-0 items-center gap-2'>
									{option.icon && <span className='text-muted flex shrink-0 [&>svg]:size-4'>{option.icon}</span>}
									<Label className='min-w-0 truncate'>{option.title}</Label>
									{option.badge && <span className='ms-auto flex shrink-0 items-center gap-1'>{option.badge}</span>}
								</span>
								{option.description && <span className='text-muted text-xs font-normal'>{option.description}</span>}
							</span>
						</Radio.Content>
					</Radio>
				))}
			</div>
		</RadioGroup>
	);
}
