"use client";

import { Suspense } from "react";
import { usePathname } from "next/navigation";
import { NotFoundState } from "@components/ui/page-state";
import { DashboardProvider } from "./dashboard-context";
import { DashboardShell } from "./dashboard-shell";

/** Addresses that belong to programs: an unknown one keeps the plain page and loads nothing. */
function isProgramPath(pathname: string | null) {
	return !pathname || /^\/(api|ingress)(\/|$)/.test(pathname);
}

/**
 * An address that matches no page. Everyone gets the plain page first, the only thing the server ever sends for it. Once the
 * browser knows that the visitor is signed in, the same message moves into the dashboard with its sidebar. Someone who
 * isn't signed in keeps the plain page.
 */
export function NotFoundScreen({ preview = false }: { preview?: boolean }) {
	const pathname = usePathname();

	const plain = (
		<div className='flex min-h-dvh w-full items-center justify-center'>
			<NotFoundState scene title='This bay is empty' description="There's no page here. The link may be old or mistyped." backHref='/' backLabel='Go to Payload Bay' focusTitle />
		</div>
	);

	if (isProgramPath(pathname)) return plain;

	return (
		<Suspense fallback={plain}>
			<DashboardProvider signedOut={plain}>
				<DashboardShell preview={preview}>
					<NotFoundState scene title='This bay is empty' description="There's no page here. The link may be old or mistyped." backHref='/' backLabel='Back to overview' focusTitle />
				</DashboardShell>
			</DashboardProvider>
		</Suspense>
	);
}
