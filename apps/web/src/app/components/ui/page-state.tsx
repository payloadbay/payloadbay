"use client";

import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { Button, Skeleton, Spinner } from "@heroui/react";
import { IconAlertTriangle, IconLock } from "@tabler/icons-react";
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
};

/**
 * Placeholder with the shape of a table while rows load. Row height is fixed so the real table
 * does not shift the page. The labelled status region is the only content assistive technology reads.
 */
export function TableSkeleton({ label = "Loading…", rows = 5, columns = 3, className = "" }: TableSkeletonProps) {
	const template = { "--columns": `minmax(0, 1.6fr) repeat(${Math.max(columns - 1, 0)}, minmax(0, 1fr))` } as CSSProperties;

	return (
		<div role='status' aria-live='polite' aria-busy='true' className={`w-full ${className}`}>
			<span className='sr-only'>{label}</span>
			<div aria-hidden='true' className='border-border bg-surface flex flex-col overflow-hidden rounded-xl border'>
				<div className='border-border grid h-10 grid-cols-(--columns) items-center gap-4 border-b px-4' style={template}>
					{Array.from({ length: columns }, (_, column) => (
						<Bone key={column} className='h-3 w-2/5 rounded' />
					))}
				</div>
				{Array.from({ length: rows }, (_, row) => (
					<div key={row} className='border-border grid h-12 grid-cols-(--columns) items-center gap-4 border-b px-4 last:border-b-0' style={template}>
						{Array.from({ length: columns }, (_, column) => (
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
	description: ReactNode;
	icon?: ReactNode;
	action?: ReactNode;
	/** Drop the dashed frame when the state already sits inside a card. */
	bare?: boolean;
	className?: string;
};

/** Nothing to show yet: states what is missing and, when possible, how to create it. */
export function EmptyState({ title, description, icon, action, bare = false, className = "" }: EmptyStateProps) {
	return <ResourceEmptyState className={`${bare ? "" : "border-border rounded-xl border border-dashed py-12"} ${className}`} title={title} description={description} icon={icon} action={action} />;
}

export type ErrorStateProps = {
	title: ReactNode;
	description?: ReactNode;
	onRetry?: () => void;
	retryLabel?: string;
	size?: PageStateSize;
};

/**
 * Failed load with a recovery action. The failure is explained once, here; callers must not
 * also raise a toast for the same load error.
 */
export function ErrorState({ title, description, onRetry, retryLabel = "Retry", size = "panel" }: ErrorStateProps) {
	return (
		<div role='alert' className={`flex w-full items-center justify-center ${heights[size]}`}>
			<ResourceEmptyState
				title={title}
				description={description ?? "Check your connection and try again."}
				icon={<IconAlertTriangle aria-hidden='true' className='text-danger' />}
				action={
					onRetry && (
						<Button variant='secondary' onPress={onRetry}>
							{retryLabel}
						</Button>
					)
				}
			/>
		</div>
	);
}

export type NoAccessStateProps = {
	title: ReactNode;
	description: ReactNode;
	action?: ReactNode;
};

/** The signed-in user lacks the permission for this page. Not a failure, so no retry. */
export function NoAccessState({ title, description, action }: NoAccessStateProps) {
	return <ResourceEmptyState role='alert' className='border-border rounded-xl border border-dashed py-12' title={title} description={description} icon={<IconLock aria-hidden='true' />} action={action} />;
}
