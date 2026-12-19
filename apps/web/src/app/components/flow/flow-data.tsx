"use client";

import { use, useState, type DragEvent, type ReactNode } from "react";
import { IconBraces, IconBrackets, IconChevronDown, IconCircleOff, IconCornerDownRight, IconHash, IconLetterCase, IconLock, IconToggleLeft } from "@tabler/icons-react";
import { pluralize } from "@lib/format";
import { cn } from "@lib/cn";
import { asText } from "./flow-run";
import { FieldRegistry, shortPath, valueDragType } from "./template-field";

/** A key that a template path can name; others are shown but can't be inserted. */
const segment = /^[A-Za-z0-9_$@-]+$/;

const kindIcon = (value: unknown) => {
	const Icon = value === null || value === undefined ? IconCircleOff : Array.isArray(value) ? IconBrackets : typeof value === "string" ? IconLetterCase : typeof value === "number" ? IconHash : typeof value === "boolean" ? IconToggleLeft : IconBraces;

	return <Icon size={14} aria-hidden='true' className='text-muted shrink-0' />;
};

const shown = (value: unknown) => (value === "" ? "empty" : value === null ? "null" : asText(value));

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

type ValueTreeProps = {
	value: unknown;
	/** The path of `value`, such as `body` or `data`. */
	path: string;
	/** Inserts a value where the user is typing. Without it the rows are only read. */
	onPick?: (path: string) => void;
	/** The same document before the node ran: rows are marked New or Changed. */
	before?: Record<string, unknown>;
	depth?: number;
};

const limit = 100;

/** A small pill under the pointer while a value is dragged, instead of a picture of the whole row. */
function dragGhost(event: DragEvent, path: string) {
	const ghost = document.createElement("span");
	ghost.textContent = shortPath(path);
	ghost.className = "bg-accent text-accent-foreground fixed -top-96 left-0 rounded-md px-1.5 font-mono text-xs leading-6 shadow-md";
	document.body.append(ghost);
	event.dataTransfer.setDragImage(ghost, ghost.offsetWidth / 2, ghost.offsetHeight + 6);
	requestAnimationFrame(() => ghost.remove());
}

/** A JSON document as rows: name, then value. Objects and lists open below their row. */
export function ValueTree({ value, path, onPick, before, depth = 0 }: ValueTreeProps) {
	const registry = use(FieldRegistry);

	const entries: [string, unknown, string | null][] = Array.isArray(value) ? value.slice(0, 20).map((item, index) => [String(index), item, `${path}[${index}]`]) : isObject(value) ? Object.entries(value).map(([key, item]) => [key, item, segment.test(key) ? `${path}.${key}` : null]) : [];
	const more = (Array.isArray(value) ? value.length : entries.length) - Math.min(entries.length, Array.isArray(value) ? 20 : limit);
	// Below 1024 px the columns are tabs, so a value can't be dragged into a field there.
	const wide = typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches;
	const into = registry?.targetLabel;

	return (
		<>
			{entries.slice(0, limit).map(([key, item, full]) => {
				const nested = isObject(item) || Array.isArray(item);
				const mark = before ? (Object.hasOwn(before, key) ? (JSON.stringify(before[key]) === JSON.stringify(item) ? "" : "Changed") : "New") : "";
				const text = isObject(item) ? pluralize(Object.keys(item).length, "field") : Array.isArray(item) ? pluralize(item.length, "item") : shown(item);
				const pickable = Boolean(onPick && full);
				const Row = pickable ? "button" : "div";

				return (
					<div key={key}>
						<Row
							{...(pickable
								? {
										type: "button" as const,
										onClick: () => onPick!(full!),
										draggable: wide,
										onDragStart: (event: DragEvent) => {
											event.dataTransfer.setData(valueDragType, full!);
											event.dataTransfer.setData("text/plain", `{{ ${full} }}`);
											event.dataTransfer.effectAllowed = "copy";
											dragGhost(event, full!);
											registry?.setDragging(true);
										},
										onDragEnd: () => registry?.setDragging(false),
									}
								: {})}
							title={full ? `${full}: ${shown(item)}` : `${key} can't be used in a field: its name has spaces or dots`}
							style={{ "--d": `${8 + depth * 16}px` } as React.CSSProperties}
							className={cn("group/row flex min-h-8 w-full min-w-0 items-center gap-2 rounded-lg pr-2 pl-[var(--d)] text-left text-sm", pickable && "hover:bg-default focus-visible:ring-focus cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset")}
						>
							<span className={cn("inline-flex h-6 max-w-[50%] min-w-0 shrink-0 items-center gap-1 rounded-md px-1.5 font-mono text-xs transition-colors duration-200 motion-reduce:transition-none", pickable ? "border-border bg-surface group-hover/row:border-accent cursor-grab border active:cursor-grabbing" : "px-0", pickable && registry?.teaching && "border-accent bg-accent-soft")}>
								{kindIcon(item)}
								<span className='min-w-0 truncate'>{key}</span>
								{!full && onPick && <IconLock size={12} aria-hidden='true' className='text-muted shrink-0' />}
							</span>
							<span className={cn("min-w-0 flex-1 truncate tabular-nums", nested ? "text-muted text-xs" : "font-mono text-[13px]", item === "" && "text-muted")}>
								{mark === "Changed" && before ? `${shown(before[key])} → ` : ""}
								{text}
							</span>
							{pickable && into && (
								<span className='bg-accent-soft text-accent-soft-foreground hidden h-5 max-w-[40%] shrink-0 items-center gap-1 rounded-md px-1.5 text-xs group-hover/row:inline-flex group-focus-visible/row:inline-flex'>
									<IconCornerDownRight size={12} aria-hidden='true' className='shrink-0' />
									<span className='truncate'>Into {into}</span>
								</span>
							)}
							{mark && <span className='bg-success-soft text-success-soft-foreground shrink-0 rounded-full px-1.5 text-xs font-medium'>{mark}</span>}
						</Row>
						{nested && full !== null && <ValueTree value={item} path={full} onPick={onPick} depth={depth + 1} />}
					</div>
				);
			})}
			{more > 0 && <p className='text-muted py-1 pl-[var(--d)] text-xs'>{pluralize(more, "more item")} not shown</p>}
		</>
	);
}

type DataGroupProps = {
	title: string;
	icon?: ReactNode;
	count: string;
	defaultOpen?: boolean;
	children: ReactNode;
};

/** A part of the data that folds: Body, Headers, or what one node added. */
export function DataGroup({ title, icon, count, defaultOpen = true, children }: DataGroupProps) {
	const [open, setOpen] = useState(defaultOpen);

	return (
		<div className='mb-1'>
			<button type='button' aria-expanded={open} onClick={() => setOpen(!open)} className='hover:bg-default focus-visible:ring-focus flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset'>
				<IconChevronDown size={16} aria-hidden='true' className={cn("text-muted shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none", !open && "-rotate-90")} />
				{icon}
				<span className='min-w-0 flex-1 truncate text-sm font-medium'>{title}</span>
				<span className='text-muted shrink-0 text-xs'>{count}</span>
			</button>
			{open && <div className='mb-2'>{children}</div>}
		</div>
	);
}

type ColumnEmptyProps = {
	icon: ReactNode;
	title: string;
	children?: ReactNode;
	action?: ReactNode;
};

/** The empty state of a column: an icon, a line, a sentence and maybe a button. */
export function ColumnEmpty({ icon, title, children, action }: ColumnEmptyProps) {
	return (
		<div className='flex min-h-full flex-col items-center justify-center px-4 py-12 text-center'>
			<span className='bg-surface-secondary text-muted mb-3 grid size-10 place-items-center rounded-full [&>svg]:size-5'>{icon}</span>
			<p className='text-base font-medium'>{title}</p>
			{children && <p className='text-muted mt-1 max-w-64 text-sm'>{children}</p>}
			{action && <div className='mt-4'>{action}</div>}
		</div>
	);
}

/** One line at the top of a column: what happened, with an icon in its tone. */
export function StatusLine({ icon, tone, children }: { icon: ReactNode; tone?: "success" | "warning" | "danger" | "muted"; children: ReactNode }) {
	return (
		<p className={cn("mb-3 flex min-w-0 items-center gap-2 text-sm [&>svg]:size-4 [&>svg]:shrink-0", tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : tone === "danger" ? "text-danger" : "text-muted")}>
			{icon}
			<span className='min-w-0'>{children}</span>
		</p>
	);
}
