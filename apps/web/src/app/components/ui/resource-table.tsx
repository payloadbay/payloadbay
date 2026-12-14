"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Checkbox, Pagination, Table } from "@heroui/react";
import { IconChevronRight } from "@tabler/icons-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Selection } from "react-aria-components";
import { FilterSelect } from "@components/ui/filter-bar";
import { ListSkeleton, TableSkeleton } from "@components/ui/page-state";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, useTableMemory } from "@components/ui/table-memory";
import { formatNumber } from "@lib/format";
import { cn } from "@lib/cn";

export type ResourceColumn<T> = {
	id: string;
	label: string;
	/** Cell content. Long text must truncate (use `CopyableValue` for URLs and IDs). */
	render: (row: T) => ReactNode;
	/** Fixed width in px; the first column takes the remaining space. */
	width?: number;
	align?: "start" | "end";
	/** Visually hide the header label (for icon or action columns). */
	hideLabel?: boolean;
	/** May be left out when the table is too narrow; optional columns drop from right to left. */
	optional?: boolean;
};

/** Narrowest a column without a fixed width may get before the table drops columns or turns into cards. */
const FLEX_COLUMN_MIN = 200;

/** Measures the table's own width, so the layout follows the space it has rather than the window. */
function useContainerWidth() {
	const [element, setElement] = useState<HTMLDivElement | null>(null);
	const [width, setWidth] = useState<number | null>(null);

	useEffect(() => {
		if (!element) return;
		const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
		observer.observe(element);

		return () => observer.disconnect();
	}, [element]);

	// Measured as the element attaches (before the first paint), so cached rows never flash with columns that don't fit.
	const attach = useCallback((node: HTMLDivElement | null) => {
		setElement(node);
		if (node) setWidth(node.getBoundingClientRect().width);
	}, []);

	return [attach, width] as const;
}

/** The columns that fit in `available` px, or null when even the required ones don't (show cards instead). */
function fitColumns<T>(columns: ResourceColumn<T>[], available: number, extra: number) {
	const needed = (list: ResourceColumn<T>[]) => extra + list.reduce((sum, column) => sum + (column.width ?? FLEX_COLUMN_MIN), 0);

	let visible = columns;

	while (needed(visible) > available) {
		const lastOptional = visible.findLastIndex((column) => column.optional);
		if (lastOptional === -1) return null;
		visible = visible.filter((_, index) => index !== lastOptional);
	}

	return visible;
}

export type ResourceMobileRow = {
	/** First line, left: usually the name or a status chip + name. */
	title: ReactNode;
	/** First line, right: usually the time. */
	meta?: ReactNode;
	/** Second line: the supporting detail. Must fit one line. */
	detail?: ReactNode;
	/** Leading visual: avatar, icon or status chip. */
	leading?: ReactNode;
};

type ResourceTableProps<T> = {
	/** Accessible name: "Events", "Members". */
	label: string;
	rows: T[];
	getId: (row: T) => string;
	columns: ResourceColumn<T>[];
	/** The whole row links here. */
	getHref?: (row: T) => string | undefined;
	onRowAction?: (row: T) => void;
	/** The ⋯ menu for a row (a `RowMenu`). */
	renderMenu?: (row: T) => ReactNode;
	/** Two-line card row used below 768 px instead of the table. */
	mobile: (row: T) => ResourceMobileRow;
	selectionMode?: "none" | "multiple";
	selectedKeys?: Selection;
	onSelectionChange?: (keys: Selection) => void;
	/** Rows that can't be selected (for example, events that can't be replayed). */
	disabledKeys?: string[];
	/** `selection`: disabled rows can still be opened, only not selected (default). `all`: fully disabled. */
	disabledBehavior?: "selection" | "all";
	/** Why a row can't be selected, shown on its checkbox on phones. */
	disabledReason?: string;
	isLoading?: boolean;
	/** Shown instead of the table when there are no rows (an `EmptyState`). */
	empty?: ReactNode;
	/** Dense rows (44 px) for logs; default rows are 52 px. */
	dense?: boolean;
	/** Highlight a row, for example a newly arrived event. */
	isHighlighted?: (row: T) => boolean;
	/** Split long lists into pages (25, 50 or 100 rows; 50 by default, remembered per table). Default true. */
	paginate?: boolean;
	/**
	 * Names this table for the remembered skeleton and page size. Defaults to the label plus the
	 * page path, so each table on each page remembers its own shape.
	 */
	memoryKey?: string;
	className?: string;
};

/** Page numbers to show: all of them up to 7, otherwise the first, the last and the current neighbourhood. */
function pageNumbers(page: number, total: number): (number | "gap")[] {
	if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);

	const start = Math.max(2, page - 1);
	const end = Math.min(total - 1, page + 1);

	return [1, ...(start > 2 ? ["gap" as const] : []), ...Array.from({ length: end - start + 1 }, (_, index) => start + index), ...(end < total - 1 ? ["gap" as const] : []), total];
}

type TablePagerProps = {
	label: string;
	page: number;
	pageSize: number;
	total: number;
	onPageChange: (page: number) => void;
	onPageSizeChange: (size: number) => void;
};

/** "1–50 of 240 · Rows per page [50] · ‹ 1 2 3 … 5 ›". On phones only the summary and Previous/Next. */
function TablePager({ label, page, pageSize, total, onPageChange, onPageSizeChange }: TablePagerProps) {
	const pages = Math.max(1, Math.ceil(total / pageSize));
	const first = (page - 1) * pageSize + 1;
	const last = Math.min(page * pageSize, total);

	return (
		<Pagination size='sm' aria-label={`${label} pages`} className='mt-3 flex min-w-0 flex-wrap items-center justify-between gap-3'>
			<Pagination.Summary className='text-muted flex items-center gap-3 text-sm tabular-nums'>
				<span>
					{formatNumber(first)}–{formatNumber(last)} of {formatNumber(total)}
				</span>
				<FilterSelect label='Rows per page' value={String(pageSize)} options={PAGE_SIZES.map((size) => ({ id: String(size), label: `${size} per page` }))} onChange={(value) => onPageSizeChange(Number(value))} className='w-36 md:w-36' />
			</Pagination.Summary>
			<Pagination.Content>
				<Pagination.Item>
					<Pagination.Previous isDisabled={page === 1} onPress={() => onPageChange(page - 1)}>
						<Pagination.PreviousIcon />
						<span className='sr-only sm:not-sr-only'>Previous</span>
					</Pagination.Previous>
				</Pagination.Item>
				{pageNumbers(page, pages).map((item, index) =>
					item === "gap" ? (
						<Pagination.Item key={`gap-${index}`} className='hidden sm:block'>
							<Pagination.Ellipsis />
						</Pagination.Item>
					) : (
						<Pagination.Item key={item} className='hidden sm:block'>
							<Pagination.Link isActive={item === page} onPress={() => onPageChange(item)}>
								{item}
							</Pagination.Link>
						</Pagination.Item>
					),
				)}
				<Pagination.Item>
					<Pagination.Next isDisabled={page === pages} onPress={() => onPageChange(page + 1)}>
						<span className='sr-only sm:not-sr-only'>Next</span>
						<Pagination.NextIcon />
					</Pagination.Next>
				</Pagination.Item>
			</Pagination.Content>
		</Pagination>
	);
}

function SelectionCheckbox() {
	return (
		<Checkbox slot='selection' variant='secondary'>
			<Checkbox.Content>
				<Checkbox.Control>
					<Checkbox.Indicator />
				</Checkbox.Control>
			</Checkbox.Content>
		</Checkbox>
	);
}

/**
 * The one table for lists of records. The whole row is a link, actions sit in a
 * ⋯ menu at the right edge, and when the columns don't fit its width each row
 * becomes a tappable two-line card instead of a table that scrolls sideways.
 * Lists longer than 25 rows are paged (50 per page by default). While loading it
 * draws a skeleton with the shape it had last time on this page.
 */
export function ResourceTable<T>({ label, rows, getId, columns: allColumns, getHref, onRowAction, renderMenu, mobile, selectionMode = "none", selectedKeys, onSelectionChange, disabledKeys, disabledBehavior = "selection", disabledReason, isLoading = false, empty, dense = false, isHighlighted, paginate = true, memoryKey, className }: ResourceTableProps<T>) {
	const pathname = usePathname();
	const [containerRef, containerWidth] = useContainerWidth();
	const [memory, remember] = useTableMemory(memoryKey ?? `${label}@${pathname}`);

	const [chosenPageSize, setChosenPageSize] = useState<number | null>(null);
	const [requestedPage, setPage] = useState(1);

	const selectable = selectionMode !== "none";

	// Rows that open a page and have no ⋯ menu end in a chevron, so the whole row reads as a link.
	const chevron = Boolean(getHref) && !renderMenu;
	const extraWidth = (selectable ? 40 : 0) + (renderMenu ? 48 : 0) + (chevron ? 40 : 0);

	// Until the width is known (first paint), fall back to the breakpoint: table from 768 px, cards below.
	const fitted = containerWidth === null ? allColumns : fitColumns(allColumns, containerWidth, extraWidth);
	const columns = fitted ?? allColumns;
	const layout = containerWidth === null ? "auto" : fitted ? "table" : "cards";

	const pageSize = chosenPageSize ?? memory?.pageSize ?? DEFAULT_PAGE_SIZE;
	const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
	const page = Math.min(requestedPage, pageCount);
	const paged = paginate && rows.length > PAGE_SIZES[0];
	const pageRows = paged ? rows.slice((page - 1) * pageSize, page * pageSize) : rows;

	// Remember this table's shape so the next load draws a skeleton that matches it.
	const shapeRows = isLoading ? null : pageRows.length;
	const shapeLayout = layout === "auto" ? null : layout;
	const shapeColumns = JSON.stringify([...(selectable ? [40] : []), ...columns.map((column) => column.width ?? null), ...(renderMenu ? [48] : []), ...(chevron ? [40] : [])]);

	useEffect(() => {
		if (shapeRows === null || shapeLayout === null) return;
		remember({
			rows: shapeRows,
			pageSize,
			layout: shapeLayout,
			columns: JSON.parse(shapeColumns) as (number | null)[],
			dense,
		});
	}, [shapeRows, shapeLayout, shapeColumns, pageSize, dense, remember]);

	if (isLoading) {
		const loadingLabel = `Loading ${label.toLowerCase()}…`;
		const rememberedRows = memory ? Math.max(memory.rows, 1) : 5;
		const cards = memory ? memory.layout === "cards" : false;

		if (cards) return <ListSkeleton label={loadingLabel} rows={rememberedRows} />;

		return (
			<>
				{!memory && <ListSkeleton label={loadingLabel} rows={rememberedRows} className='md:hidden' />}
				<TableSkeleton label={loadingLabel} rows={rememberedRows} widths={memory?.columns.length ? memory.columns : undefined} columns={Math.min(allColumns.length, 5)} dense={memory?.dense ?? dense} className={memory ? undefined : "hidden md:block"} />
			</>
		);
	}

	if (rows.length === 0 && empty) return <>{empty}</>;

	function changePageSize(size: number) {
		const firstRow = (page - 1) * pageSize;
		setChosenPageSize(size);
		setPage(Math.floor(firstRow / size) + 1);
	}

	const isSelected = (id: string) => selectedKeys === "all" || (selectedKeys instanceof Set && selectedKeys.has(id));

	function toggleMobile(id: string, next: boolean) {
		const current = selectedKeys === "all" ? new Set(rows.map(getId)) : new Set(selectedKeys ?? []);
		if (next) current.add(id);
		else current.delete(id);
		onSelectionChange?.(current);
	}

	return (
		<div ref={containerRef} className={cn("min-w-0", className)}>
			<div className={layout === "auto" ? "hidden md:block" : layout === "table" ? "block" : "hidden"}>
				<Table className='min-w-0'>
					<Table.ScrollContainer>
						<Table.Content aria-label={label} selectionMode={selectionMode} selectedKeys={selectedKeys} onSelectionChange={onSelectionChange} disabledKeys={disabledKeys} disabledBehavior={disabledBehavior} onRowAction={onRowAction ? (key) => onRowAction(rows.find((row) => getId(row) === key)!) : undefined} className='table-fixed'>
							<Table.Header>
								{selectable ? (
									<Table.Column className='w-10'>
										<SelectionCheckbox />
									</Table.Column>
								) : null}
								{columns.map((column, index) => (
									<Table.Column key={column.id} id={column.id} isRowHeader={index === 0} style={column.width ? { width: column.width } : undefined} className={cn(column.align === "end" && "text-right", column.hideLabel && "[&>*]:sr-only")}>
										{column.label}
									</Table.Column>
								))}
								{renderMenu ? (
									<Table.Column className='w-12'>
										<span className='sr-only'>Actions</span>
									</Table.Column>
								) : null}
								{chevron ? (
									<Table.Column className='w-10'>
										<span className='sr-only'>Open</span>
									</Table.Column>
								) : null}
							</Table.Header>
							<Table.Body>
								{pageRows.map((row) => {
									const id = getId(row);

									return (
										<Table.Row key={id} id={id} href={getHref?.(row)} className={cn(dense ? "h-11" : "h-13", (getHref || onRowAction) && "cursor-pointer", isHighlighted?.(row) && "shadow-[inset_2px_0_0_var(--accent)]")}>
											{selectable ? (
												<Table.Cell>
													<SelectionCheckbox />
												</Table.Cell>
											) : null}
											{columns.map((column) => (
												<Table.Cell key={column.id} className={cn("min-w-0 overflow-hidden", column.align === "end" && "text-right [&>div]:justify-end")}>
													<div className='flex min-w-0 items-center gap-2 truncate'>{column.render(row)}</div>
												</Table.Cell>
											))}
											{renderMenu ? <Table.Cell className='text-right [&>div]:justify-end'>{renderMenu(row)}</Table.Cell> : null}
											{chevron ? (
												<Table.Cell className='text-right [&>div]:justify-end'>
													<IconChevronRight size={16} aria-hidden='true' className='text-muted' />
												</Table.Cell>
											) : null}
										</Table.Row>
									);
								})}
							</Table.Body>
						</Table.Content>
					</Table.ScrollContainer>
				</Table>
			</div>

			<ul aria-label={label} className={cn("flex flex-col gap-2", layout === "auto" ? "md:hidden" : layout === "table" && "hidden")}>
				{pageRows.map((row) => {
					const id = getId(row);
					const card = mobile(row);
					const href = getHref?.(row);

					const body = (
						<>
							{card.leading && <span className='shrink-0'>{card.leading}</span>}
							<span className='flex min-w-0 flex-1 flex-col gap-1'>
								<span className='flex min-w-0 items-center gap-2'>
									<span className='min-w-0 flex-1 truncate font-medium'>{card.title}</span>
									{card.meta && <span className='text-muted shrink-0 text-xs'>{card.meta}</span>}
								</span>
								{card.detail && <span className='text-muted flex min-w-0 items-center gap-2 truncate text-xs'>{card.detail}</span>}
							</span>
						</>
					);

					// The card is the row frame: the checkbox, the tappable body and the ⋯ menu all sit inside it.
					const frameClass = cn("bg-surface flex min-h-[4.5rem] w-full min-w-0 items-center rounded-2xl border border-border transition-colors has-[[data-row-body]:active]:bg-surface-secondary", isHighlighted?.(row) && "shadow-[inset_2px_0_0_var(--accent)]");
					const bodyClass = cn("flex min-h-[4.5rem] w-full min-w-0 flex-1 items-center gap-3 rounded-2xl py-3 text-left transition-transform active:scale-[0.99]", selectable ? "ps-1" : "ps-4", renderMenu ? "pe-1" : "pe-4");
					const chevronIcon = !renderMenu && <IconChevronRight size={18} aria-hidden='true' className='text-muted shrink-0' />;

					return (
						<li key={id} className={frameClass}>
							{selectable && (
								<Checkbox aria-label={`Select ${typeof card.title === "string" ? card.title : "row"}`} variant='secondary' isSelected={isSelected(id)} isDisabled={disabledKeys?.includes(id)} onChange={(next) => toggleMobile(id, next)} className='shrink-0 ps-3 pe-1' {...(disabledKeys?.includes(id) && disabledReason ? { title: disabledReason } : {})}>
									<Checkbox.Content>
										<Checkbox.Control>
											<Checkbox.Indicator />
										</Checkbox.Control>
									</Checkbox.Content>
								</Checkbox>
							)}
							{href ? (
								<Link href={href} data-row-body className={bodyClass}>
									{body}
									{chevronIcon}
								</Link>
							) : onRowAction ? (
								<button type='button' data-row-body className={bodyClass} onClick={() => onRowAction(row)}>
									{body}
									{chevronIcon}
								</button>
							) : (
								<div className={bodyClass}>{body}</div>
							)}
							{renderMenu && <span className='shrink-0 self-start pe-2 pt-2'>{renderMenu(row)}</span>}
						</li>
					);
				})}
			</ul>

			{paged && <TablePager label={label} page={page} pageSize={pageSize} total={rows.length} onPageChange={setPage} onPageSizeChange={changePageSize} />}
		</div>
	);
}
