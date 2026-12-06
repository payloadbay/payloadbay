"use client";

import type { ComponentProps } from "react";
import { motion, type TargetAndTransition, type Transition } from "motion/react";
import { usePrefersReducedMotion } from "@lib/use-prefers-reduced-motion";
import { cn } from "@lib/cn";

export const loaderVariants = ["ring", "dots", "pulse", "wave", "classic", "scan"] as const;

export const loaderSizes = ["sm", "md", "lg"] as const;

export const loaderColors = ["current", "default", "accent", "success", "warning", "danger"] as const;

export type LoaderVariant = (typeof loaderVariants)[number];

export type LoaderSize = (typeof loaderSizes)[number];

export type LoaderColor = (typeof loaderColors)[number];

const partCount: Record<LoaderVariant, number> = {
	ring: 1,
	dots: 3,
	pulse: 2,
	wave: 5,
	classic: 8,
	scan: 1,
};

export interface LoaderProps extends Omit<ComponentProps<"span">, "children" | "role" | "color"> {
	/** Visual style of the indeterminate indicator. */
	variant?: LoaderVariant;
	size?: LoaderSize;
	/** Same color set as the HeroUI Spinner, plus `default` for the muted foreground. */
	color?: LoaderColor;
	/** Accessible name announced by assistive technology. */
	label?: string;
}

/**
 * Indeterminate loading indicator for calmer states than the HeroUI Spinner (buttons, empty states,
 * page transitions). Use `Spinner` for simple cases and a determinate `ProgressBar` or
 * `ProgressCircle` when progress is known. Motion only runs when the user has not asked to reduce
 * it; otherwise each variant shows a still frame.
 */
const sizeClasses: Record<LoaderSize, string> = { sm: "text-base", md: "text-2xl", lg: "text-[2.5rem]" };

const colorClasses: Record<LoaderColor, string> = {
	current: "text-current",
	default: "text-muted",
	accent: "text-accent",
	success: "text-success",
	warning: "text-warning",
	danger: "text-danger",
};

const rootClasses: Record<LoaderVariant, string> = {
	ring: "",
	dots: "gap-[0.08em]",
	pulse: "",
	wave: "gap-[0.08em]",
	classic: "",
	scan: "h-[0.14em] w-[2em] overflow-hidden rounded-[0.07em] bg-current/20",
};

const partClasses: Record<LoaderVariant, string> = {
	ring: "size-full rounded-full border-[0.12em] border-current/20 border-t-current",
	dots: "size-[0.24em] rounded-full bg-current",
	pulse: "absolute rounded-full bg-current",
	wave: "h-full w-[0.14em] rounded-[0.07em] bg-current",
	classic: "absolute top-0 left-1/2 -ml-[0.05em] h-[0.28em] w-[0.1em] origin-[50%_0.5em] rounded-[0.05em] bg-current",
	scan: "h-full w-2/5 rounded-[inherit] bg-current",
};

/** Resting frame (shown under reduced motion) and keyframes of one part. */
function frames(variant: LoaderVariant, index: number): { still: TargetAndTransition; moving: TargetAndTransition; transition: Transition } {
	switch (variant) {
		case "ring":
			return { still: { rotate: 45 }, moving: { rotate: 405 }, transition: { duration: 0.9, ease: "linear", repeat: Infinity } };
		case "dots":
			return {
				still: { opacity: 0.4 + index * 0.3 },
				moving: { opacity: [0.3, 1, 0.3, 0.3], scale: [0.7, 1, 0.7, 0.7] },
				transition: {
					duration: 1.2,
					times: [0, 0.4, 0.8, 1],
					ease: "easeInOut",
					repeat: Infinity,
					delay: index * 0.16,
				},
			};
		case "pulse":
			return index === 0 ? { still: { opacity: 0.25, inset: "0%" }, moving: { opacity: [0.5, 0], scale: [0.3, 1] }, transition: { duration: 1.4, ease: "easeOut", repeat: Infinity } } : { still: { inset: "30%" }, moving: { scale: [1, 0.8, 1] }, transition: { duration: 1.4, ease: "easeInOut", repeat: Infinity } };
		case "wave":
			return {
				still: { scaleY: 1 - (index - 2) * (index - 2) * 0.15 },
				moving: { scaleY: [0.35, 1, 0.35] },
				transition: {
					duration: 1.1,
					ease: "easeInOut",
					repeat: Infinity,
					delay: index * 0.12,
				},
			};
		case "classic":
			return {
				still: { rotate: index * 45, opacity: 1 - index * 0.11 },
				moving: { opacity: [1, 0.15] },
				transition: {
					duration: 1,
					ease: "linear",
					repeat: Infinity,
					delay: index * -0.125,
				},
			};
		case "scan":
			return { still: { x: "75%" }, moving: { x: ["-100%", "250%"] }, transition: { duration: 1.4, ease: "easeInOut", repeat: Infinity } };
	}
}

export function Loader({ variant = "ring", size = "md", color = "accent", label = "Loading", className = "", ...props }: LoaderProps) {
	const reduced = usePrefersReducedMotion();

	return (
		<span role='status' aria-label={label} className={cn("relative inline-flex size-[1em] flex-none items-center justify-center", sizeClasses[size], colorClasses[color], rootClasses[variant], className)} data-variant={variant} data-size={size} data-color={color} {...props}>
			{Array.from({ length: partCount[variant] }, (_, index) => {
				const { still, moving, transition } = frames(variant, index);

				return <motion.i key={index} aria-hidden='true' data-loader-part='' className={cn("block box-border", partClasses[variant])} initial={still} animate={reduced ? still : { ...still, ...moving }} transition={reduced ? { duration: 0 } : transition} />;
			})}
		</span>
	);
}
