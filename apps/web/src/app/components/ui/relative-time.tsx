"use client";

import { useEffect, useState } from "react";
import { Tooltip } from "@heroui/react";
import { Focusable } from "react-aria-components";
import { formatDateTime, formatRelative } from "@lib/format";
import { cn } from "@lib/cn";

type RelativeTimeProps = {
	value: Date | string | number;
	/** Show the absolute time instead ("6 Dec 2026, 14:02"). */
	absolute?: boolean;
	seconds?: boolean;
	className?: string;
};

/** "5 hr ago" with the absolute time in a tooltip and `<time datetime>`. Re-renders every minute. */
export function RelativeTime({ value, absolute = false, seconds = false, className }: RelativeTimeProps) {
	const date = value instanceof Date ? value : new Date(value);

	const [now, setNow] = useState(() => new Date());

	useEffect(() => {
		if (absolute) return;
		const timer = window.setInterval(() => setNow(new Date()), 60_000);

		return () => window.clearInterval(timer);
	}, [absolute]);

	if (Number.isNaN(date.getTime())) return <span className={cn("text-muted", className)}>—</span>;

	const full = formatDateTime(date, { seconds });
	const text = absolute ? full : formatRelative(date, now);

	return (
		<Tooltip delay={300}>
			{/* A span, not HeroUI's div trigger, so a time can sit inside a paragraph. */}
			<Focusable>
				<span tabIndex={0} className={cn("whitespace-nowrap", className)}>
					<time dateTime={date.toISOString()}>{text}</time>
				</span>
			</Focusable>
			<Tooltip.Content>{full}</Tooltip.Content>
		</Tooltip>
	);
}
