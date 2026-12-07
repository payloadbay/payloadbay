"use client";

import type { ReactNode } from "react";
import { Button, Dropdown, Label } from "@heroui/react";
import { IconDots } from "@tabler/icons-react";

export type RowMenuItem = {
	id: string;
	label: string;
	icon?: ReactNode;
	onAction?: () => void;
	href?: string;
	/** Destructive items go last, in danger color, and should open a `ConfirmDialog`. */
	danger?: boolean;
	isDisabled?: boolean;
	/** Why it's disabled, or what it does. */
	description?: string;
};

type RowMenuProps = {
	/** Names the row: "Actions for Clipify". */
	label: string;
	items: RowMenuItem[];
	size?: "sm" | "md";
};

/**
 * The ⋯ menu at the right edge of a row or card. Destructive items are always
 * moved to the bottom, below a separator.
 */
export function RowMenu({ label, items, size = "sm" }: RowMenuProps) {
	const regular = items.filter((item) => !item.danger);
	const destructive = items.filter((item) => item.danger);
	const disabledKeys = items.filter((item) => item.isDisabled).map((item) => item.id);

	const renderItem = (item: RowMenuItem) => (
		<Dropdown.Item key={item.id} id={item.id} textValue={item.label} href={item.href} variant={item.danger ? "danger" : undefined}>
			{item.icon && <span className='shrink-0 [&>svg]:size-4'>{item.icon}</span>}
			<div className='flex min-w-0 flex-col'>
				<Label>{item.label}</Label>
				{item.description && <span className='text-muted text-xs'>{item.description}</span>}
			</div>
		</Dropdown.Item>
	);

	return (
		<Dropdown>
			<Button isIconOnly size={size} variant='ghost' aria-label={label} className='shrink-0'>
				<IconDots size={18} aria-hidden='true' />
			</Button>
			<Dropdown.Popover placement='bottom end' className='min-w-48'>
				<Dropdown.Menu aria-label={label} disabledKeys={disabledKeys} onAction={(key) => items.find((item) => item.id === key)?.onAction?.()}>
					{regular.length > 0 && <Dropdown.Section id='actions'>{regular.map(renderItem)}</Dropdown.Section>}
					{destructive.length > 0 && (
						<Dropdown.Section id='destructive' className={regular.length > 0 ? "border-separator mt-1 border-t pt-1" : undefined}>
							{destructive.map(renderItem)}
						</Dropdown.Section>
					)}
				</Dropdown.Menu>
			</Dropdown.Popover>
		</Dropdown>
	);
}
