"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Button, Chip, Kbd, Modal, SearchField } from "@heroui/react";
import { plainFieldProps } from "@components/ui/plain-input";
import { IconActivity, IconCornerDownLeft, IconSearch, IconWorldSearch } from "@tabler/icons-react";
import { Autocomplete, Header, Menu, MenuItem, MenuSection } from "react-aria-components";
import { useReducedMotion } from "motion/react";
import { useIsMac, useModK, useNumberShortcut } from "./use-shortcuts";

export type CommandItem = {
	id: string;
	label: string;
	icon?: ReactNode;
	/** Muted context after the name, for example "Route · Acme" or "Page · Acme". */
	context?: string;
	/** Other words that find this item ("create", "add" for New …). A matched alias is shown. */
	keywords?: string[];
	/** One trailing slot: a status chip or a shortcut. */
	trailing?: ReactNode;
	/** Actions get their own group; places and pages are grouped by scope. */
	kind?: "place" | "page" | "action";
	/** Inside the current scope. Ignored when there is no scope tag. */
	inScope?: boolean;
	/** Inside the wider scope (`wideLabel`, the organization). `false` lists it under "Other organizations". */
	inWideScope?: boolean;
};

export type CommandSearchProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	items: CommandItem[];
	onAction: (id: string) => void;
	hideLauncher?: boolean;
	reduceMotion?: boolean;
	/** The scope tag in the input. Results inside it come first; Backspace on an empty query removes it. */
	scope?: { label: string; icon?: ReactNode } | null;
	onClearScope?: () => void;
	/** What the search widens to without the tag ("My organization"). */
	wideLabel?: string;
	/** Recently opened item IDs, newest first. Shown before typing. */
	recentIds?: string[];
	/** No dead end: with no results, offer to search the event log for the query. */
	eventSearch?: { context: string; onSearch: (query: string) => void };
};

type Ranked = { item: CommandItem; score: number; alias?: string };
type Section = {
	id: string;
	label: string;
	hint?: ReactNode;
	rows: Ranked[];
};

const WIDEN_ID = "__widen";
const EVENTS_ID = "__events";

function rank(item: CommandItem, query: string): Ranked | null {
	const label = item.label.toLowerCase();
	let score = 0;
	if (label === query) score = 100;
	else if (label.startsWith(query)) score = 80;
	else if (label.split(/[\s/·›-]+/).some((word) => word.startsWith(query))) score = 60;
	else if (label.includes(query)) score = 40;
	else if (item.context?.toLowerCase().includes(query)) score = 20;
	if (score) return { item, score };

	const alias = item.keywords?.find((word) => word.startsWith(query) || query.startsWith(word));

	return alias ? { item, score: 30, alias } : null;
}

/** Underlines the first match of `query` in `text`. */
function Highlight({ text, query }: { text: string; query: string }) {
	const index = query ? text.toLowerCase().indexOf(query) : -1;
	if (index < 0) return <>{text}</>;

	return (
		<>
			{text.slice(0, index)}
			<span className='underline decoration-1 underline-offset-2'>{text.slice(index, index + query.length)}</span>
			{text.slice(index + query.length)}
		</>
	);
}

function sections(items: CommandItem[], query: string, scope: CommandSearchProps["scope"], wideLabel: string | undefined, recentIds: string[]): Section[] {
	const scoped = (item: CommandItem) => !scope || item.inScope !== false;

	const inScopeLabel = scope ? "In " + scope.label : "Go to";

	if (!query) {
		const recent = recentIds
			.map((id) => items.find((item) => item.id === id))
			.filter((item): item is CommandItem => Boolean(item))
			.slice(0, 5);
		const seen = new Set(recent.map((item) => item.id));
		const fresh = items.filter((item) => !seen.has(item.id));

		return [
			{ id: "recent", label: "Recent", rows: recent.map((item) => ({ item, score: 0 })) },
			{ id: "actions", label: scope ? "Actions in " + scope.label : "Actions", rows: fresh.filter((item) => item.kind === "action" && scoped(item)).map((item) => ({ item, score: 0 })) },
			{
				id: "go",
				label: "Go to",
				rows: fresh
					.filter((item) => item.kind !== "action" && scoped(item))
					.slice(0, 12)
					.map((item) => ({ item, score: 0 })),
			},
		].filter((section) => section.rows.length > 0);
	}

	const matches = items
		.map((item) => rank(item, query))
		.filter((row): row is Ranked => Boolean(row))
		.sort((a, b) => b.score - a.score || Number(scoped(b.item)) - Number(scoped(a.item)) || a.item.label.localeCompare(b.item.label));

	const best = matches[0] && matches[0].score >= 80 && matches[0].item.kind !== "action" ? [matches[0]] : [];
	const rest = matches.filter((row) => !best.includes(row));

	return [
		{ id: "best", label: "Best match", rows: best },
		{ id: "scope", label: inScopeLabel, rows: rest.filter((row) => row.item.kind !== "action" && scoped(row.item)).slice(0, 8) },
		{ id: "actions", label: "Actions", rows: rest.filter((row) => row.item.kind === "action").slice(0, 6) },
		{ id: "elsewhere", label: wideLabel ? "Elsewhere in " + wideLabel : "Elsewhere", rows: rest.filter((row) => row.item.kind !== "action" && !scoped(row.item) && row.item.inWideScope !== false).slice(0, 8) },
		{ id: "other", label: "Other organizations", rows: rest.filter((row) => row.item.kind !== "action" && !scoped(row.item) && row.item.inWideScope === false).slice(0, 6) },
	].filter((section) => section.rows.length > 0);
}

/**
 * Ctrl K / ⌘K palette: places, pages and actions, grouped with the current scope first. Escape always
 * closes on the first press; clearing the query is the clear button.
 */
export function CommandSearch({ open, onOpenChange, items, onAction, hideLauncher = false, reduceMotion, scope = null, onClearScope, wideLabel, recentIds = [], eventSearch }: CommandSearchProps) {
	const setOpen = onOpenChange;

	const [query, setQuery] = useState("");

	const systemReduced = useReducedMotion();

	const reduced = reduceMotion ?? Boolean(systemReduced);

	const mac = useIsMac();

	useModK((event) => {
		event.preventDefault();
		setOpen(!open);
		setQuery("");
	});

	const needle = query.trim().toLowerCase();

	const groups = useMemo(() => sections(items, needle, scope, wideLabel, recentIds), [items, needle, scope, wideLabel, recentIds]);

	const empty = needle.length > 0 && groups.length === 0;

	function close() {
		setOpen(false);
		setQuery("");
	}

	/** The rows in the order shown; Alt+1..9 (Ctrl+1..9 on macOS) picks one of the first nine. */
	const visible = groups.flatMap((section) => section.rows.map((row) => row.item.id));

	useNumberShortcut(
		(position, event) => {
			const id = visible[position - 1];
			event.preventDefault();
			if (!id) return;
			onAction(id);
			close();
		},
		open,
		true,
	);

	return (
		<>
			{!hideLauncher && (
				<Button variant='secondary' className='w-full justify-start' onPress={() => setOpen(true)}>
					<IconSearch size={18} />
					Search or jump to…
					<Kbd className='ml-auto'>
						<Kbd.Content>Ctrl</Kbd.Content>
						<Kbd.Content>K</Kbd.Content>
					</Kbd>
				</Button>
			)}
			<Modal.Backdrop
				data-motion={reduced ? "reduced" : "enabled"}
				isOpen={open}
				onOpenChange={(value) => {
					setOpen(value);
					if (!value) setQuery("");
				}}
			>
				<Modal.Container placement='top' size='lg' className='pt-[12vh] max-sm:m-0 max-sm:w-full max-sm:items-stretch max-sm:p-0 max-sm:pt-0'>
					<Modal.Dialog className='border-border bg-overlay flex max-h-[70dvh] w-[min(640px,calc(100vw-32px))] max-w-2xl flex-col gap-0 overflow-hidden rounded-2xl border p-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-full max-sm:rounded-none max-sm:border-0' aria-label='Search pages and resources'>
						<Modal.Heading className='sr-only'>Search pages and resources</Modal.Heading>
						<Autocomplete inputValue={query} onInputChange={setQuery}>
							<div className='border-separator flex shrink-0 items-center gap-2 border-b px-3'>
								<IconSearch size={18} aria-hidden='true' className='text-muted shrink-0' />
								{scope && (
									<Chip size='sm' variant='soft' className='max-w-40 shrink-0 max-sm:max-w-[40%]'>
										{scope.icon}
										<Chip.Label className='truncate'>{scope.label}</Chip.Label>
									</Chip>
								)}
								<SearchField aria-label='Search pages and resources' variant='secondary' autoFocus className='min-w-0 flex-1'>
									<SearchField.Group className='h-12 rounded-none border-0 bg-transparent shadow-none focus-within:ring-0 data-[focus-within=true]:ring-0'>
										<SearchField.Input
											{...plainFieldProps}
											className='h-full bg-transparent px-1 py-0 text-base sm:text-sm'
											placeholder={scope ? "Search " + scope.label + " or type a command…" : "Search or type a command…"}
											onKeyDownCapture={(event) => {
												if (event.key === "Escape") {
													event.preventDefault();
													event.stopPropagation();
													close();
												} else if (event.key === "Backspace" && !query && scope && onClearScope) {
													event.preventDefault();
													onClearScope();
												} else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) event.stopPropagation();
											}}
										/>
										<SearchField.ClearButton aria-label='Clear search' className='bg-transparent' />
									</SearchField.Group>
								</SearchField>
								<Button size='sm' variant='ghost' className='shrink-0 sm:hidden' onPress={close}>
									Cancel
								</Button>
							</div>
							<div className='min-h-0 flex-1 overflow-y-auto overscroll-contain p-2'>
								{empty && (
									<p className='m-0 px-2 pt-2 pb-1 text-sm'>
										No results for “{query.trim()}”{scope ? " in " + scope.label : ""}.
									</p>
								)}
								<Menu
									aria-label='Search results'
									className='flex flex-col gap-1 p-0 outline-none'
									onAction={(key) => {
										if (key === WIDEN_ID) {
											onClearScope?.();

											return;
										}

										if (key === EVENTS_ID) {
											eventSearch?.onSearch(query.trim());
											close();

											return;
										}

										onAction(String(key));
										close();
									}}
									renderEmptyState={() => (empty ? null : <p className='text-muted p-3 text-sm'>Nothing to show yet.</p>)}
								>
									{empty && ((scope && onClearScope) || eventSearch) ? (
										<MenuSection id='try'>
											<Header className='text-muted px-2 pt-2 pb-1 text-xs font-medium'>Try instead</Header>
											{scope && onClearScope ? (
												<MenuItem id={WIDEN_ID} textValue={wideLabel ? "Search all of " + wideLabel : "Search everywhere"} className='group/item data-[focused]:bg-default flex min-h-10 cursor-pointer items-center gap-3 rounded-xl px-2 text-sm outline-none'>
													<span aria-hidden='true' className='bg-default text-muted flex size-7 shrink-0 items-center justify-center rounded-lg'>
														<IconWorldSearch size={16} />
													</span>
													<span className='min-w-0 flex-1 truncate'>{wideLabel ? "Search all of " + wideLabel : "Search everywhere"}</span>
													<Kbd className='shrink-0 max-sm:hidden'>
														<Kbd.Abbr keyValue='delete' />
													</Kbd>
												</MenuItem>
											) : null}
											{eventSearch ? (
												<MenuItem id={EVENTS_ID} textValue={"Search events for " + query.trim()} className='group/item data-[focused]:bg-default flex min-h-10 cursor-pointer items-center gap-3 rounded-xl px-2 text-sm outline-none'>
													<span aria-hidden='true' className='bg-default text-muted flex size-7 shrink-0 items-center justify-center rounded-lg'>
														<IconActivity size={16} />
													</span>
													<span className='flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-2'>
														<span className='min-w-0 truncate'>Search events for “{query.trim()}”</span>
														<span className='text-muted min-w-0 truncate text-xs'>{eventSearch.context}</span>
													</span>
												</MenuItem>
											) : null}
										</MenuSection>
									) : null}
									{groups.map((section, sectionIndex) => (
										<MenuSection key={section.id} id={section.id}>
											<Header className='text-muted px-2 pt-2 pb-1 text-xs font-medium'>{section.label}</Header>
											{section.rows.map(({ item, alias }, rowIndex) => {
												const position = groups.slice(0, sectionIndex).reduce((total, previous) => total + previous.rows.length, 0) + rowIndex + 1;

												return (
													<MenuItem key={section.id + item.id} id={item.id} textValue={item.label} className='group/item data-[focused]:bg-default flex min-h-10 cursor-pointer items-center gap-3 rounded-xl px-2 py-1.5 text-sm outline-none max-sm:min-h-13'>
														<span aria-hidden='true' className='bg-default text-muted flex size-7 shrink-0 items-center justify-center rounded-lg [&_svg]:size-4'>
															{item.icon}
														</span>
														<span className='flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-2'>
															<span className='min-w-0 truncate'>
																<Highlight text={item.label} query={needle} />
															</span>
															{(alias || item.context) && <span className='text-muted min-w-0 truncate text-xs'>{alias ? "matches “" + alias + "”" : item.context}</span>}
														</span>
														{item.trailing && <span className='shrink-0'>{item.trailing}</span>}
														{position <= 9 ? (
															<>
																<Kbd aria-hidden='true' data-testid='shortcut-hint' className='inline-flex shrink-0 group-hover/item:hidden group-data-[focused]/item:hidden max-sm:hidden'>
																	<Kbd.Abbr keyValue={mac ? "ctrl" : "alt"} />
																	<Kbd.Content>{position}</Kbd.Content>
																</Kbd>
																<IconCornerDownLeft size={16} aria-hidden='true' className='text-muted hidden shrink-0 group-hover/item:block group-data-[focused]/item:block max-sm:hidden' />
															</>
														) : (
															<IconCornerDownLeft size={16} aria-hidden='true' className='text-muted hidden shrink-0 group-hover/item:block group-data-[focused]/item:block max-sm:hidden' />
														)}
													</MenuItem>
												);
											})}
										</MenuSection>
									))}
								</Menu>
							</div>
						</Autocomplete>
						<footer className='border-separator text-muted flex h-10 shrink-0 items-center gap-4 border-t px-4 text-xs max-sm:hidden'>
							<span className='flex items-center gap-1'>
								<Kbd>
									<Kbd.Abbr keyValue='up' />
								</Kbd>
								<Kbd>
									<Kbd.Abbr keyValue='down' />
								</Kbd>
								Navigate
							</span>
							<span className='flex items-center gap-1'>
								<Kbd>
									<Kbd.Abbr keyValue='enter' />
								</Kbd>
								Open
							</span>
							{scope && onClearScope && !query && (
								<span className='flex min-w-0 items-center gap-1'>
									<Kbd>
										<Kbd.Abbr keyValue='delete' />
									</Kbd>
									<span className='truncate'>Widen to {wideLabel ?? "everything"}</span>
								</span>
							)}
							<span className='ml-auto flex items-center gap-1'>
								<Kbd>
									<Kbd.Content>Esc</Kbd.Content>
								</Kbd>
								Close
							</span>
						</footer>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</>
	);
}
