"use client";

import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { Button, Skeleton, Spinner } from "@heroui/react";
import { IconAlertTriangle, IconLock, IconPackageOff } from "@tabler/icons-react";
import Link from "next/link";
import { DroppedCrateScene, EmptyBayScene } from "@components/ui/bay-scene";
import { Loader } from "@components/ui/loader";
import { ResourceEmptyState } from "@components/ui/resource-empty-state";
import { usePrefersReducedMotion } from "@lib/use-prefers-reduced-motion";

export type PageStateSize = "panel" | "page" | "screen";

/** HeroUI skeleton that stays still for people who prefer reduced motion. */
function Bone(props: ComponentProps<typeof Skeleton>) {
	const reduced = usePrefersReducedMotion();

	return <Skeleton animationType={reduced ? "none" : undefined} {...props} />;
}

const heights: Record<PageStateSize, string> = { screen: "min-h-dvh", page: "min-h-[50dvh]", panel: "min-h-24" };

export type LoadingStateProps = {
	label?: string;
	size?: PageStateSize;
};

/** Loading indicator with a status label. `screen` and `page` use the calmer Loader; `panel` keeps the compact Spinner. */
export function LoadingState({ label = "Loading…", size = "panel" }: LoadingStateProps) {
	return (
		<div role='status' aria-live='polite' className={`flex w-full flex-col items-center justify-center gap-3 p-6 text-center ${heights[size]}`}>
			{size === "panel" ? <Spinner aria-hidden='true' className='motion-reduce:animate-none' /> : <Loader aria-hidden='true' variant='dots' size='lg' />}
			<p className='text-muted text-sm'>{label}</p>
		</div>
	);
}

export type SkeletonStateProps = {
	/** Announced to assistive technology; also the text tests and users can find while loading. */
	label?: string;
	rows?: number;
	className?: string;
};

export type TableSkeletonProps = SkeletonStateProps & {
	columns?: number;
	/** Column widths in px (`null` = flexible), for a skeleton shaped like the real table. Overrides `columns`. */
	widths?: (number | null)[];
	/** 44 px rows instead of 52 px, like a dense `ResourceTable`. */
	dense?: boolean;
};

/**
 * Placeholder with the shape of a table while rows load. Row height is fixed so the real table
 * does not shift the page. The labelled status region is the only content assistive technology reads.
 */
export function TableSkeleton({ label = "Loading…", rows = 5, columns = 3, widths, dense = false, className = "" }: TableSkeletonProps) {
	const columnCount = widths?.length || columns;
	const grid = widths?.length ? widths.map((width) => (width ? `${width}px` : "minmax(0, 1fr)")).join(" ") : `minmax(0, 1.6fr) repeat(${Math.max(columns - 1, 0)}, minmax(0, 1fr))`;
	const template = { "--columns": grid } as CSSProperties;

	return (
		<div role='status' aria-live='polite' aria-busy='true' className={`w-full ${className}`}>
			<span className='sr-only'>{label}</span>
			<div aria-hidden='true' className='border-border bg-surface flex flex-col overflow-hidden rounded-xl border'>
				<div className='border-border grid h-10 grid-cols-(--columns) items-center gap-4 border-b px-4' style={template}>
					{Array.from({ length: columnCount }, (_, column) => (
						<Bone key={column} className='h-3 w-2/5 rounded' />
					))}
				</div>
				{Array.from({ length: rows }, (_, row) => (
					<div key={row} className={`border-border grid grid-cols-(--columns) items-center gap-4 border-b px-4 last:border-b-0 ${dense ? "h-11" : "h-13"}`} style={template}>
						{Array.from({ length: columnCount }, (_, column) => (
							<Bone key={column} className={`h-3 rounded ${column === 0 ? "w-3/4" : "w-1/2"}`} />
						))}
					</div>
				))}
			</div>
		</div>
	);
}

/** Placeholder with the shape of a list of cards or rows (an icon, a title line and a detail line). */
export function ListSkeleton({ label = "Loading…", rows = 4, className = "" }: SkeletonStateProps) {
	return (
		<div role='status' aria-live='polite' aria-busy='true' className={`w-full ${className}`}>
			<span className='sr-only'>{label}</span>
			<div aria-hidden='true' className='flex flex-col gap-3'>
				{Array.from({ length: rows }, (_, row) => (
					<div key={row} className='border-border bg-surface flex h-16 items-center gap-3 rounded-xl border px-4'>
						<Bone className='size-9 shrink-0 rounded-lg' />
						<div className='flex min-w-0 flex-1 flex-col gap-2'>
							<Bone className='h-3 w-2/5 rounded' />
							<Bone className='h-3 w-3/5 rounded' />
						</div>
					</div>
				))}
			</div>
		</div>
	);
}

export type EmptyStateProps = {
	title: ReactNode;
	description?: ReactNode;
	icon?: ReactNode;
	action?: ReactNode;
	/** Real next steps under the description: route URLs, a test command, suggestions. */
	children?: ReactNode;
	/** Drop the dashed frame when the state already sits inside a card. */
	bare?: boolean;
	className?: string;
};

/** Nothing to show yet: states what is missing. */
export function EmptyState({ title, description, icon, action, children, bare = false, className = "" }: EmptyStateProps) {
	return (
		<div className={`flex flex-col items-center gap-4 ${bare ? "" : "border-border rounded-2xl border border-dashed py-12"} ${className}`}>
			<ResourceEmptyState title={title} description={description} icon={icon} action={action} />
			{children && <div className='flex w-full max-w-xl min-w-0 flex-col gap-3 px-4'>{children}</div>}
		</div>
	);
}

export type ErrorStateProps = {
	title: ReactNode;
	description?: ReactNode;
	onRetry?: () => void;
	retryLabel?: string;
	/** A second way out, for example a link to the event log. */
	secondaryAction?: ReactNode;
	size?: PageStateSize;
	/** Focus the title on mount (full-page states). */
	focusTitle?: boolean;
	/** The drawing of a page of its own, instead of the icon. */
	scene?: boolean;
};

/**
 * Failed load with a recovery action. The failure is explained once, here; callers must not
 * also raise a toast for the same load error.
 */
export function ErrorState({ title, description, onRetry, retryLabel = "Try again", secondaryAction, size = "panel", focusTitle, scene = false }: ErrorStateProps) {
	return (
		<div role='alert' className={`flex w-full items-center justify-center ${heights[size]}`}>
			<ResourceEmptyState
				title={title}
				description={description}
				focusTitle={focusTitle}
				scene={scene && <DroppedCrateScene />}
				icon={<IconAlertTriangle aria-hidden='true' className='text-danger' />}
				action={
					(onRetry || secondaryAction) && (
						<div className='flex flex-wrap items-center justify-center gap-2'>
							{secondaryAction}
							{onRetry && (
								<Button variant='secondary' onPress={onRetry}>
									{retryLabel}
								</Button>
							)}
						</div>
					)
				}
			/>
		</div>
	);
}

export type NoAccessStateProps = {
	title: ReactNode;
	/** Who can grant access, e.g. "Ask an owner or admin of Acme for access." Defaults to a generic line. */
	description?: ReactNode;
	focusTitle?: boolean;
	action?: ReactNode;
};

/**
 * The signed-in user lacks the permission for this page. Not a failure, so no retry.
 * It always says who can help: pass a description naming the place, otherwise a generic line is shown.
 */
export function NoAccessState({ title, description = "Ask an owner or admin for access.", action, focusTitle }: NoAccessStateProps) {
	return <ResourceEmptyState role='alert' focusTitle={focusTitle} className='border-border rounded-xl border border-dashed py-12' title={title} description={description} icon={<IconLock aria-hidden='true' />} action={action} />;
}

export type NotFoundStateProps = {
	/** "Project not found" */
	title: ReactNode;
	/** Where to go instead. */
	backHref: string;
	backLabel: string;
	description?: ReactNode;
	focusTitle?: boolean;
	/** The drawing of a page of its own, instead of the icon. */
	scene?: boolean;
};

/** An unknown resource, URL or section. Never a blank page, and no retry: retrying can't help. */
export function NotFoundState({ title, backHref, backLabel, description, focusTitle, scene = false }: NotFoundStateProps) {
	return (
		<div className='flex min-h-[50dvh] w-full items-center justify-center'>
			<ResourceEmptyState
				title={title}
				description={description}
				focusTitle={focusTitle}
				scene={scene && <EmptyBayScene />}
				icon={<IconPackageOff aria-hidden='true' />}
				action={
					<Link href={backHref} className='button button--secondary'>
						{backLabel}
					</Link>
				}
			/>
		</div>
	);
}
