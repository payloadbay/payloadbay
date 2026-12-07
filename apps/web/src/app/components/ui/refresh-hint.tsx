"use client";

import { Spinner } from "@heroui/react";
import { cn } from "@lib/cn";

type RefreshHintProps = {
	/** True while earlier data is on screen and a fresh copy is loading (`useApiResource().isRefreshing`). */
	isRefreshing: boolean;
	className?: string;
};

/** "Updating…" next to a page title while cached data refreshes. Takes no space when idle; the live region stays mounted so the change is announced. */
export function RefreshHint({ isRefreshing, className }: RefreshHintProps) {
	return (
		<span role='status' aria-live='polite' className={cn("text-muted inline-flex h-5 items-center gap-1.5 overflow-hidden text-xs whitespace-nowrap transition-opacity", isRefreshing ? "w-auto opacity-100" : "w-0 opacity-0", className)}>
			{isRefreshing && (
				<>
					<Spinner size='sm' color='current' className='size-3' />
					Updating…
				</>
			)}
		</span>
	);
}
