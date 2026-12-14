"use client";

import { Chip, Tooltip } from "@heroui/react";
import { resolveStatus, type StatusDomain } from "@lib/status";
import { cn } from "@lib/cn";

type StatusChipProps = {
	/** Which vocabulary the status belongs to. */
	domain: StatusDomain;
	/** The raw state from the API. */
	status: string | null | undefined;
	size?: "sm" | "md";
	/** Show a leading dot (used for live and health states). */
	dot?: boolean;
	/** Replaces the dictionary label while keeping its color, for values such as "HTTP 503" in the `http` domain. */
	label?: string;
	/** Appended to the label: "Current · v3". */
	suffix?: string;
	className?: string;
};

/** The only way to show a status. Label and color come from `@lib/status`. */
export function StatusChip({ domain, status, size = "sm", dot = false, label, suffix, className }: StatusChipProps) {
	const resolved = resolveStatus(domain, status);
	const text = (label ?? resolved.label) + (suffix ? ` · ${suffix}` : "");

	const chip = (
		<Chip size={size} variant='soft' color={resolved.color} className={cn("shrink-0 whitespace-nowrap", className)}>
			{dot && <span aria-hidden='true' className='size-1.5 rounded-full bg-current' />}
			<Chip.Label>{text}</Chip.Label>
		</Chip>
	);

	if (!resolved.description) return chip;

	return (
		<Tooltip delay={300}>
			<Tooltip.Trigger aria-label={`${text}: ${resolved.description}`}>{chip}</Tooltip.Trigger>
			<Tooltip.Content>{resolved.description}</Tooltip.Content>
		</Tooltip>
	);
}
