"use client";

import { useState } from "react";
import { Card } from "@heroui/react";
import type { TrafficSnapshot } from "@types";
import { formatNumber, pluralize } from "@lib/format";
import { QuickTabs } from "@components/ui/filter-bar";
import { HistogramLegend, TimeHistogram, outcomeColors, type HistogramBin, type HistogramSeries } from "@components/ui/time-histogram";

/** The `/overview` series also carries per-hour outcome splits that the shared type doesn't declare yet. */
export type TrafficPoint = TrafficSnapshot["series"][number] & Partial<Record<"responded" | "errored" | "delivered" | "failed", number>>;

export type TrafficDirection = "incoming" | "outgoing";

const incomingSeries: HistogramSeries[] = [
	{ key: "accepted", label: "Accepted", color: outcomeColors.accepted },
	{ key: "responded", label: "Response only", color: outcomeColors.responseOnly },
	{ key: "rejected", label: "Rejected", color: outcomeColors.rejected },
	{ key: "errored", label: "Errored", color: outcomeColors.failed },
];

const outgoingSeries: HistogramSeries[] = [
	{ key: "delivered", label: "Delivered", color: outcomeColors.delivered },
	{ key: "failed", label: "Failed", color: outcomeColors.failed },
	{ key: "pending", label: "In progress", color: outcomeColors.neutral },
];

function binsFor(overview: TrafficSnapshot): HistogramBin[] {
	return (overview.series as TrafficPoint[]).map((point) => {
		const delivered = point.delivered ?? 0;
		const failed = point.failed ?? 0;

		return {
			time: point.hour,
			accepted: point.accepted,
			responded: point.responded ?? 0,
			rejected: point.rejected,
			errored: point.errored ?? 0,
			delivered,
			failed,
			pending: Math.max(0, point.deliveries - delivered - failed),
		};
	});
}

/** Sums each series over the window, for the legend. */
function totalsFor(bins: HistogramBin[], series: HistogramSeries[]) {
	return Object.fromEntries(series.map((item) => [item.key, bins.reduce((sum, bin) => sum + Number(bin[item.key] ?? 0), 0)]));
}

/** The direction to show first: outgoing when deliveries fail, otherwise incoming. */
export function defaultDirection(overview: TrafficSnapshot): TrafficDirection {
	return (overview.totals.failed ?? 0) > 0 ? "outgoing" : "incoming";
}

/** One direction of the 24-hour traffic as stacked hourly bars with its legend. */
export function TrafficHistogram({ overview, direction, height = 180 }: { overview: TrafficSnapshot; direction: TrafficDirection; height?: number }) {
	const bins = binsFor(overview);
	const candidates = direction === "incoming" ? incomingSeries : outgoingSeries;
	const totals = totalsFor(bins, candidates);

	// Keep the two main outcomes visible even at zero; extra outcomes appear only when they occurred.
	const series = candidates.filter((item, index) => index < 2 || (totals[item.key] ?? 0) > 0);

	const label = direction === "incoming" ? `24-hour traffic: ${pluralize(overview.totals.ingress ?? 0, "incoming request")}, ${formatNumber(overview.totals.accepted ?? 0)} accepted, ${formatNumber(overview.totals.rejected ?? 0)} rejected` : `24-hour traffic: ${pluralize(overview.totals.deliveries ?? 0, "outgoing attempt")}, ${formatNumber(overview.totals.delivered ?? 0)} delivered, ${formatNumber(overview.totals.failed ?? 0)} failed`;

	return (
		<div className='flex min-w-0 flex-col gap-3'>
			<HistogramLegend series={series} totals={totals} />
			<TimeHistogram data={bins} series={series} label={label} height={height} />
		</div>
	);
}

/** Traffic card with an Incoming / Outgoing switch. Used where only one chart fits (route page, phones). */
export function TrafficChart({ overview, title = "Traffic per hour", height = 180 }: { overview: TrafficSnapshot; title?: string; height?: number }) {
	const [direction, setDirection] = useState<TrafficDirection>(() => defaultDirection(overview));

	return (
		<Card className='min-w-0'>
			<Card.Header className='flex flex-row flex-wrap items-center justify-between gap-3'>
				<Card.Title>{title}</Card.Title>
				<QuickTabs
					label='Traffic direction'
					tabs={[
						{ id: "incoming", label: "Incoming" },
						{ id: "outgoing", label: "Outgoing" },
					]}
					value={direction}
					onChange={(next) => setDirection(next as TrafficDirection)}
					className='w-full sm:w-auto'
				/>
			</Card.Header>
			<Card.Content>
				<TrafficHistogram overview={overview} direction={direction} height={height} />
			</Card.Content>
		</Card>
	);
}
