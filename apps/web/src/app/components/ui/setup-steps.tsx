"use client";

import type { CSSProperties, ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cn } from "@lib/cn";

export interface SetupStep {
	id: string;
	title: ReactNode;
	description?: ReactNode;
	isDisabled?: boolean;
}

export type SetupStepsProps = {
	currentStep: number;
	items: Array<string | SetupStep>;
	orientation?: "horizontal" | "vertical";
	onStepChange?: (step: number) => void;
	size?: "sm" | "md" | "lg";
	reduceMotion?: boolean;
	className?: string;
	style?: CSSProperties;
};

export function SetupSteps({ currentStep, items, size = "md", reduceMotion, className = "", style, orientation = "horizontal", onStepChange }: SetupStepsProps) {
	const systemReduced = useReducedMotion();

	const reduced = reduceMotion ?? Boolean(systemReduced);
	const duration = reduced ? 0 : 0.3;

	return (
		<ol aria-label='Setup progress' className={cn("relative m-0 flex list-none p-0", size === "sm" ? "[--indicator:22px]" : size === "lg" ? "[--indicator:36px]" : "[--indicator:28px]", orientation === "vertical" && "flex-col items-stretch gap-0", className)} style={style} data-size={size} data-orientation={orientation} data-motion={reduced ? "reduced" : "enabled"}>
			{items.map((item, index) => {
				const step = typeof item === "string" ? { id: item, title: item } : item;
				const title = step.title;
				const progress = Math.min(1, Math.max(0, currentStep - index));
				const complete = index < Math.floor(currentStep);
				const active = index === Math.floor(currentStep);

				return (
					<li key={step.id} aria-current={active ? "step" : undefined} className={cn("relative z-1 flex min-w-0 flex-1 flex-col items-center gap-1.5", orientation === "vertical" && "min-h-18 flex-row items-start justify-start gap-3")}>
						{index < items.length - 1 && (
							<span aria-hidden='true' className={cn("bg-separator absolute overflow-hidden", orientation === "vertical" ? "top-7 left-[13px] h-[calc(100%-28px)] w-0.5" : "top-[calc(var(--indicator)/2-1px)] left-[calc(50%+var(--indicator)/2)] h-0.5 w-[calc(100%-var(--indicator))]")}>
								<span data-step-fill='' className={cn("block size-full bg-(--pb-step-accent,var(--accent)) transition-transform duration-300 ease-[ease]", orientation === "vertical" ? "origin-top scale-y-(--progress)" : "origin-left scale-x-(--progress)")} style={{ "--progress": progress } as CSSProperties} />
							</span>
						)}
						<motion.span
							data-step-indicator=''
							className={cn("flex size-(--indicator) items-center justify-center rounded-full border-2 text-[12px] focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-focus aria-disabled:cursor-not-allowed aria-disabled:opacity-50 [&>span]:flex [&>span]:items-center [&>span]:justify-center", onStepChange && !step.isDisabled && "cursor-pointer")}
							role={onStepChange ? "button" : undefined}
							tabIndex={onStepChange && !step.isDisabled ? 0 : undefined}
							aria-disabled={step.isDisabled || undefined}
							aria-label={onStepChange ? `Go to step ${index + 1}` : undefined}
							onClick={() => {
								if (!step.isDisabled) onStepChange?.(index);
							}}
							onKeyDown={(event) => {
								if (onStepChange && !step.isDisabled && (event.key === "Enter" || event.key === " ")) {
									event.preventDefault();
									onStepChange(index);
								}
							}}
							initial={false}
							animate={{
								backgroundColor: complete ? "var(--pb-step-accent, var(--accent))" : "var(--surface)",
								borderColor: complete || active ? "var(--pb-step-accent, var(--accent))" : "var(--border)",
								scale: complete && !reduced ? [1, 1.12, 1] : 1,
								color: complete ? "var(--pb-step-foreground, var(--accent-foreground))" : active ? "var(--pb-step-accent, var(--accent))" : "var(--muted)",
							}}
							transition={{ duration }}
						>
							<AnimatePresence mode='wait' initial={false}>
								<motion.span key={complete ? "complete" : "number"} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: duration / 4 }}>
									{complete ? (
										<svg width='14' height='14' viewBox='0 0 16 16' aria-label='Completed'>
											<motion.path d='M3 8.5 6.5 12 13 4' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' initial={{ pathLength: reduced ? 1 : 0 }} animate={{ pathLength: 1 }} transition={{ duration }} />
										</svg>
									) : (
										index + 1
									)}
								</motion.span>
							</AnimatePresence>
						</motion.span>
						<span data-step-title='' className={cn("text-xs transition-colors duration-300", complete || active ? "text-foreground font-medium" : "text-muted", orientation === "vertical" && "pt-1.5 text-start")}>
							{title}
							{step.description && <span className='text-muted mt-1 block font-normal'>{step.description}</span>}
						</span>
					</li>
				);
			})}
		</ol>
	);
}
