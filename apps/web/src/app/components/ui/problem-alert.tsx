"use client";

import type { ReactNode } from "react";
import { Alert, Button, CloseButton } from "@heroui/react";
import Link from "next/link";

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
		<Alert status={status} className='items-center'>
			<Alert.Indicator />
			<Alert.Content className='min-w-0'>
				<Alert.Title>{title}</Alert.Title>
				{cause && <Alert.Description>{cause}</Alert.Description>}
			</Alert.Content>
			{(action || secondary) && (
				<div className='flex shrink-0 flex-wrap items-center gap-2'>
					{secondary && renderAction(secondary, false)}
					{action && renderAction(action, true)}
				</div>
			)}
			{onDismiss && <CloseButton aria-label='Dismiss' onPress={onDismiss} />}
		</Alert>
	);
}
