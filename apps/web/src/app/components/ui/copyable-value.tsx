"use client";

import { Button, Tooltip, toast } from "@heroui/react";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { useState } from "react";
import { cn } from "@lib/cn";

type CopyableValueProps = {
	value: string;
	/** What the value is, for the copy button and toast ("Receiving URL"). */
	label: string;
	/** Characters kept at the end when the value is truncated in the middle. */
	tail?: number;
	/** Hide the copy button (the value is still selectable). */
	copy?: boolean;
	className?: string;
};

/** Lowercases the first word for running text but keeps acronyms: "URL" stays "URL", "Event ID" → "event ID". */
function lowerFirst(text: string) {
	return text.replace(/^[A-Z][a-z]/, (start) => start.toLowerCase());
}

/**
 * URLs, IDs, tokens and env var names: monospace, one line, truncated in the
 * middle so the start and end stay visible, with a copy button and the full
 * value in a tooltip. Never wraps or widens its container.
 */
export function CopyableValue({ value, label, tail = 12, copy = true, className }: CopyableValueProps) {
	const [copied, setCopied] = useState(false);

	const head = value.length > tail * 2 ? value.slice(0, -tail) : value;
	const end = value.length > tail * 2 ? value.slice(-tail) : "";

	async function copyValue() {
		try {
			await navigator.clipboard.writeText(value);
			setCopied(true);
			toast.success(`${label} copied`, { timeout: 2500 });
			window.setTimeout(() => setCopied(false), 2000);
		} catch {
			toast.danger("Couldn't copy", { description: "Select the value and copy it by hand.", timeout: 6000 });
		}
	}

	return (
		<span className={cn("flex min-w-0 max-w-full items-center gap-1", className)}>
			<Tooltip delay={300}>
				<Tooltip.Trigger className='flex min-w-0 font-mono text-[0.8125rem]' aria-label={`${label}: ${value}`}>
					{/* The head keeps at least the scheme and host; the tail gives way only after that. */}
					<span className={cn("truncate", end ? "min-w-[8ch]" : "min-w-0")}>{head}</span>
					{end && <span className='min-w-0 shrink-[0.01] overflow-hidden whitespace-pre'>{end}</span>}
				</Tooltip.Trigger>
				<Tooltip.Content className='max-w-[min(32rem,90vw)] break-all font-mono text-xs'>{value}</Tooltip.Content>
			</Tooltip>
			{copy && (
				<Button isIconOnly size='sm' variant='ghost' aria-label={`Copy ${lowerFirst(label)}`} onPress={() => void copyValue()} className='shrink-0'>
					{copied ? <IconCheck size={16} aria-hidden='true' /> : <IconCopy size={16} aria-hidden='true' />}
				</Button>
			)}
		</span>
	);
}
