"use client";

import Link from "next/link";
import { ErrorState } from "@components/ui/page-state";
import { CopyableValue } from "@components/ui/copyable-value";

/**
 * The page shown when rendering failed: what to do, a reference to quote to an admin and a way out.
 * Shared by the route error page and the root error page.
 */
export function AppErrorScreen({ digest, reset }: { digest?: string; reset: () => void }) {
	return (
		<div className='flex min-h-dvh w-full flex-col items-center justify-center gap-3 px-4'>
			<ErrorState
				scene
				title='We dropped this page'
				description={digest ? "Something went wrong while loading it. Try again. If it keeps happening, share the reference below with your admin." : "Something went wrong while loading it. Try again. If it keeps happening, tell your admin what you were doing."}
				onRetry={reset}
				secondaryAction={
					<Link href='/' className='button button--tertiary'>
						Go to Overview
					</Link>
				}
				focusTitle
			/>
			{digest && (
				<div className='text-muted flex max-w-full min-w-0 items-center gap-1.5 text-xs'>
					<span className='shrink-0'>Reference</span>
					<CopyableValue value={digest} label='Reference' tail={6} />
				</div>
			)}
		</div>
	);
}
