"use client";

import type { ReactNode } from "react";
import { Button, Card } from "@heroui/react";
import { IconActivity, IconChevronRight, IconLink, IconPlayerPlay } from "@tabler/icons-react";
import Link from "next/link";
import { NoAccessState } from "@components/ui/page-state";
import { notify } from "@lib/feedback";

type RestrictedSectionProps = {
	/** "You can't read this route's code" */
	title: string;
	/** The permission that's missing, in words: "Read code". */
	permission: string;
	/** Where the permission is granted: "Clipify". */
	scopeName: string | null;
	/** Hide the "You can still" link to the section the user is on. */
	hide?: "playground";
	/** Metadata the user may still see. */
	children?: ReactNode;
};

/**
 * A section of the route the user can't open: names the missing permission, who can
 * grant it and what remains possible. Never a dead end or a blank page.
 */
export function RestrictedSection({ title, permission, scopeName, hide, children }: RestrictedSectionProps) {
	async function copyLink() {
		try {
			await navigator.clipboard.writeText(location.href);
			notify.done("Page link copied", { description: "Send it to a project owner or admin with your request." });
		} catch {
			notify.failed("Couldn't copy the link", { description: "Copy it from the address bar instead." });
		}
	}

	return (
		<div className='grid min-w-0 items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_336px]'>
			<NoAccessState
				title={title}
				description={`This needs the ${permission} permission${scopeName ? ` in ${scopeName}` : ""}. A project owner or admin can grant it.`}
				action={
					<Button variant='secondary' onPress={() => void copyLink()}>
						<IconLink size={16} aria-hidden='true' />
						Copy page link
					</Button>
				}
			/>
			<Card className='min-w-0'>
				<Card.Header>
					<Card.Title>You can still</Card.Title>
				</Card.Header>
				<Card.Content className='flex flex-col gap-1'>
					{hide !== "playground" && <StillLink href='?section=playground' icon={<IconPlayerPlay size={18} aria-hidden='true' />} title='Send a request in Playground' detail='See how the current version responds' />}
					<StillLink href='?section=events' icon={<IconActivity size={18} aria-hidden='true' />} title='Inspect events' detail='Results and logs for each event' />
					{children}
				</Card.Content>
			</Card>
		</div>
	);
}

type StillLinkProps = {
	href: string;
	icon: ReactNode;
	title: string;
	detail: string;
};

function StillLink({ href, icon, title, detail }: StillLinkProps) {
	return (
		<Link href={href} className='hover:bg-surface-secondary -mx-2 flex min-w-0 items-center gap-3 rounded-xl px-2 py-2'>
			<span className='text-muted shrink-0'>{icon}</span>
			<span className='flex min-w-0 flex-1 flex-col'>
				<span className='truncate text-sm font-medium'>{title}</span>
				<span className='text-muted truncate text-xs'>{detail}</span>
			</span>
			<IconChevronRight size={16} aria-hidden='true' className='text-muted shrink-0' />
		</Link>
	);
}
