"use client";

import type { ReactNode } from "react";
import { Alert, Button } from "@heroui/react";
import { IconChevronLeft } from "@tabler/icons-react";
import { cn } from "@lib/cn";

type EditorPanesProps = {
	/** File or module list on the left. Omit when the list page already does that job; the editor then takes the width. */
	list?: ReactNode;
	/** Editor pane in the middle. */
	editor: ReactNode;
	/** Inspector on the right (Settings, Preview…). Omit to give the editor the space. */
	inspector?: ReactNode;
	/** Below 1024 px only one of list and editor shows; pass true while a file is open. */
	fileOpen: boolean;
	/** Label for the list landmark: "Files", "Notification channels". */
	listLabel: string;
};

/**
 * The code editor page pattern (Shared code, notification modules): files on the
 * left, the editor in the middle, an inspector on the right. Below 1280 px the
 * inspector moves under the editor; below 1024 px the list and the open file
 * take turns.
 */
export function EditorPanes({ list, editor, inspector, fileOpen, listLabel }: EditorPanesProps) {
	if (list === undefined)
		return (
			<div className={cn("grid min-w-0 items-start gap-4", inspector ? "xl:grid-cols-[minmax(0,1fr)_20rem]" : undefined)}>
				<div className='flex min-w-0 flex-col gap-4'>{editor}</div>
				{inspector && <div className='border-border bg-surface flex min-w-0 flex-col gap-4 rounded-2xl border p-4'>{inspector}</div>}
			</div>
		);

	return (
		<div className={cn("grid min-w-0 items-start gap-4", "lg:grid-cols-[15rem_minmax(0,1fr)]", inspector ? "xl:grid-cols-[15rem_minmax(0,1fr)_20rem]" : undefined)}>
			<nav aria-label={listLabel} className={cn("border-border bg-surface min-w-0 flex-col gap-3 rounded-2xl border p-3 lg:row-span-2 lg:flex", fileOpen ? "hidden" : "flex")}>
				{list}
			</nav>
			<div className={cn("min-w-0 flex-col gap-4 lg:flex", fileOpen ? "flex" : "hidden")}>{editor}</div>
			{inspector && <div className={cn("border-border bg-surface min-w-0 flex-col gap-4 rounded-2xl border p-4 lg:col-start-2 xl:col-start-3 xl:row-start-1 lg:flex", fileOpen ? "flex" : "hidden")}>{inspector}</div>}
		</div>
	);
}

type EditorFileHeaderProps = {
	/** File or module name, shown in mono and truncated. */
	name: string;
	/** State chips: Unsaved changes, Read-only, Built-in, Active… */
	chips?: ReactNode;
	/** Header actions; the last one is the primary action. */
	actions?: ReactNode;
	/** Shown below 1024 px to return to the list. */
	backLabel: string;
	onBack: () => void;
	mono?: boolean;
};

/** Title row above the editor: name, state chips and the file's actions. */
export function EditorFileHeader({ name, chips, actions, backLabel, onBack, mono = true }: EditorFileHeaderProps) {
	return (
		<div className='flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2'>
			<Button variant='ghost' size='sm' className='lg:hidden' onPress={onBack}>
				<IconChevronLeft size={16} aria-hidden='true' />
				{backLabel}
			</Button>
			<div className='flex min-w-0 flex-[1_1_12rem] items-center gap-2'>
				<h2 className={cn("min-w-0 truncate text-lg font-semibold", mono && "font-mono text-base")} title={name}>
					{name}
				</h2>
				{chips}
			</div>
			{actions && <div className='flex flex-wrap items-center gap-2'>{actions}</div>}
		</div>
	);
}

/** Compact banner for a read-only file: who owns it and where to change it. */
export function ReadOnlyNotice({ children, action }: { children: ReactNode; action?: ReactNode }) {
	return (
		<Alert status='accent' className='py-2'>
			<Alert.Indicator />
			<Alert.Content>
				<Alert.Description className='flex flex-wrap items-center gap-x-3 gap-y-1'>
					<span>{children}</span>
					{action}
				</Alert.Description>
			</Alert.Content>
		</Alert>
	);
}

/** One label/value row in an inspector, for read-only settings. */
export function InspectorRow({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className='flex min-w-0 items-baseline justify-between gap-3 text-sm'>
			<dt className='text-muted shrink-0'>{label}</dt>
			<dd className='min-w-0 truncate text-right'>{children}</dd>
		</div>
	);
}
