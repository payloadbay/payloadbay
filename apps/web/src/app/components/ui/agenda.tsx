"use client";

import { useEffect, useRef, useState, type PointerEvent, type CSSProperties } from "react";
import { motion, useReducedMotion } from "motion/react";
import { CalendarDateTime, fromDate, getLocalTimeZone, startOfWeek } from "@internationalized/date";
import { useLocale } from "react-aria-components";
import { Segment } from "./segment";
import { Button } from "@heroui/react";
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import { cn } from "@lib/cn";

export type AgendaEvent = {
	id: string;
	title: string;
	start: Date;
	end: Date;
	color?: string;
	allDay?: boolean;
};

export type AgendaView = "day" | "week" | "month" | "list";

export type AgendaProps = {
	events: AgendaEvent[];
	date?: Date;
	onDateChange?: (date: Date) => void;
	view?: AgendaView;
	onViewChange?: (view: AgendaView) => void;
	onEventCreate?: (event: { start: Date; end: Date }) => void;
	onEventMove?: (id: string, start: Date, end: Date) => void;
	onEventResize?: (id: string, start: Date, end: Date) => void;
	onEventDelete?: (id: string) => void;
	onEventSelect?: (id: string | null) => void;
	selectedEventId?: string | null;
	defaultSelectedEventId?: string | null;
	locale?: string;
	timeZone?: string;
};

function dayStart(date: Date) {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, count: number) {
	const result = new Date(date);
	result.setDate(result.getDate() + count);

	return result;
}

function weekStart(date: Date, locale: string) {
	return dayStart(startOfWeek(fromDate(date, getLocalTimeZone()), locale).toDate());
}

function wallTime(date: Date, zone: string) {
	const value = fromDate(date, zone);

	return new Date(value.year, value.month - 1, value.day, value.hour, value.minute, value.second, value.millisecond);
}

function instant(date: Date, zone: string) {
	return new CalendarDateTime(date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds()).toDate(zone);
}

function dayKey(date: Date) {
	return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function eventsOn(events: AgendaEvent[], date: Date) {
	const start = dayStart(date);
	const end = addDays(start, 1);

	return events.filter((event) => event.start < end && event.end > start && event.end > event.start).sort((a, b) => a.start.getTime() - b.start.getTime());
}

function eventLanes(events: AgendaEvent[], day: Date) {
	const start = dayStart(day).getTime();
	const next = addDays(dayStart(day), 1).getTime();
	const entries: Array<{
		event: AgendaEvent;
		from: number;
		until: number;
		lane: number;
		lanes: number;
	}> = [];
	let group: Array<{
		event: AgendaEvent;
		from: number;
		until: number;
		lane: number;
	}> = [];
	let ends: number[] = [];
	let groupEnd = 0;

	function flush() {
		entries.push(...group.map((entry) => ({ ...entry, lanes: ends.length })));
		group = [];
		ends = [];
	}

	for (const event of events) {
		const from = Math.max(start, event.start.getTime());
		const until = Math.min(next, event.end.getTime());
		if (from >= groupEnd) flush();
		let lane = ends.findIndex((end) => end <= from);
		if (lane < 0) lane = ends.length;
		ends[lane] = until;
		groupEnd = Math.max(groupEnd, until);
		group.push({
			event,
			from,
			until,
			lane,
		});
	}

	flush();

	return entries;
}

type EventButtonProps = {
	event: AgendaEvent;
	onEventPress?: (event: AgendaEvent) => void;
	selectedEventId?: string | null;
	span?: boolean;
};

function EventButton({ event, onEventPress, selectedEventId, span = false }: EventButtonProps) {
	return (
		<Button size='sm' variant='ghost' aria-pressed={selectedEventId === event.id} className={cn("block h-auto min-h-[22px] max-w-full truncate px-1 py-0.5 text-left text-[11px] text-(--agenda-event-color) max-md:text-[10px]", span && "w-full rounded bg-[color-mix(in_srgb,currentColor_12%,transparent)]")} style={{ "--agenda-event-color": event.color ?? "var(--accent)" } as CSSProperties} onPress={() => onEventPress?.(event)}>
			{event.title}
		</Button>
	);
}

interface SpanEventsProps {
	events: AgendaEvent[];
	days: Date[];
	selectedEventId?: string | null;
	onEventPress?: (event: AgendaEvent) => void;
	gutter?: boolean;
}

function SpanEvents({ events, days, onEventPress, selectedEventId, gutter = false }: SpanEventsProps) {
	const occupied: number[] = [];
	const spans = events
		.filter((event) => event.allDay || event.end.getTime() - event.start.getTime() >= 86400_000)
		.map((event) => {
			const indices = days.flatMap((day, index) => (eventsOn([event], day).length ? [index] : []));
			if (!indices.length) return null;
			const start = indices[0];
			const end = indices.at(-1)! + 1;
			let lane = occupied.findIndex((until) => until <= start);
			if (lane < 0) lane = occupied.length;
			occupied[lane] = end;

			return (
				<div key={event.id} className='col-(--grid-column) row-(--grid-row)' style={{ "--grid-column": `${start + 1} / ${end + 1}`, "--grid-row": lane + 1 } as CSSProperties}>
					<EventButton span event={event} onEventPress={onEventPress} selectedEventId={selectedEventId} />
				</div>
			);
		})
		.filter(Boolean);
	if (!spans.length) return null;

	return (
		<div className={cn("col-span-full grid grid-cols-[repeat(var(--agenda-columns),minmax(0,1fr))] gap-0.5 py-0.5", gutter && "ps-(--agenda-gutter)")} style={{ "--agenda-columns": days.length } as CSSProperties}>
			{spans}
		</div>
	);
}

interface AgendaCalendarProps extends Omit<AgendaProps, "onEventCreate" | "onEventMove" | "onEventResize"> {
	onCreate?: (start: Date, end: Date) => void;
	onEventPress?: (event: AgendaEvent) => void;
	onEventChange?: (event: AgendaEvent, resize?: boolean) => void;
	canMove: boolean;
	canResize: boolean;
	now: Date;
}

export function Agenda(props: AgendaProps) {
	const { locale } = useLocale();

	const [localDate, setLocalDate] = useState(() => new Date());
	const [selected, setSelected] = useState<string | null>(props.defaultSelectedEventId ?? null);
	const [clock, setClock] = useState(() => new Date());

	useEffect(() => {
		const timer = setInterval(() => setClock(new Date()), 60_000);

		return () => clearInterval(timer);
	}, []);

	const zone = props.timeZone ?? getLocalTimeZone();
	const events = props.events.map((event) => ({ ...event, start: wallTime(event.start, zone), end: wallTime(event.end, zone) }));

	return (
		<AgendaCalendar
			{...props}
			locale={props.locale ?? locale}
			events={events}
			date={wallTime(props.date ?? localDate, zone)}
			now={wallTime(clock, zone)}
			onDateChange={(value) => {
				const next = instant(value, zone);
				setLocalDate(next);
				props.onDateChange?.(next);
			}}
			selectedEventId={props.selectedEventId === undefined ? selected : props.selectedEventId}
			onEventSelect={(id) => {
				setSelected(id);
				props.onEventSelect?.(id);
			}}
			onCreate={props.onEventCreate ? (start, end) => props.onEventCreate?.({ start: instant(start, zone), end: instant(end, zone) }) : undefined}
			onEventPress={(event) => {
				setSelected(event.id);
				props.onEventSelect?.(event.id);
			}}
			canMove={Boolean(props.onEventMove)}
			canResize={Boolean(props.onEventResize)}
			onEventChange={props.onEventMove || props.onEventResize ? (event, resize) => (resize ? props.onEventResize : props.onEventMove)?.(event.id, instant(event.start, zone), instant(event.end, zone)) : undefined}
		/>
	);
}

function AgendaCalendar({ events, date, onDateChange, view, onViewChange, onEventPress, onCreate, onEventChange, onEventDelete, onEventSelect, selectedEventId, canMove, canResize, locale = "en-US", now }: AgendaCalendarProps) {
	const [localDate, setLocalDate] = useState(() => new Date());
	const [localView, setLocalView] = useState<AgendaView>("week");
	const scroll = useRef<HTMLDivElement>(null);

	const reducedMotion = useReducedMotion();

	const creation = useRef<{ day: Date; minute: number } | null>(null);
	const [selection, setSelection] = useState<{ day: Date; from: number; until: number } | null>(null);

	useEffect(() => {
		function cancel(event: KeyboardEvent) {
			if (event.key !== "Escape" || !creation.current) return;
			event.preventDefault();
			creation.current = null;
			setSelection(null);
		}

		document.addEventListener("keydown", cancel);

		return () => document.removeEventListener("keydown", cancel);
	}, []);

	const scrollKey = `${date?.toDateString()}:${view}`;

	const lastScrollKey = useRef("");

	useEffect(() => {
		if (scroll.current && lastScrollKey.current !== scrollKey) {
			scroll.current.scrollTop = Math.max(0, (now.getHours() - 1) * parseFloat(getComputedStyle(scroll.current).getPropertyValue("--agenda-hour-height")));
			lastScrollKey.current = scrollKey;
		}
	}, [scrollKey, now]);

	const drag = useRef<{
		event: AgendaEvent;
		x: number;
		y: number;
		resize: boolean;
		moved: boolean;
		preview?: AgendaEvent;
	} | null>(null);
	const [preview, setPreview] = useState<AgendaEvent | null>(null);

	const shownEvents = preview ? events.map((event) => (event.id === preview.id ? preview : event)) : events;

	const suppressClick = useRef(false);

	function minuteAt(pointer: PointerEvent<HTMLElement>) {
		return Math.max(0, Math.min(1440, Math.round((((pointer.clientY - pointer.currentTarget.getBoundingClientRect().top) / pointer.currentTarget.getBoundingClientRect().height) * 1440) / 5) * 5));
	}

	function createStart(pointer: PointerEvent<HTMLElement>, day: Date) {
		if (!onCreate || pointer.button !== 0 || !pointer.isPrimary || (pointer.target as HTMLElement).closest("button")) return;
		if (pointer.pointerType !== "touch") pointer.preventDefault();
		const minute = Math.min(1435, minuteAt(pointer));
		creation.current = { day, minute };
		setSelection({ day, from: minute, until: minute + 5 });
		pointer.currentTarget.setPointerCapture(pointer.pointerId);
	}

	function createMove(pointer: PointerEvent<HTMLElement>) {
		const active = creation.current;
		if (!active) return;
		const minute = minuteAt(pointer);
		setSelection({ day: active.day, from: Math.min(active.minute, minute), until: Math.max(Math.max(active.minute, minute), Math.min(active.minute, minute) + 5) });
	}

	function createEnd(pointer: PointerEvent<HTMLElement>) {
		const active = creation.current;
		creation.current = null;
		setSelection(null);
		if (!active) return;
		const minute = minuteAt(pointer);
		const from = Math.min(active.minute, minute);
		const until = minute === active.minute ? Math.min(1440, from + 60) : Math.max(active.minute, minute);
		const start = new Date(active.day);
		const end = new Date(active.day);
		start.setMinutes(from);
		end.setMinutes(until);
		onCreate?.(start, end);
	}

	function dragStart(event: PointerEvent<HTMLElement>, entry: AgendaEvent) {
		const resize = Boolean((event.target as HTMLElement).closest("[data-slot=agenda-resize]"));
		if (!(resize ? canResize : canMove) || event.button !== 0 || !event.isPrimary) return;
		event.stopPropagation();
		event.preventDefault();
		suppressClick.current = false;
		drag.current = {
			event: entry,
			x: event.clientX,
			y: event.clientY,
			resize,
			moved: false,
		};
		event.currentTarget.setPointerCapture(event.pointerId);
	}

	function dragMove(event: PointerEvent<HTMLElement>) {
		const active = drag.current;
		if (!active) return;
		const day = event.currentTarget.closest<HTMLElement>("[data-slot=agenda-day-column]");
		const hourHeight = (day?.clientHeight ?? 1440) / 24;
		const vertical = Math.round(((event.clientY - active.y) / hourHeight) * 12) * 5 * 60_000;
		const dayWidth = event.currentTarget.closest("[data-slot=agenda-day-column]")?.getBoundingClientRect().width ?? 100;
		const horizontal = Math.round((event.clientX - active.x) / dayWidth);
		active.moved ||= Math.hypot(event.clientX - active.x, event.clientY - active.y) > 5;
		const start = active.resize ? active.event.start : addDays(new Date(active.event.start.getTime() + vertical), horizontal);
		const end = active.resize ? new Date(Math.max(start.getTime() + 5 * 60_000, active.event.end.getTime() + vertical)) : new Date(start.getTime() + active.event.end.getTime() - active.event.start.getTime());
		if (active.moved) {
			active.preview = { ...active.event, start, end };
			setPreview(active.preview);
		}
	}

	function dragEnd() {
		if (drag.current?.moved && drag.current.preview) {
			suppressClick.current = true;
			onEventChange?.(drag.current.preview, drag.current.resize);
		}

		drag.current = null;
		setPreview(null);
	}

	const current = date ?? localDate;
	const mode = view ?? localView;
	const start = mode === "week" || mode === "list" ? weekStart(current, locale) : mode === "month" ? weekStart(new Date(current.getFullYear(), current.getMonth(), 1), locale) : dayStart(current);
	const days = Array.from({ length: mode === "month" ? 42 : mode === "day" ? 1 : 7 }, (_, index) => addDays(start, index));

	function changeDate(next: Date) {
		setLocalDate(next);
		onDateChange?.(next);
	}

	function move(direction: number) {
		if (mode === "month") changeDate(new Date(current.getFullYear(), current.getMonth() + direction, 1));
		else changeDate(addDays(current, direction * (mode === "day" ? 1 : 7)));
	}

	const heading = current.toLocaleDateString(locale, { month: "long", year: "numeric" });

	return (
		<section
			className='flex h-[600px] flex-col overflow-hidden rounded-xl [--agenda-gutter:58px] [--agenda-hour-height:60px] max-sm:[--agenda-hour-height:48px]'
			style={{ "--agenda-columns": days.length } as CSSProperties}
			data-slot='agenda'
			data-view={mode}
			aria-label='Calendar agenda'
			onKeyDown={(key) => {
				if ((key.key === "Delete" || key.key === "Backspace") && selectedEventId && onEventDelete) {
					key.preventDefault();
					onEventDelete(selectedEventId);
					onEventSelect?.(null);
				} else if (key.key === "Escape" && !creation.current) onEventSelect?.(null);
			}}
		>
			<header className='flex flex-nowrap items-center justify-between gap-3 px-4 pt-4 pb-1 max-sm:flex-wrap'>
				<h2 className='flex-1 text-[20px] font-medium whitespace-nowrap max-sm:w-auto max-sm:text-[14px]' aria-live='polite'>
					{heading}
				</h2>
				<div className='max-sm:order-3 [&_[role=radio]]:px-2.5 [&_[role=radio]]:py-1 [&_[role=radio]]:text-xs [&_[role=radiogroup]]:h-8'>
					<Segment
						label='Calendar view'
						value={mode}
						onChange={(key) => {
							const next = String(key) as AgendaView;
							setLocalView(next);
							onViewChange?.(next);
						}}
						items={["day", "week", "month"].map((value) => ({ id: value, label: value[0].toUpperCase() + value.slice(1) }))}
					/>
				</div>
				<div className='flex items-center gap-1'>
					<Button isIconOnly size='sm' variant='ghost' aria-label='Previous period' onPress={() => move(-1)}>
						<IconChevronLeft size={16} />
					</Button>
					<Button size='sm' variant='outline' onPress={() => changeDate(now)}>
						Today
					</Button>
					<Button isIconOnly size='sm' variant='ghost' aria-label='Next period' onPress={() => move(1)}>
						<IconChevronRight size={16} />
					</Button>
				</div>
			</header>
			{mode === "list" ? (
				<div>
					{days.map((day) => (
						<section key={dayKey(day)} className='border-separator border-b p-4'>
							<h3 className='text-sm font-medium'>{day.toLocaleDateString(locale, { weekday: "long", month: "short", day: "numeric" })}</h3>
							{eventsOn(shownEvents, day).length ? (
								eventsOn(shownEvents, day).map((event) => (
									<div key={event.id} className='flex items-center gap-4'>
										<time className='text-xs text-muted'>{event.allDay ? "All day" : event.start.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}</time>
										<EventButton onEventPress={onEventPress} event={event} selectedEventId={selectedEventId} />
									</div>
								))
							) : (
								<p className='py-2 text-xs text-muted'>No events</p>
							)}
						</section>
					))}
				</div>
			) : mode === "month" ? (
				<div>
					{Array.from({ length: 6 }, (_, week) => {
						const weekDays = days.slice(week * 7, week * 7 + 7);

						return (
							<div className='border-separator grid grid-cols-7 border-b' data-slot='agenda-month-week' key={week}>
								{weekDays.map((day) => (
									<section key={dayKey(day)} className='border-separator min-h-[100px] border-r border-b p-1 data-[muted=true]:opacity-50 max-md:min-h-20 max-md:p-0.5' data-muted={day.getMonth() !== current.getMonth()} aria-label={day.toDateString()}>
										<Button variant='ghost' size='sm' onPress={() => onCreate?.(day, new Date(day.getTime() + 3600_000))} aria-label={`Add event ${day.toDateString()}`} className={dayKey(day) === dayKey(now) ? "text-accent" : ""}>
											{day.getDate()}
										</Button>
										{eventsOn(shownEvents, day)
											.filter((event) => !event.allDay && event.end.getTime() - event.start.getTime() < 86400_000)
											.map((event) => (
												<EventButton event={event} key={event.id} onEventPress={onEventPress} selectedEventId={selectedEventId} />
											))}
									</section>
								))}
								<SpanEvents selectedEventId={selectedEventId} events={shownEvents} days={weekDays} onEventPress={onEventPress} />
							</div>
						);
					})}
				</div>
			) : (
				<>
					<div className='border-separator grid grid-cols-[var(--agenda-gutter)_repeat(var(--agenda-columns),minmax(0,1fr))] border-b' data-slot='agenda-day-headers'>
						<div />
						{days.map((day) => (
							<div className={cn("flex items-center justify-center gap-1.5 px-0.5 py-2.5 text-center text-[12px] font-normal", mode === "week" && "max-sm:h-12 max-sm:flex-col max-sm:gap-1 max-sm:py-1")} key={dayKey(day)} data-slot='agenda-day-heading' data-weekend={[0, 6].includes(day.getDay())}>
								<span className='text-muted max-sm:text-[10px]'>{day.toLocaleDateString(locale, { weekday: "short" })}</span>
								<span className='text-muted data-[today=true]:bg-danger data-[today=true]:text-danger-foreground data-[today=true]:rounded-full data-[today=true]:px-1 data-[today=true]:font-semibold' data-today={dayKey(day) === dayKey(now)}>
									{day.getDate()}
								</span>
							</div>
						))}
					</div>
					<SpanEvents selectedEventId={selectedEventId} events={shownEvents} days={days} onEventPress={onEventPress} gutter />
					<div className='min-h-0 flex-1 overflow-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden' data-slot='agenda-time-grid' ref={scroll}>
						<div className='grid grid-cols-[var(--agenda-gutter)_repeat(var(--agenda-columns),minmax(0,1fr))]'>
							<div className='text-muted relative flex flex-col text-[12px]'>
								{Array.from({ length: 24 }, (_, hour) => (
									<span key={hour} className='h-(--agenda-hour-height) shrink-0 pe-2 text-end text-[11px] leading-none max-sm:text-[9px]'>
										{new Date(2000, 0, 1, hour).toLocaleTimeString(locale, { hour: "numeric" })}
									</span>
								))}
								{days.some((day) => dayKey(day) === dayKey(now)) && (
									<span className='bg-danger text-danger-foreground absolute end-px z-[4] -translate-y-1/2 rounded-md p-0.5 text-[10px] whitespace-nowrap top-[calc(var(--agenda-hour-height)*var(--at))]' style={{ "--at": (now.getHours() * 60 + now.getMinutes()) / 60 } as CSSProperties}>
										{now.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })}
									</span>
								)}
							</div>
							{days.map((day) => (
								<div
									key={dayKey(day)}
									className='border-separator data-[weekend=true]:bg-default/40 relative h-[calc(var(--agenda-hour-height)*24)] touch-pan-y border-s bg-[repeating-linear-gradient(to_bottom,transparent_0,transparent_calc(var(--agenda-hour-height)_-_1px),var(--separator)_calc(var(--agenda-hour-height)_-_1px),var(--separator)_var(--agenda-hour-height))]'
									data-slot='agenda-day-column'
									onPointerDown={(pointer) => createStart(pointer, day)}
									onPointerMove={createMove}
									onPointerUp={createEnd}
									onPointerCancel={() => {
										creation.current = null;
										setSelection(null);
									}}
									data-weekend={[0, 6].includes(day.getDay())}
									aria-label={day.toDateString()}
								>
									{days.some((entry) => dayKey(entry) === dayKey(now)) && (
										<span
											className={dayKey(day) === dayKey(now) ? "top-[calc(var(--agenda-hour-height)*var(--at))] bg-danger pointer-events-none absolute inset-x-0 z-[3] h-0.5 before:absolute before:top-[-2px] before:left-[-3px] before:size-1.5 before:rounded-full before:bg-danger before:content-['']" : "pointer-events-none absolute inset-x-0 top-[calc(var(--agenda-hour-height)*var(--at))] z-[2] h-px bg-danger/30"}
											data-slot={dayKey(day) === dayKey(now) ? "agenda-now" : undefined}
											style={{ "--at": (now.getHours() * 60 + now.getMinutes()) / 60 } as CSSProperties}
											aria-label={dayKey(day) === dayKey(now) ? "Current time" : undefined}
										/>
									)}
									{onCreate &&
										Array.from({ length: 24 }, (_, hour) => (
											<button
												key={hour}
												type='button'
												className='outline-focus pointer-events-none absolute top-[calc(var(--agenda-hour-height)*var(--at))] h-(--agenda-hour-height) w-full opacity-0 focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-2 focus-visible:-outline-offset-2'
												style={{ "--at": hour } as CSSProperties}
												aria-label={`Add event ${day.toDateString()} ${hour}:00`}
												onClick={() => {
													const time = new Date(day);
													time.setHours(hour);
													onCreate(time, new Date(time.getTime() + 3600_000));
												}}
											/>
										))}
									{selection && dayKey(selection.day) === dayKey(day) && (
										<motion.div
											className='border-accent bg-accent-soft pointer-events-none absolute inset-x-0.5 top-[calc(var(--agenda-hour-height)*var(--from))] z-[4] h-[calc(var(--agenda-hour-height)*var(--span))] rounded-md border border-dashed'
											data-slot='agenda-create-preview'
											initial={{ opacity: 0, scale: reducedMotion ? 1 : 0.96 }}
											animate={{ opacity: 0.6, scale: 1 }}
											transition={{ duration: 0.15 }}
											style={{ "--from": selection.from / 60, "--span": (selection.until - selection.from) / 60 } as CSSProperties}
										/>
									)}
									{eventLanes(
										eventsOn(shownEvents, day).filter((event) => !event.allDay && event.end.getTime() - event.start.getTime() < 86400_000),
										day,
									).map(({ event, from, until, lane, lanes }) => {
										const fromDate = new Date(from);
										const endDate = new Date(until);
										const top = (fromDate.getHours() + fromDate.getMinutes() / 60) * 60;
										const bottom = until === addDays(dayStart(day), 1).getTime() ? 1440 : (endDate.getHours() + endDate.getMinutes() / 60) * 60;

										return (
											<button
												type='button'
												key={event.id}
												className='border-s-(--agenda-event-accent) bg-[color-mix(in_srgb,var(--agenda-event-accent)_15%,transparent)] text-foreground focus-visible:outline-focus absolute top-[calc(var(--agenda-hour-height)*var(--from))] left-[calc(var(--lane)/var(--lanes)*100%+2px)] z-[1] h-[calc(var(--agenda-hour-height)*var(--span))] w-[calc(100%/var(--lanes)-4px)] flex min-h-5 min-w-0 flex-col overflow-hidden rounded-md border-s-3 px-2 py-1 text-left text-[12px] focus-visible:outline-2 max-sm:px-1 max-sm:py-0.5 max-sm:text-[9px] data-[editable=true]:cursor-grab data-[editable=true]:touch-none data-[editable=true]:active:cursor-grabbing data-[editable=true]:data-[dragging=false]:transition-[top,height] data-[editable=true]:data-[dragging=false]:duration-[240ms] data-[editable=true]:data-[dragging=false]:ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:data-[editable=true]:data-[dragging=false]:transition-none'
												data-slot='agenda-event'
												onPointerDown={(pointer) => dragStart(pointer, event)}
												onPointerMove={dragMove}
												onPointerUp={dragEnd}
												onPointerCancel={() => {
													drag.current = null;
													setPreview(null);
												}}
												onKeyDown={(key) => {
													if (!canMove || !key.altKey || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key.key)) return;
													key.preventDefault();
													const delta = key.key === "ArrowUp" ? -15 * 60_000 : key.key === "ArrowDown" ? 15 * 60_000 : key.key === "ArrowLeft" ? -86400_000 : 86400_000;
													onEventChange?.({ ...event, start: new Date(event.start.getTime() + delta), end: new Date(event.end.getTime() + delta) });
												}}
												data-editable={canMove || canResize}
												aria-pressed={selectedEventId === event.id}
												data-dragging={Boolean(preview)}
												style={
													{
														"--from": top / 60,
														"--span": (bottom - top) / 60,
														"--lane": lane,
														"--lanes": lanes,
														"--agenda-event-accent": event.color ?? "var(--accent)",
													} as CSSProperties
												}
												onClick={() => {
													if (!suppressClick.current) onEventPress?.(event);
													suppressClick.current = false;
												}}
											>
												<span className='w-full shrink-0 truncate font-medium'>{event.title}</span>
												<time className='text-muted max-w-full shrink-0 truncate text-[10px] max-sm:hidden' dateTime={event.start.toISOString()}>
													{event.start.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })} - {event.end.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })}
												</time>
												{canResize && <span className='absolute inset-x-0 bottom-0 h-2 cursor-row-resize after:absolute after:bottom-0.5 after:left-[calc(50%_-_12px)] after:h-0.5 after:w-6 after:rounded-full after:bg-(--agenda-event-accent) after:opacity-0 after:content-[""] hover:after:opacity-60 active:after:opacity-60 max-sm:hidden' data-slot='agenda-resize' aria-hidden='true' />}
											</button>
										);
									})}
								</div>
							))}
						</div>
					</div>
				</>
			)}
		</section>
	);
}
