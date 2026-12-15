"use client";

import { useState, type ReactNode } from "react";
import { Button, SearchField, Tabs } from "@heroui/react";
import { plainFieldProps } from "@components/ui/plain-input";
import { IconGripVertical, IconLock, IconPlus } from "@tabler/icons-react";
import { StatusChip } from "@components/ui/status-chip";
import { useTableReorder } from "@components/ui/use-table-reorder";
import { cn } from "@lib/cn";
import type { Binding, CodeFile, HelperFile, MiddlewareFile } from "./code-files";

type Filter = "all" | "local" | "inherited";

type CodeFileListProps = {
	helpers: HelperFile[] | null;
	ingress: MiddlewareFile[];
	processing: MiddlewareFile[];
	scopeName: string;
	selectedKey: string | null;
	dirty: boolean;
	/** Names the scope that owns an inherited file: "My organization". */
	originOf: (file: CodeFile) => string;
	onOpen: (file: CodeFile) => void;
	canReorder: boolean;
	onReorder: (items: Binding[]) => void;
	/** Starts a new helper in this scope; left out when the user can't create one. */
	onNewHelper?: () => void;
	/** Starts new middleware for a stage; left out when the user can't create one. */
	onNewMiddleware?: (stage: Binding["stage"]) => void;
	footer?: ReactNode;
};

/** Files grouped by kind; inherited files stay in place, dimmed, with a lock and their origin. */
export function CodeFileList({ helpers, ingress, processing, scopeName, selectedKey, dirty, originOf, onOpen, canReorder, onReorder, onNewHelper, onNewMiddleware, footer }: CodeFileListProps) {
	const [filter, setFilter] = useState<Filter>("all");
	const [search, setSearch] = useState("");

	const all = [...(helpers ?? []), ...ingress, ...processing];
	const hasInherited = all.some((file) => !file.local);
	const query = search.trim().toLowerCase();

	const visible = (file: CodeFile) => (filter === "all" || (filter === "local") === file.local) && (!query || file.name.toLowerCase().includes(query));

	const ingressReorder = useTableReorder(
		ingress.filter((file) => file.local).map((file) => file.binding),
		onReorder,
		"ingress-middleware",
		!canReorder,
	);
	const processingReorder = useTableReorder(
		processing.filter((file) => file.local).map((file) => file.binding),
		onReorder,
		"processing-middleware",
		!canReorder,
	);

	function row(file: CodeFile, reorder?: typeof ingressReorder) {
		const selected = file.key === selectedKey;
		const middleware = file.kind === "middleware" ? file : null;
		const draggable = Boolean(middleware && file.local && canReorder && reorder);

		return (
			<li key={file.key} data-reorder-id={middleware && file.local ? middleware.binding.id : undefined} data-reorder-group={middleware && file.local ? middleware.binding.stage + "-middleware" : undefined} className={cn("flex min-w-0 items-center gap-1 rounded-lg", reorder?.visual?.source === middleware?.binding.id && "opacity-50", reorder?.visual?.target === middleware?.binding.id && "outline-accent outline-2")}>
				{draggable && (
					<span className='inline-flex shrink-0 touch-none' {...reorder!.handle(middleware!.binding.id)}>
						<Button isIconOnly size='sm' variant='ghost' aria-label={"Drag " + file.name} aria-description='Drag to change the run order' className='cursor-grab touch-none active:cursor-grabbing' onPress={() => onOpen(file)}>
							<IconGripVertical size={14} aria-hidden='true' />
						</Button>
					</span>
				)}
				<Button variant='ghost' size='sm' aria-current={selected ? "true" : undefined} className={cn("h-auto min-h-9 min-w-0 flex-1 justify-start gap-2 px-2 py-1.5 text-left font-normal", selected && "bg-default", !file.local && "text-muted")} onPress={() => onOpen(file)}>
					{middleware && <span className='text-muted w-4 shrink-0 text-right text-xs tabular-nums'>{middleware.order}</span>}
					<span className='min-w-0 flex-1 truncate font-mono text-sm' title={file.name}>
						{file.name}
					</span>
					{selected && dirty && <span className='bg-warning size-2 shrink-0 rounded-full' aria-label='Unsaved changes' />}
					{middleware && !middleware.binding.enabled && <StatusChip domain='toggle' status='paused' />}
					{!file.local && (
						<span className='flex min-w-0 max-w-[45%] shrink-0 items-center gap-1 text-xs'>
							<IconLock size={12} aria-label='Inherited' className='shrink-0' />
							<span className='truncate'>{originOf(file)}</span>
						</span>
					)}
				</Button>
			</li>
		);
	}

	function group(title: string, files: CodeFile[], reorder?: typeof ingressReorder, onCreate?: () => void) {
		const shown = files.filter(visible);

		return (
			<section aria-label={title} className='flex min-w-0 flex-col gap-1'>
				<div className='flex min-h-7 min-w-0 items-center justify-between gap-2 pl-2'>
					<h3 className='text-muted truncate text-xs font-medium uppercase'>{title}</h3>
					{onCreate && (
						<Button isIconOnly size='sm' variant='ghost' aria-label={"New in " + title} className='size-7 min-w-7' onPress={onCreate}>
							<IconPlus size={14} aria-hidden='true' />
						</Button>
					)}
				</div>
				{shown.length ? <ul className='flex min-w-0 flex-col gap-0.5'>{shown.map((file) => row(file, reorder))}</ul> : <p className='text-muted px-2 py-1 text-sm'>{files.length ? "No matches" : "None yet"}</p>}
			</section>
		);
	}

	return (
		<>
			{all.length > 8 && (
				<SearchField aria-label='Find a file' value={search} onChange={setSearch} className='min-w-0'>
					<SearchField.Group>
						<SearchField.SearchIcon />
						<SearchField.Input {...plainFieldProps} placeholder='Find a file' />
						<SearchField.ClearButton />
					</SearchField.Group>
				</SearchField>
			)}
			{hasInherited && (
				<Tabs selectedKey={filter} onSelectionChange={(key) => setFilter(String(key) as Filter)} variant='secondary' className='min-w-0'>
					<Tabs.ListContainer className='w-full'>
						<Tabs.List aria-label='Show files' className='w-full'>
							{(
								[
									["all", "All"],
									["local", scopeName],
									["inherited", "Inherited"],
								] as const
							).map(([id, label]) => (
								<Tabs.Tab key={id} id={id} className='min-w-0 flex-1 px-2'>
									<span className='truncate'>{label}</span>
									<Tabs.Indicator />
								</Tabs.Tab>
							))}
						</Tabs.List>
					</Tabs.ListContainer>
				</Tabs>
			)}
			{helpers && group("Helpers", helpers, undefined, onNewHelper)}
			{group("Ingress middleware", ingress, ingressReorder, onNewMiddleware && (() => onNewMiddleware("ingress")))}
			{group("Processing middleware", processing, processingReorder, onNewMiddleware && (() => onNewMiddleware("processing")))}
			{footer}
		</>
	);
}
