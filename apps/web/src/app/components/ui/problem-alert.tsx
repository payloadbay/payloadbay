"use client";

import type { ReactNode } from "react";
import { Alert, Button, CloseButton } from "@heroui/react";
import Link from "next/link";
import { cn } from "@lib/cn";

type ProblemAlertProps = {
	/** The problem, in one line: "Most deliveries are failing". */
	title: ReactNode;
	/** The likely cause and its numbers: "106 of 107 attempts failed · the app answered HTTP 500". */
	cause?: ReactNode;
	/** The fix: one primary action. */
	action?: { label: string; href?: string; onPress?: () => void };
	secondary?: { label: string; href?: string; onPress?: () => void };
	status?: "danger" | "warning" | "accent";
	onDismiss?: () => void;
};

/**
 * An ongoing problem with the resource on screen: problem, cause, fix. This is
 * durable state, so it lives in the page. Results of the user's own actions use
 * toasts instead (see `notify`).
 *
 * Below `sm` the alert stacks: icon and text on top, the actions on their own
 * wrapping row beneath, and the dismiss button pinned to the top right, so the
 * text keeps the full width and nothing runs past the screen edge.
 */
export function ProblemAlert({ title, cause, action, secondary, status = "danger", onDismiss }: ProblemAlertProps) {
	const renderAction = (item: NonNullable<ProblemAlertProps["action"]>, primary: boolean) =>
		item.href ? (
			<Link href={item.href} className={`button button--sm ${primary ? (status === "danger" ? "button--danger-soft" : "button--secondary") : "button--ghost"} shrink-0`}>
				{item.label}
			</Link>
		) : (
			<Button size='sm' variant={primary ? (status === "danger" ? "danger-soft" : "secondary") : "ghost"} onPress={item.onPress} className='shrink-0'>
				{item.label}
			</Button>
		);

	return (
		<Alert status={status} className={cn("relative min-w-0 flex-wrap gap-x-4 gap-y-2 sm:flex-nowrap sm:items-center", onDismiss && "max-sm:pe-12")}>
			<Alert.Indicator className='shrink-0' />
			{/* h-auto: HeroUI's full-height content would size the alert before the actions wrap below on phones, so they spilled out of it. */}
			<Alert.Content className='h-auto min-w-0 flex-1 basis-0 wrap-break-word'>
				<Alert.Title>{title}</Alert.Title>
				{cause && <Alert.Description>{cause}</Alert.Description>}
			</Alert.Content>
			{(action || secondary) && (
				<div data-slot='problem-alert-actions' className='flex min-w-0 flex-wrap items-center gap-2 max-sm:basis-full max-sm:ps-10 sm:shrink-0'>
					{secondary && renderAction(secondary, false)}
					{action && renderAction(action, true)}
				</div>
			)}
			{onDismiss && <CloseButton aria-label='Dismiss' onPress={onDismiss} className='shrink-0 max-sm:absolute max-sm:end-2 max-sm:top-2' />}
		</Alert>
	);
}
