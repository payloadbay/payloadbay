"use client";

import type { ComponentProps } from "react";
import { Input, TextArea } from "@heroui/react";
import { cn } from "@lib/cn";

/**
 * Attributes that keep browsers and password managers (1Password, LastPass,
 * Bitwarden) away from a field that is not a credential. Spread them onto
 * inputs that are not `PlainInput` or `PlainTextArea`, such as
 * `NumberField.Input`, `SearchField.Input` and `InputGroup.Input`.
 */
export const plainFieldProps = {
	autoComplete: "off",
	"data-1p-ignore": "true",
	"data-lpignore": "true",
	"data-bwignore": "true",
} as const;

type MonoProps = {
	/** Technical values (URLs, slugs, headers, paths): monospace and no spell check. */
	mono?: boolean;
};

/** Placeholders are examples, so they stay clearly dimmer than typed values. */
const placeholderClass = "placeholder:text-muted/60";

/** Add the placeholder and mono classes to a className that may be a React Aria render function. */
function withMono<T>(className: string | ((values: T) => string) | undefined, mono: boolean) {
	const extra = cn(placeholderClass, mono && "font-mono");
	if (typeof className === "function") return (values: T) => cn(extra, className(values));

	return cn(extra, className);
}

export type PlainInputProps = ComponentProps<typeof Input> & MonoProps;

export type PlainTextAreaProps = ComponentProps<typeof TextArea> & MonoProps;

/**
 * HeroUI `Input` for every field that is not a credential: names, URLs, slugs,
 * descriptions, headers and search. It opts out of autofill so password
 * managers don't offer logins on a "Name" field. Use the plain HeroUI `Input`
 * with the real `autoComplete` token (`email`, `one-time-code`,
 * `new-password`) only for sign-in, sign-up and secret fields.
 */
export function PlainInput({ mono = false, className, variant = "secondary", ...props }: PlainInputProps) {
	return <Input {...plainFieldProps} spellCheck={mono ? false : undefined} variant={variant} {...props} className={withMono(className, mono)} />;
}

/** `PlainInput` for multi-line values such as header lists or descriptions. */
export function PlainTextArea({ mono = false, className, variant = "secondary", ...props }: PlainTextAreaProps) {
	return <TextArea {...plainFieldProps} spellCheck={mono ? false : undefined} variant={variant} {...props} className={withMono(className, mono)} />;
}
