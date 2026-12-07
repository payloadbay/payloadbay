import type { ReactNode } from "react";
import { cn } from "@lib/cn";

type Span = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

const spans: Record<Span, string> = {
	1: "lg:col-span-1",
	2: "lg:col-span-2",
	3: "lg:col-span-3",
	4: "lg:col-span-4",
	5: "lg:col-span-5",
	6: "lg:col-span-6",
	7: "lg:col-span-7",
	8: "lg:col-span-8",
	9: "lg:col-span-9",
	10: "lg:col-span-10",
	11: "lg:col-span-11",
	12: "lg:col-span-12",
};

const mobileSpans = { full: "col-span-2", half: "col-span-1" } as const;

/**
 * The page grid: 12 columns, 16 px gutters, and cards in one row stretch to the
 * same height. Below `lg` it becomes two columns (KPIs pair up, everything else
 * is full width).
 */
function BentoRoot({ children, className }: { children: ReactNode; className?: string }) {
	return <div className={cn("grid grid-cols-2 items-stretch gap-3 sm:gap-4 lg:grid-cols-12", className)}>{children}</div>;
}

type ItemProps = {
	children: ReactNode;
	/** Columns out of 12 on desktop. */
	span?: Span;
	/** On phones: `half` pairs two items side by side (for KPI cards). */
	mobile?: keyof typeof mobileSpans;
	className?: string;
};

function BentoItem({ children, span = 12, mobile = "full", className }: ItemProps) {
	return <div className={cn("flex min-w-0 flex-col *:flex-1", mobileSpans[mobile], spans[span], className)}>{children}</div>;
}

export const BentoGrid = Object.assign(BentoRoot, { Item: BentoItem });
