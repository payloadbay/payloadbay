import type { CSSProperties } from "react";
import { cn } from "@lib/cn";

export type MeterSegment = { value: number; color: "success" | "danger" | "warning" | "accent" | "default"; label: string };

const fills: Record<MeterSegment["color"], string> = {
	success: "bg-success",
	danger: "bg-danger",
	warning: "bg-warning",
	accent: "bg-accent",
	default: "bg-default",
};

type SegmentedMeterProps = {
	segments: MeterSegment[];
	/** Read by screen readers: "1 of 107 delivered". */
	valueText: string;
	/** Total the segments are measured against; defaults to their sum. */
	total?: number;
	size?: "sm" | "md";
	className?: string;
};

/** A thin bar split into success / danger / warning parts. Used in KPI cards, event rows and usage limits. */
export function SegmentedMeter({ segments, valueText, total, size = "sm", className }: SegmentedMeterProps) {
	const sum = total ?? segments.reduce((acc, segment) => acc + segment.value, 0);

	return (
		<div role='meter' aria-valuemin={0} aria-valuemax={sum} aria-valuenow={segments[0]?.value ?? 0} aria-valuetext={valueText} className={cn("bg-default flex w-full overflow-hidden rounded-full", size === "sm" ? "h-1.5" : "h-2", className)}>
			{sum > 0 && segments.filter((segment) => segment.value > 0).map((segment) => <span key={segment.label} title={`${segment.label}: ${segment.value}`} className={cn("h-full min-w-0.5", fills[segment.color])} style={{ width: `${(segment.value / sum) * 100}%` } as CSSProperties} />)}
		</div>
	);
}
