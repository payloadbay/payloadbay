"use client";

import { SelectionIndicator, ToggleButton, ToggleButtonGroup } from "react-aria-components";
import { cn } from "@lib/cn";

export interface SegmentProps {
	label: string;
	value: string;
	onChange: (value: string) => void;
	items: Array<{ id: string; label: string; isDisabled?: boolean }>;
	className?: string;
	itemClassName?: string;
}

export function Segment({ label, value, onChange, items, className, itemClassName }: SegmentProps) {
	return (
		<ToggleButtonGroup
			aria-label={label}
			selectedKeys={[value]}
			selectionMode='single'
			disallowEmptySelection
			orientation='horizontal'
			className={cn("bg-default isolate inline-flex w-fit gap-0.5 rounded-full p-1", className)}
			onSelectionChange={(keys) => {
				const next = keys.values().next().value;
				if (next !== undefined) onChange(String(next));
			}}
		>
			{items.map((item) => (
				<ToggleButton
					key={item.id}
					data-segment-item=''
					id={item.id}
					isDisabled={item.isDisabled}
					className={cn(
						"text-muted relative min-h-8 cursor-(--cursor-interactive,pointer) rounded-full border-0 bg-transparent px-4 py-1.5 text-[14px] font-medium outline-offset-2 transition-[color,opacity] duration-150 motion-reduce:transition-none",
						"data-[selected]:text-(--segment-foreground,var(--foreground)) data-[hovered]:not-data-[selected]:opacity-70 data-[disabled]:cursor-default data-[disabled]:opacity-(--disabled-opacity,0.5) data-[focus-visible]:outline-2 data-[focus-visible]:outline-focus",
						itemClassName,
					)}
				>
					<SelectionIndicator data-segment-indicator='' className='bg-(--segment,var(--surface)) shadow-surface pointer-events-none absolute inset-0 -z-10 rounded-[inherit] transition-[translate,width,height] duration-250 ease-out motion-reduce:transition-none' />
					<span className='relative'>{item.label}</span>
				</ToggleButton>
			))}
		</ToggleButtonGroup>
	);
}
