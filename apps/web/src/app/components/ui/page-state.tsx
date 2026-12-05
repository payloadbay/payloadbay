"use client";

import type { ReactNode } from "react";
import { Button, Spinner } from "@heroui/react";
import { IconAlertTriangle, IconLock } from "@tabler/icons-react";
import { Loader } from "@components/ui/loader";
import { ResourceEmptyState } from "@components/ui/resource-empty-state";

export type PageStateSize = "panel" | "page" | "screen";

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
