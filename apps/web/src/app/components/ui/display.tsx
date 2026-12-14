"use client";

import { useId, type ComponentProps, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { SegmentedMeter, type MeterSegment } from "@components/ui/segmented-meter";
import { AreaChart as SparklineChart, Area, ResponsiveContainer } from "recharts";
import { Card, Checkbox, ProgressBar } from "@heroui/react";
import { Virtualizer, ListLayout } from "react-aria-components/Virtualizer";
import { GridList, GridListItem, composeRenderProps, type GridListProps } from "react-aria-components";
import { NumberValue, TrendChip } from "./feedback";
import { cn } from "@lib/cn";

export function ItemCard({
	icon,
	title,
	description,
	action,
	children,
	className = "",
	...props
}: Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
	icon?: ReactNode;
	title: ReactNode;
	description?: ReactNode;
	action?: ReactNode;
}) {
	return (
		<div {...props} className={cn("bg-surface flex items-center gap-3 rounded-xl px-4 py-3", className)}>
			{icon && <span className='bg-default flex size-9 shrink-0 items-center justify-center rounded-lg'>{icon}</span>}
			<div className='min-w-0 flex-1'>
				<h3 className='text-sm font-medium'>{title}</h3>
				{description && <p className='text-sm text-muted'>{description}</p>}
				{children}
			</div>
			{action && <div className='shrink-0'>{action}</div>}
		</div>
	);
}

export interface ItemCardGroupProps {
	title?: ReactNode;
	description?: ReactNode;
	children: ReactNode;
	layout?: "list" | "grid";
}

export function ItemCardGroup({ title, description, children, layout = "list" }: ItemCardGroupProps) {
	return (
		<section data-layout={layout}>
			{title && (
				<header className='m-0 px-4 py-3'>
					<h2 className='text-[14px] font-medium'>{title}</h2>
					{description && <p className='text-muted text-[12px]'>{description}</p>}
				</header>
			)}
			<div className={layout === "grid" ? "grid gap-3 sm:grid-cols-2" : "divide-separator divide-y overflow-hidden"}>{children}</div>
		</section>
	);
}

export interface KPIRootProps {
	title: string;
	/** A number is locale-formatted; a string is shown as given (for example a duration). */
	value: number | string;
	description?: ReactNode;
	trend?: { direction: "up" | "down" | "neutral"; label: string; positive?: "up" | "down" };
	progress?: number;
	icon?: ReactNode;
	format?: ComponentProps<typeof NumberValue>["format"];
	chart?: ReactNode;
	/** Split meter under the value, for example delivered vs failed. */
	segments?: MeterSegment[];
	/** Screen-reader text for `segments`: "1 of 107 delivered". */
	segmentsLabel?: string;
	/** Trend shown as a chip instead of `trend`, for example a status-colored "99% failed". */
	badge?: ReactNode;
}

function KPIRoot({ title, value, description, trend, progress, icon, format, chart, segments, segmentsLabel, badge }: KPIRootProps) {
	return (
		<Card data-kpi='' className='gap-3 p-4 [&>[data-kpi-chart]]:mt-2 [&>[data-kpi-chart]]:-mr-4 [&>[data-kpi-chart]]:-mb-4 [&>[data-kpi-chart]]:-ml-4 [&>[data-kpi-chart]]:rounded-b-[inherit] [&>[data-kpi-chart]:has(+[data-kpi-footer])]:mb-0 [&>[data-kpi-chart]:has(+[data-kpi-footer])]:rounded-none'>
			<div className='mb-1 flex items-center justify-between'>
				<h3 className='text-muted truncate text-sm leading-5 font-medium'>{title}</h3>
				{icon}
			</div>
			<div data-kpi-content='' className='grid flex-1 grid-cols-[1fr_auto] items-center gap-2'>
				{typeof value === "number" ? <NumberValue value={value} format={format} className='text-2xl leading-8 font-semibold tracking-tight tabular-nums' /> : <span className='text-2xl leading-8 font-semibold tracking-tight tabular-nums'>{value}</span>}
				{badge}
				{!badge && trend && (
					<TrendChip trend={trend.direction} positive={trend.positive}>
						{trend.label}
					</TrendChip>
				)}
			</div>
			{chart}
			{(description || progress !== undefined || segments) && (
				<div data-kpi-footer='' className='-mb-1 flex flex-col items-stretch gap-2'>
					{segments && <SegmentedMeter segments={segments} valueText={segmentsLabel ?? title} />}
					{description && (
						<p className='line-clamp-2 text-xs text-muted' title={typeof description === "string" ? description : undefined}>
							{description}
						</p>
					)}
					{progress !== undefined && (
						<ProgressBar aria-label={`${title} progress`} value={progress}>
							<ProgressBar.Track>
								<ProgressBar.Fill />
							</ProgressBar.Track>
						</ProgressBar>
					)}
				</div>
			)}
		</Card>
	);
}

export interface KPISparklineProps {
	data: Record<string, unknown>[];
	dataKey?: string;
	color?: string;
	height?: number;
	label?: string;
}

export function KPISparkline({ data, dataKey = "value", color = "var(--accent)", height = 80, label = "Recent trend" }: KPISparklineProps) {
	const gradient = `kpi-gradient-${useId().replace(/[^a-z0-9]/gi, "")}`;

	return (
		<div data-kpi-chart='' className='h-(--chart-height) overflow-hidden mask-[linear-gradient(to_right,transparent,black_10%,black_90%,transparent)]' role='img' aria-label={label} style={{ "--chart-height": `${height}px` } as CSSProperties}>
			<ResponsiveContainer width='100%' height='100%'>
				<SparklineChart
					data={data}
					margin={{
						top: 4,
						right: 0,
						bottom: 0,
						left: 0,
					}}
				>
					<defs>
						<linearGradient id={gradient} x1='0' x2='0' y1='0' y2='1'>
							<stop offset='0%' stopColor={color} stopOpacity={0.2} />
							<stop offset='100%' stopColor={color} stopOpacity={0.02} />
						</linearGradient>
					</defs>
					<Area dataKey={dataKey} stroke={color} strokeWidth={2} fill={`url(#${gradient})`} type='monotone' isAnimationActive={false} />
				</SparklineChart>
			</ResponsiveContainer>
		</div>
	);
}

export const KPI = Object.assign(KPIRoot, { Chart: KPISparkline });

export const KPIGroup = Object.assign(
	function KPIGroupRoot({ children, className = "", orientation = "horizontal" }: { children: ReactNode; className?: string; orientation?: "horizontal" | "vertical" }) {
		return (
			<div className={cn("group/kpi bg-surface flex gap-0 overflow-hidden rounded-xl [&>[data-kpi]]:min-w-auto [&>[data-kpi]]:flex-1 [&>[data-kpi]]:rounded-none [&>[data-kpi]]:shadow-none", orientation === "vertical" ? "flex-col" : "flex-nowrap", className)} data-orientation={orientation}>
				{children}
			</div>
		);
	},
	{
		Separator: function Separator() {
			return <span aria-hidden='true' className='bg-separator my-4 h-auto w-px shrink-0 group-data-[orientation=vertical]/kpi:m-0 group-data-[orientation=vertical]/kpi:h-px group-data-[orientation=vertical]/kpi:w-auto' />;
		},
	},
);

export const Widget = Object.assign(
	function WidgetRoot(props: ComponentProps<typeof Card>) {
		return <Card data-widget='' {...props} className={cn("bg-surface-secondary gap-0 overflow-hidden p-0", typeof props.className === "string" ? props.className : undefined)} />;
	},
	{
		Header: function Header(props: ComponentProps<typeof Card.Header>) {
			return <Card.Header data-widget-header='' {...props} className={cn("flex-row items-center justify-between gap-3 px-4 py-2", typeof props.className === "string" ? props.className : undefined)} />;
		},
		Title: function Title(props: ComponentProps<typeof Card.Title>) {
			return <Card.Title {...props} className={cn("text-[14px] font-semibold", typeof props.className === "string" ? props.className : undefined)} />;
		},
		Description: function Description(props: ComponentProps<typeof Card.Description>) {
			return <Card.Description {...props} className={cn("text-[12px]", typeof props.className === "string" ? props.className : undefined)} />;
		},
		Content: function Content(props: ComponentProps<typeof Card.Content>) {
			return <Card.Content data-widget-content='' {...props} className={cn("bg-surface mx-1.5 mt-0 mb-1.5 overflow-hidden rounded-lg p-4", typeof props.className === "string" ? props.className : undefined)} />;
		},
		Footer: function Footer(props: ComponentProps<typeof Card.Footer>) {
			return <Card.Footer data-widget-footer='' {...props} className={cn("px-4 pt-3 pb-4", typeof props.className === "string" ? props.className : undefined)} />;
		},
		Legend: function Legend({ children }: { children: ReactNode }) {
			return <div className='flex flex-wrap gap-3 text-xs'>{children}</div>;
		},
		LegendItem: function LegendItem({ color, children }: { color: string; children: ReactNode }) {
			return (
				<span className='inline-flex items-center gap-2'>
					<span className='size-2 rounded-full bg-(--dot-color)' style={{ "--dot-color": color } as CSSProperties} />
					{children}
				</span>
			);
		},
	},
);

export interface ListViewProps<T extends object> extends GridListProps<T> {
	virtualized?: boolean;
	rowHeight?: number;
	height?: number;
}

export const ListView: {
	<T extends object>(props: ListViewProps<T>): ReactNode;
	Item: (props: ComponentProps<typeof GridListItem>) => ReactNode;
} = Object.assign(
	function ListViewRoot<T extends object>({ virtualized = false, rowHeight = 56, height = 320, ...props }: ListViewProps<T>) {
		const list = <GridList data-list-view='' {...props} className={composeRenderProps(props.className, (className) => cn("bg-surface-secondary rounded-xl border-0 outline-none", virtualized ? "block h-(--list-height) overflow-auto p-0" : "flex flex-col gap-0 p-1", className))} style={composeRenderProps(props.style, (style) => (virtualized ? ({ ...style, "--list-height": `${height}px` } as CSSProperties) : style))} />;

		return virtualized ? (
			<Virtualizer layout={ListLayout} layoutOptions={{ rowHeight }}>
				{list}
			</Virtualizer>
		) : (
			list
		);
	},
	{
		Item: function Item(props: ComponentProps<typeof GridListItem>) {
			return (
				<GridListItem data-list-view-item='' {...props} className={composeRenderProps(props.className, (className) => cn("bg-surface border-separator flex items-center gap-3 rounded-none border-b px-4 py-3 outline-offset-[-2px] first:rounded-t-2xl last:rounded-b-2xl last:border-b-0 data-[focus-visible]:outline-2 data-[focus-visible]:outline-focus data-[hovered]:not-data-[selected]:bg-surface/40 data-[selected]:bg-surface/10", className))}>
					{(state) => (
						<>
							{state.selectionMode !== "none" && state.selectionBehavior === "toggle" && (
								<Checkbox slot='selection' variant='secondary' aria-label='Select row'>
									<Checkbox.Content>
										<Checkbox.Control>
											<Checkbox.Indicator />
										</Checkbox.Control>
									</Checkbox.Content>
								</Checkbox>
							)}
							{typeof props.children === "function" ? props.children(state) : props.children}
						</>
					)}
				</GridListItem>
			);
		},
	},
);

export type TimelineEntry = {
	id: string;
	title: ReactNode;
	description?: ReactNode;
	dateTime?: string;
	time?: ReactNode;
	icon?: ReactNode;
	color?: string;
	status?: "complete" | "current" | "default" | "success" | "warning" | "danger" | "muted";
	oppositeContent?: ReactNode;
	content?: ReactNode;
};

export interface TimelineProps {
	items: TimelineEntry[];
	label?: string;
	placement?: "start" | "end" | "alternate";
	axis?: "start" | "center";
	density?: "compact" | "comfortable";
	size?: "sm" | "md" | "lg";
}

const markerStatus: Record<string, string> = {
	default: "text-muted bg-surface border-border",
	muted: "text-muted bg-surface border-border",
	success: "text-success border-success/30 bg-success-soft",
	complete: "text-success border-success/30 bg-success-soft",
	current: "text-accent border-accent bg-accent-soft",
	warning: "text-warning border-border bg-warning-soft",
	danger: "text-danger border-border bg-danger-soft",
};

const timelineSize = { sm: "[--timeline-marker:22px] [--timeline-gap:10px]", md: "[--timeline-marker:28px] [--timeline-gap:14px]", lg: "[--timeline-marker:36px] [--timeline-gap:18px]" } as const;

export function Timeline({ items, label = "Timeline", placement = "end", axis = placement === "alternate" ? "center" : "start", density = "comfortable", size = "md" }: TimelineProps) {
	return (
		<ol className={cn("m-0 list-none p-0", timelineSize[size], density === "compact" ? "[--timeline-spacing:12px]" : "[--timeline-spacing:16px]")} aria-label={label} data-axis={axis} data-density={density} data-size={size}>
			{items.map((item, index) => {
				const side = placement === "alternate" ? (index % 2 === 0 ? "end" : "start") : placement;
				const status = item.status ?? "default";
				const centered = axis === "center";
				const start = centered && side === "start";

				return (
					<li key={item.id} data-status={status} data-side={side} aria-current={item.status === "current" ? "true" : undefined} className={cn("relative grid gap-x-(--timeline-gap) pb-(--timeline-spacing) last:pb-0", centered ? "grid-cols-[minmax(0,1fr)_var(--timeline-marker)_minmax(0,1fr)]" : "grid-cols-[var(--timeline-marker)_minmax(0,1fr)]")}>
						<div className={cn("relative flex min-h-full flex-col items-center", centered ? "col-start-2 row-[1/span_20]" : "col-start-1 row-start-1")} aria-hidden='true'>
							<span data-timeline-marker='' className={cn("flex size-(--timeline-marker) shrink-0 items-center justify-center rounded-full border", markerStatus[status], size === "lg" && "border-2", size === "lg" && status === "success" && "border-[color-mix(in_srgb,var(--success)_55%,var(--border))]", item.color && "text-(--timeline-marker-color)")} style={item.color ? ({ "--timeline-marker-color": item.color } as CSSProperties) : undefined}>
								{item.icon ?? <span className='size-1.5 rounded-full bg-current' />}
							</span>
							{index < items.length - 1 && <span className='bg-separator absolute top-(--timeline-marker) -bottom-(--timeline-spacing) w-0.5' />}
						</div>
						<div className={cn("min-h-(--timeline-marker) min-w-0", centered ? (start ? "col-start-1 row-auto text-end" : "col-start-3 row-auto") : "col-start-2 row-start-1")}>
							{item.content ?? (
								<>
									<h3 className='text-sm font-medium'>{item.title}</h3>
									{item.time && (
										<time dateTime={item.dateTime} className='text-muted text-xs'>
											{item.time}
										</time>
									)}
									{item.description && <div className='text-muted mt-2 text-sm'>{item.description}</div>}
								</>
							)}
						</div>
						{item.oppositeContent && <div className={cn("row-auto min-w-0", start ? "col-start-3 text-start" : "col-start-1 text-end")}>{item.oppositeContent}</div>}
					</li>
				);
			})}
		</ol>
	);
}
