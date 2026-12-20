"use client";

import Link from "next/link";
import Image from "next/image";
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Card } from "@heroui/react";
import { cn } from "@lib/cn";
import { useInstanceLinks } from "@lib/app-providers";

/** What the instance footer says about this instance: set up (green), not set up yet (amber) or unreachable (red). */
export type InstanceState = "ready" | "pending" | "unavailable";

const instanceStateLabels: Record<InstanceState, string> = {
	ready: "",
	pending: "Not set up",
	unavailable: "Unavailable",
};

const instanceStateDots: Record<InstanceState, string> = {
	ready: "bg-success ring-success/20",
	pending: "bg-warning ring-warning/20",
	unavailable: "bg-danger ring-danger/20",
};

const InstanceStateContext = createContext<(state: InstanceState) => void>(() => {});

/** Lets a signed-out page set the footer dot (setup marks the instance "Not set up" or "Unavailable"). */
export function useInstanceState(state: InstanceState) {
	const setState = useContext(InstanceStateContext);

	useEffect(() => {
		setState(state);

		return () => setState("ready");
	}, [setState, state]);
}

function subscribeToNothing() {
	return () => {};
}

/**
 * The one signed-out frame: the logo above one card that changes in place, and
 * the instance footer (host and status dot), so people running several
 * instances can tell which one they are on, plus the status page link on the hosted service.
 * Pages render only the card content.
 */
export function AuthFrame({ children }: { children: ReactNode }) {
	const [state, setState] = useState<InstanceState>("ready");

	const host = useSyncExternalStore(
		subscribeToNothing,
		() => window.location.host,
		() => "",
	);

	const label = instanceStateLabels[state];

	const { statusUrl } = useInstanceLinks();

	return (
		<InstanceStateContext value={setState}>
			<main className='mx-auto flex w-full max-w-md flex-1 flex-col items-center px-5 pt-14 pb-6 sm:pt-20'>
				<Link href='/' className='mb-7 block' aria-label='Payload Bay home'>
					<Image src='/brand/payloadbay-logo-dark-transparent.svg' alt='Payload Bay' width={136} height={30} priority />
				</Link>
				<Card className='w-full gap-5 px-6 pt-7 pb-6'>{children}</Card>
				<footer className='text-muted mt-auto flex min-h-5 max-w-full min-w-0 items-center gap-2 pt-8 text-xs'>
					{host && (
						<>
							{/* The dot only marks a problem; a reachable instance needs no unexplained green light. */}
							{state !== "ready" && <span aria-hidden='true' className={cn("size-1.5 shrink-0 rounded-full ring-3", instanceStateDots[state])} />}
							<code className='text-foreground/80 min-w-0 truncate font-mono text-[0.71875rem]' title={host}>
								{host}
							</code>
							{label && <span className='shrink-0'>· {label}</span>}
						</>
					)}
					{statusUrl && (
						<>
							{host && <span aria-hidden='true'>·</span>}
							<a href={statusUrl} target='_blank' rel='noreferrer' className='hover:text-foreground shrink-0 underline-offset-2 hover:underline'>
								Status
							</a>
						</>
					)}
				</footer>
			</main>
		</InstanceStateContext>
	);
}
