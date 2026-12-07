"use client";

import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ReferenceArea, Tooltip, XAxis, YAxis } from "recharts";
import { Chart, ChartTooltip, ChartTooltipRow } from "@components/ui/charts";
import { formatCompact, formatDate, formatDateTime, formatNumber, formatTime } from "@lib/format";

/** One series color per outcome, shared by every chart in the app. */
export const outcomeColors = {
	ingress: "var(--accent)",
	accepted: "var(--accent)",
	responseOnly: "var(--chart-teal, #2dd4bf)",
	rejected: "var(--warning)",
	retrying: "var(--warning)",
	failed: "var(--danger)",
	delivered: "var(--success)",
	completed: "var(--success)",
	neutral: "var(--muted)",
} as const;

export type HistogramSeries = { key: string; label: string; color: string };

export type HistogramBin = { time: string | number | Date } & Record<string, number | string | Date>;

type TimeHistogramProps = {
	/** Bins in time order; each has `time` (bin start) and a number per series key. */
	data: HistogramBin[];
	series: HistogramSeries[];
	/** Accessible summary: "24-hour traffic: 1,301 requests, 106 failed". */
	label: string;
	height?: number;
	/** Bins of a day or longer label the axis with dates instead of times. */
	binMinutes?: number;
	/** Drag across bars to choose a range. Receives the start of the first and the end of the last bin. */
	onRangeSelect?: (from: Date, to: Date) => void;
	/** Stack the series (default) or draw them side by side. */
	stacked?: boolean;
	className?: string;
};

/**
 * Stacked bars over time, colored by outcome, newest on the right. The one
 * chart for traffic on Overview, Events, Project, Route, Usage and Admin.
 */
export function TimeHistogram({ data, series, label, height = 200, binMinutes = 60, onRangeSelect, stacked = true, className }: TimeHistogramProps) {
	const [dragStart, setDragStart] = useState<number | null>(null);
	const [dragEnd, setDragEnd] = useState<number | null>(null);

	const rows = useMemo(() => data.map((bin) => ({ ...bin, t: new Date(bin.time).getTime() })), [data]);

	const daily = binMinutes >= 24 * 60;

	const tick = (value: number) => (daily ? formatDate(value).replace(/ \d{4}$/, "") : formatTime(value));

	const interval = Math.max(0, Math.ceil(rows.length / 6) - 1);

	function finishDrag() {
		if (onRangeSelect && dragStart !== null && dragEnd !== null && dragStart !== dragEnd) {
			const from = Math.min(dragStart, dragEnd);
			const to = Math.max(dragStart, dragEnd) + binMinutes * 60_000;
			onRangeSelect(new Date(from), new Date(to));
		}

		setDragStart(null);
		setDragEnd(null);
	}

	return (
		<Chart label={label} height={height} className={className}>
			<BarChart
				data={rows}
				margin={{
					top: 4,
					right: 0,
					bottom: 0,
					left: 0,
				}}
				barCategoryGap='18%'
				onMouseDown={onRangeSelect ? (state) => state?.activeLabel !== undefined && setDragStart(Number(state.activeLabel)) : undefined}
				onMouseMove={onRangeSelect ? (state) => dragStart !== null && state?.activeLabel !== undefined && setDragEnd(Number(state.activeLabel)) : undefined}
				onMouseUp={onRangeSelect ? finishDrag : undefined}
				onMouseLeave={onRangeSelect ? () => (setDragStart(null), setDragEnd(null)) : undefined}
			>
				<CartesianGrid vertical={false} stroke='var(--muted)' strokeOpacity={0.15} />
				<XAxis dataKey='t' tickFormatter={tick} interval={interval} tick={{ fill: "var(--muted)", fontSize: 10 }} tickLine={false} axisLine={false} minTickGap={8} />
				<YAxis allowDecimals={false} width={32} tickCount={4} tickFormatter={(value: number) => formatCompact(value)} tick={{ fill: "var(--muted)", fontSize: 10 }} tickLine={false} axisLine={false} />
				<Tooltip
					cursor={{ fill: "var(--default)", fillOpacity: 0.5 }}
					content={({ active, payload, label: time }) =>
						active && payload?.length ? (
							<ChartTooltip title={daily ? formatDate(Number(time)) : formatDateTime(Number(time))}>
								{[...payload].reverse().map((entry) => (
									<ChartTooltipRow key={String(entry.dataKey)} label={entry.name} color={entry.color} value={formatNumber(Number(entry.value ?? 0))} />
								))}
							</ChartTooltip>
						) : null
					}
				/>
				{series.map((item, index) => (
					<Bar key={item.key} dataKey={item.key} name={item.label} stackId={stacked ? "outcome" : undefined} fill={item.color} radius={stacked && index === series.length - 1 ? [3, 3, 0, 0] : stacked ? 0 : [3, 3, 0, 0]} isAnimationActive={false} />
				))}
				{dragStart !== null && dragEnd !== null && <ReferenceArea x1={Math.min(dragStart, dragEnd)} x2={Math.max(dragStart, dragEnd)} fill='var(--accent)' fillOpacity={0.15} />}
			</BarChart>
		</Chart>
	);
}

/** Legend row for a histogram: colored dots with labels and totals. */
export function HistogramLegend({ series, totals }: { series: HistogramSeries[]; totals?: Record<string, number> }) {
	return (
		<ul className='text-muted flex flex-wrap items-center gap-x-4 gap-y-1 text-xs'>
			{series.map((item) => (
				<li key={item.key} className='flex items-center gap-1.5 whitespace-nowrap'>
					<span aria-hidden='true' className='size-2 rounded-full' style={{ background: item.color }} />
					{item.label}
					{totals && <span className='text-foreground font-medium tabular-nums'>{formatNumber(totals[item.key] ?? 0)}</span>}
				</li>
			))}
		</ul>
	);
}
