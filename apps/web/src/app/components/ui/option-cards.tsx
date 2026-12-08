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

/** A choice with consequences, as radio cards. Default to the safest option. */
export function OptionCards({ label, options, value, onChange, columns = 2, className }: OptionCardsProps) {
	return (
		<RadioGroup value={value} onChange={onChange} className={cn("flex flex-col gap-2", className)}>
			<Label>{label}</Label>
			<div className={cn("grid gap-2", columns === 2 && "sm:grid-cols-2", columns === 3 && "sm:grid-cols-3")}>
				{options.map((option) => (
					<Radio key={option.id} value={option.id} isDisabled={option.isDisabled} className='border-border data-[selected=true]:border-accent data-[selected=true]:bg-accent-soft flex min-w-0 cursor-pointer items-start gap-3 rounded-2xl border p-3 transition-colors data-[disabled=true]:opacity-50'>
						<Radio.Control className='mt-0.5'>
							<Radio.Indicator />
						</Radio.Control>
						<Radio.Content className='flex min-w-0 flex-1 flex-col gap-0.5'>
							<span className='flex min-w-0 items-center gap-2'>
								{option.icon && <span className='text-muted shrink-0 [&>svg]:size-4'>{option.icon}</span>}
								<Label className='truncate'>{option.title}</Label>
								{option.badge}
							</span>
							{option.description && <span className='text-muted text-xs'>{option.description}</span>}
						</Radio.Content>
					</Radio>
				))}
			</div>
		</RadioGroup>
	);
}
