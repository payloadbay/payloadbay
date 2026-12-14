"use client";

import type { CSSProperties, ReactNode } from "react";
import { Card, Separator, Skeleton } from "@heroui/react";
import { IconMail } from "@tabler/icons-react";
import { usePrefersReducedMotion } from "@lib/use-prefers-reduced-motion";
import { cn } from "@lib/cn";

/**
 * Building blocks shared by the signed-out cards (sign-in, setup, onboarding,
 * invitation), so all of them read as one family inside `AuthFrame`.
 */

/** Tone of the status icon tile on result cards: done (success), needs attention (warning) or nothing known (neutral). */
export type AuthIconTone = "success" | "warning" | "neutral";

const iconToneClasses: Record<AuthIconTone, string> = {
	success: "bg-success-soft text-success",
	warning: "bg-warning-soft text-warning",
	neutral: "bg-default text-muted",
};

type AuthHeaderProps = {
	title: ReactNode;
	description?: ReactNode;
	/** A status icon tile above the title (result cards such as "already set up"). */
	icon?: ReactNode;
	iconTone?: AuthIconTone;
	/** A line above the title: the setup step meter or the invitation context. */
	lead?: ReactNode;
	centered?: boolean;
};

export function AuthHeader({ title, description, icon, iconTone = "neutral", lead, centered = false }: AuthHeaderProps) {
	return (
		<Card.Header className={cn("flex min-w-0 flex-col gap-1.5", centered && "items-center text-center")}>
			{lead}
			{icon && <span className={cn("mb-2.5 grid size-12 place-items-center rounded-[0.875rem]", iconToneClasses[iconTone])}>{icon}</span>}
			<h1 className='text-xl leading-7 font-semibold tracking-tight'>{title}</h1>
			{description && <Card.Description className='text-sm'>{description}</Card.Description>}
		</Card.Header>
	);
}

type IdentityRowProps = {
	email: string;
	icon?: ReactNode;
	/** Quiet text after the address ("signed in"). */
	note?: ReactNode;
	/** One small action at the end ("Change"). */
	action?: ReactNode;
	disabled?: boolean;
};

/** The address a code goes to (or the account in use), as a pill with one optional action. */
/** An email address truncated in the middle: the start of the local part and the whole domain stay visible, the full value is in the tooltip. */
export function EmailText({ email, className }: { email: string; className?: string }) {
	const at = email.lastIndexOf("@");
	if (at <= 0)
		return (
			<span className={cn("min-w-0 truncate", className)} title={email}>
				{email}
			</span>
		);

	return (
		<span className={cn("flex min-w-0", className)} title={email}>
			<span className='min-w-[3ch] truncate'>{email.slice(0, at)}</span>
			<span className='max-w-[70%] shrink-0 truncate'>{email.slice(at)}</span>
		</span>
	);
}

export function IdentityRow({ email, icon, note, action, disabled = false }: IdentityRowProps) {
	return (
		<div className={cn("bg-surface-secondary flex min-h-11 min-w-0 items-center gap-2.5 rounded-full py-1.5 pr-1.5 pl-3.5", disabled && "opacity-60")}>
			<span aria-hidden='true' className='text-muted flex shrink-0'>
				{icon ?? <IconMail size={16} />}
			</span>
			<span className='flex min-w-0 flex-1 items-baseline gap-1.5 text-sm'>
				<EmailText email={email} className='font-medium' />
				{note && <span className='text-muted shrink-0 text-xs'>· {note}</span>}
			</span>
			{action}
		</div>
	);
}

/** A labelled divider between the primary method and the alternatives. */
export function OrSeparator({ label = "or" }: { label?: string }) {
	return (
		<div className='text-muted flex items-center gap-3 text-xs'>
			<Separator className='flex-1' />
			<span className='shrink-0'>{label}</span>
			<Separator className='flex-1' />
		</div>
	);
}

/** Compact progress for a short flow: "Step 2 of 3 · Owner account" and one thin bar per step. */
export function StepMeter({ step, total, label }: { step: number; total: number; label: string }) {
	return (
		<div className='mb-3.5 flex flex-col gap-2' role='progressbar' aria-valuemin={1} aria-valuemax={total} aria-valuenow={step} aria-valuetext={`Step ${step} of ${total}, ${label}`}>
			<div className='text-muted flex items-baseline justify-between gap-3 text-xs tabular-nums'>
				<span className='shrink-0'>
					Step <b className='text-foreground font-medium'>{step}</b> of {total}
				</span>
				<span className='min-w-0 truncate'>{label}</span>
			</div>
			<div aria-hidden='true' className='grid grid-cols-[repeat(var(--steps),minmax(0,1fr))] gap-1' style={{ "--steps": total } as CSSProperties}>
				{Array.from({ length: total }, (_, index) => (
					<span key={index} className={cn("h-1 rounded-full", index + 1 < step ? "bg-accent" : index + 1 === step ? "bg-[linear-gradient(90deg,var(--accent)_50%,var(--default)_50%)]" : "bg-default")} />
				))}
			</div>
		</div>
	);
}

/** Placeholder in the final card layout while a status check runs. */
export function AuthCardSkeleton({ label = "Loading…", fields = 1 }: { label?: string; fields?: number }) {
	const reduced = usePrefersReducedMotion();

	const animation = reduced ? "none" : undefined;

	return (
		<div role='status' aria-busy='true' className='flex flex-col gap-5'>
			<span className='sr-only'>{label}</span>
			<div aria-hidden='true' className='flex flex-col gap-2'>
				<Skeleton animationType={animation} className='h-7 w-2/3 rounded-lg' />
				<Skeleton animationType={animation} className='h-4 w-1/2 rounded-lg' />
			</div>
			{Array.from({ length: fields }, (_, index) => (
				<div key={index} aria-hidden='true' className='flex flex-col gap-1.5'>
					<Skeleton animationType={animation} className='h-4 w-28 rounded-lg' />
					<Skeleton animationType={animation} className='h-10 w-full rounded-xl' />
				</div>
			))}
			<Skeleton aria-hidden='true' animationType={animation} className='h-10 w-full rounded-full' />
		</div>
	);
}
