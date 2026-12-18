"use client";

import type { ReactNode } from "react";
import { ComboBox, Label, ListBox } from "@heroui/react";
import { IconKey, IconPlus } from "@tabler/icons-react";
import { PlainInput } from "@components/ui/plain-input";

type SecretNameFieldProps = {
	label: string;
	value: string;
	/** Names the field can pick from, such as the secrets bound to a route. */
	names: readonly string[];
	onChange: (name: string) => void;
	/** Offers "Create NAME" for a typed name that isn't in the list. Leave out where the user can't create secrets. */
	onCreate?: (name: string) => void;
	placeholder?: string;
	isDisabled?: boolean;
	/** Shown under the field, such as whether the secret is set. */
	description?: ReactNode;
};

const createKey = "\u0000create";

/** Picks a secret by name: a list of the known ones, free typing, and a create entry for a new name. */
export function SecretNameField({ label, value, names, onChange, onCreate, placeholder, isDisabled = false, description }: SecretNameFieldProps) {
	const typed = value.trim();
	const offerCreate = Boolean(onCreate && typed && !names.includes(typed));

	return (
		<ComboBox
			allowsCustomValue
			allowsEmptyCollection
			menuTrigger='focus'
			variant='secondary'
			className='min-w-0 w-full'
			inputValue={value}
			onInputChange={onChange}
			onSelectionChange={(key) => {
				if (key === createKey) onCreate?.(typed);
				else if (key !== null) onChange(String(key));
			}}
			isDisabled={isDisabled}
			defaultFilter={(text, input) => !input || names.includes(input) || text.toLowerCase().includes(input.toLowerCase())}
		>
			<Label>{label}</Label>
			<ComboBox.InputGroup>
				<PlainInput mono placeholder={placeholder} />
				<ComboBox.Trigger />
			</ComboBox.InputGroup>
			<ComboBox.Popover>
				<ListBox renderEmptyState={() => <p className='text-muted px-3 py-2 text-sm'>No secrets on this route yet. Type a name.</p>}>
					{names.map((name) => (
						<ListBox.Item key={name} id={name} textValue={name}>
							<IconKey size={16} aria-hidden='true' className='text-muted shrink-0' />
							<span className='min-w-0 truncate font-mono text-sm'>{name}</span>
							<ListBox.ItemIndicator />
						</ListBox.Item>
					))}
					{offerCreate ? (
						<ListBox.Item key={createKey} id={createKey} textValue={typed}>
							<IconPlus size={16} aria-hidden='true' className='text-accent shrink-0' />
							<span className='min-w-0 truncate text-sm'>
								Create <span className='font-mono'>{typed}</span>
							</span>
						</ListBox.Item>
					) : null}
				</ListBox>
			</ComboBox.Popover>
			{description}
		</ComboBox>
	);
}
