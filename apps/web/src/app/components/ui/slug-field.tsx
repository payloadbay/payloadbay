"use client";

import type { ReactNode } from "react";
import { Button, Description, FieldError, Label, TextField } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";

/** Lowercase letters, numbers and dashes, starting with a letter or number, at most 63 characters. */
export const slugPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The one error text for a malformed URL name. */
export const slugHint = "Use lowercase letters, numbers and dashes.";

/** Derive a URL name from a display name. */
export function slugify(value: string) {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
}

export type SlugFieldProps = {
	value: string;
	onChange: (value: string) => void;
	/** Show the input instead of the preview row. */
	editing: boolean;
	onEdit: () => void;
	error?: string;
	/** Extra content after the error, such as a "Use acme-2" suggestion. */
	errorAction?: ReactNode;
	isReadOnly?: boolean;
	/** The label; one term everywhere, so only override it with a reason. */
	label?: string;
};

/**
 * The URL name of a new resource: derived from its name and shown as a preview
 * row with an optional Edit, then an input once the user edits it or it is
 * invalid. Every create flow (onboarding, organizations, workspaces, projects,
 * routes) uses this, so the label and the error read the same everywhere.
 */
export function SlugField({ value, onChange, editing, onEdit, error, errorAction, isReadOnly = false, label = "URL name" }: SlugFieldProps) {
	if (!editing) {
		return (
			<p className='text-muted flex min-h-7 min-w-0 items-center gap-1.5 text-xs'>
				<span className='shrink-0'>{label}</span>
				{value ? (
					<code className='text-foreground min-w-0 truncate font-mono' title={value}>
						{value}
					</code>
				) : (
					<span className='min-w-0 truncate'>Filled in from the name</span>
				)}
				{!isReadOnly && (
					<Button size='sm' variant='ghost' className='text-accent h-7 shrink-0 px-1.5 text-xs' onPress={onEdit}>
						Edit
					</Button>
				)}
			</p>
		);
	}

	return (
		<TextField value={value} isInvalid={Boolean(error)} isReadOnly={isReadOnly} maxLength={63} onChange={onChange}>
			<Label>{label}</Label>
			<PlainInput mono />
			<FieldError className='flex flex-wrap items-center gap-x-1'>
				{error}
				{errorAction}
			</FieldError>
			{!error && <Description>Lowercase letters, numbers and dashes.</Description>}
		</TextField>
	);
}
