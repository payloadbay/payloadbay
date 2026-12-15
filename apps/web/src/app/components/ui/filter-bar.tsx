"use client";

import { useRef, type ReactNode } from "react";
import { Badge, Button, Chip, CloseButton, Kbd, ListBox, Popover, SearchField, Select, Tabs } from "@heroui/react";
import { plainFieldProps } from "@components/ui/plain-input";
import { IconAdjustmentsHorizontal } from "@tabler/icons-react";
import { cn } from "@lib/cn";
import { formatNumber } from "@lib/format";
import { useSingleKeyShortcut, useSingleKeyShortcuts } from "./use-shortcuts";

export type ActiveFilter = { id: string; label: string; onRemove: () => void };

type FilterBarProps = {
	search?: { value: string; onChange: (value: string) => void; placeholder: string };
	/** Selects shown inline on desktop (time range, route). */
	children?: ReactNode;
	/** The rest of the filters, in the Filters popover (bottom sheet on phones). */
	more?: ReactNode;
	active?: ActiveFilter[];
	onClearAll?: () => void;
	className?: string;
};

/**
 * One filter row: search (`/` focuses it), the most used selects, a Filters
 * button for the rest, and removable chips for what's active. Callers keep
 * filter values in the URL.
 */
export function FilterBar({ search, children, more, active = [], onClearAll, className }: FilterBarProps) {
	const searchRef = useRef<HTMLInputElement>(null);

	const [singleKey] = useSingleKeyShortcuts();

	useSingleKeyShortcut(
		["/"],
		(_key, event) => {
			event.preventDefault();
			searchRef.current?.focus();
		},
		Boolean(search),
	);

	return (
		<div className={cn("flex min-w-0 flex-col gap-2", className)}>
			<div className='flex min-w-0 items-center gap-2'>
				{search && (
					<SearchField aria-label={search.placeholder} value={search.value} onChange={search.onChange} className='min-w-0 flex-1 md:max-w-sm'>
						<SearchField.Group>
							<SearchField.SearchIcon />
							<SearchField.Input {...plainFieldProps} ref={searchRef} placeholder={search.placeholder} />
							<SearchField.ClearButton />
							{!search.value && singleKey && <Kbd className='mr-2 hidden md:inline-flex'>/</Kbd>}
						</SearchField.Group>
					</SearchField>
				)}
				<div className='hidden min-w-0 items-center gap-2 md:flex'>{children}</div>
				{(more || children) && (
					<Popover>
						<Badge.Anchor>
							<Button variant='secondary' aria-label='Filters' className={cn("shrink-0", !more && "md:hidden")}>
								<IconAdjustmentsHorizontal size={18} aria-hidden='true' />
								<span className='hidden md:inline'>Filters</span>
							</Button>
							{active.length > 0 && (
								<Badge color='accent' size='sm' className='md:hidden'>
									{active.length}
								</Badge>
							)}
						</Badge.Anchor>
						<Popover.Content placement='bottom end' className='max-h-[min(32rem,80dvh)] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto'>
							<Popover.Dialog aria-label='Filters' className='flex flex-col gap-4 p-4'>
								<div className='flex flex-col gap-3 md:hidden'>{children}</div>
								{more}
							</Popover.Dialog>
						</Popover.Content>
					</Popover>
				)}
			</div>
			{active.length > 0 && (
				<div className='flex min-w-0 flex-wrap items-center gap-2'>
					{active.map((filter) => (
						<Chip key={filter.id} size='sm' variant='soft' className='max-w-full'>
							<Chip.Label className='truncate'>{filter.label}</Chip.Label>
							<CloseButton aria-label={`Remove filter ${filter.label}`} onPress={filter.onRemove} className='-mr-1 size-4' />
						</Chip>
					))}
					{onClearAll && (
						<Button size='sm' variant='tertiary' onPress={onClearAll}>
							Clear all
						</Button>
					)}
				</div>
			)}
		</div>
	);
}

export type FilterOption = { id: string; label: string };

/** A compact Select for the filter row. */
type FilterSelectProps = {
	label: string;
	value: string;
	options: FilterOption[];
	onChange: (value: string) => void;
	className?: string;
};

export function FilterSelect({ label, value, options, onChange, className }: FilterSelectProps) {
	return (
		<Select aria-label={label} variant='secondary' value={value} onChange={(key) => onChange(String(key ?? ""))} className={cn("w-full md:w-44", className)}>
			<Select.Trigger>
				<Select.Value className='truncate' />
				<Select.Indicator />
			</Select.Trigger>
			<Select.Popover>
				<ListBox>
					{options.map((option) => (
						<ListBox.Item key={option.id} id={option.id} textValue={option.label}>
							{option.label}
							<ListBox.ItemIndicator />
						</ListBox.Item>
					))}
				</ListBox>
			</Select.Popover>
		</Select>
	);
}

export type QuickTab = {
	id: string;
	label: string;
	/** A shorter label for phones ("Attention" for "Needs attention"), so the segments fit at 390 px. */
	shortLabel?: string;
	count?: number;
};

/**
 * Segmented tabs with counts for the common question ("All · Needs attention ·
 * In progress"). On phones the segments share the width equally; more than four
 * tabs become a Select so nothing runs off screen.
 */
type QuickTabsProps = {
	label: string;
	tabs: QuickTab[];
	value: string;
	onChange: (id: string) => void;
	className?: string;
};

export function QuickTabs({ label, tabs, value, onChange, className }: QuickTabsProps) {
	const tabLabel = (tab: QuickTab) => (tab.count === undefined ? tab.label : `${tab.label} ${formatNumber(tab.count)}`);

	if (tabs.length > 4) {
		return (
			<div className={className}>
				<FilterSelect label={label} value={value} options={tabs.map((tab) => ({ id: tab.id, label: tabLabel(tab) }))} onChange={onChange} className='md:hidden' />
				<TabsRow label={label} tabs={tabs} value={value} onChange={onChange} className='hidden md:flex' />
			</div>
		);
	}

	return <TabsRow label={label} tabs={tabs} value={value} onChange={onChange} className={className} />;
}

function TabsRow({ label, tabs, value, onChange, className }: QuickTabsProps) {
	return (
		<Tabs selectedKey={value} onSelectionChange={(key) => onChange(String(key))} variant='secondary' className={cn("min-w-0", className)}>
			<Tabs.ListContainer className='w-full md:w-auto'>
				<Tabs.List aria-label={label} className='w-full md:w-auto'>
					{tabs.map((tab) => (
						<Tabs.Tab key={tab.id} id={tab.id} className='w-auto min-w-0 flex-1 max-sm:px-1.5 max-sm:text-[13px] md:flex-none'>
							{tab.shortLabel ? (
								<>
									<span className='truncate sm:hidden'>{tab.shortLabel}</span>
									<span className='truncate max-sm:hidden'>{tab.label}</span>
								</>
							) : (
								<span className='truncate'>{tab.label}</span>
							)}
							{tab.count !== undefined && <span className='text-muted ml-1.5 tabular-nums'>{formatNumber(tab.count)}</span>}
							<Tabs.Indicator />
						</Tabs.Tab>
					))}
				</Tabs.List>
			</Tabs.ListContainer>
		</Tabs>
	);
}

/** Replaces the filter row while rows are selected: "3 selected · Select all 12 · Clear · <action>". */
export function SelectionBar({
	count,
	total,
	onSelectAll,
	selectAllLabel,
	onClear,
	children,
}: {
	count: number;
	total?: number;
	onSelectAll?: () => void;
	/** For example "Select all 4 replayable in Needs attention". */
	selectAllLabel?: string;
	onClear: () => void;
	children: ReactNode;
}) {
	return (
		<div role='toolbar' aria-label='Selection' className='bg-surface-secondary flex min-h-10 min-w-0 flex-wrap items-center gap-2 rounded-2xl px-3 py-1.5'>
			<span className='text-sm font-medium whitespace-nowrap'>{formatNumber(count)} selected</span>
			{onSelectAll && total !== undefined && total > count && (
				<Button size='sm' variant='tertiary' onPress={onSelectAll}>
					{selectAllLabel ?? `Select all ${formatNumber(total)}`}
				</Button>
			)}
			<Button size='sm' variant='ghost' onPress={onClear}>
				Clear
			</Button>
			<div className='ml-auto flex items-center gap-2'>{children}</div>
		</div>
	);
}
