"use client";

import Link from "next/link";
import Image from "next/image";
import type { ReactNode } from "react";
import { Card } from "@heroui/react";

/**
 * The one signed-out frame: centered column and logo card.
 * Pages render only their card content (header, content, footer).
 */
export function AuthFrame({ children }: { children: ReactNode }) {
	return (
		<main className='mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-5 py-10 sm:py-16'>
			<Card className='w-full gap-6 p-6 sm:p-8'>
				<Link href='/' className='mx-auto block' aria-label='Payload Bay home'>
					<Image src='/brand/payloadbay-logo-dark-transparent-padded.svg' alt='Payload Bay' width={240} height={53} priority />
				</Link>
				{children}
			</Card>
		</main>
	);
}
