"use client";

import type { ComponentProps, CSSProperties } from "react";
import "./catalog.css";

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
export function Loader({ variant = "ring", size = "md", color = "accent", label = "Loading", className = "", ...props }: LoaderProps) {
	return (
		<span role='status' aria-label={label} className={`pb-loader ${className}`.trim()} data-variant={variant} data-size={size} data-color={color} {...props}>
			{Array.from({ length: partCount[variant] }, (_, index) => (
				<i key={index} aria-hidden='true' className='pb-loader-part' style={{ "--pb-loader-index": index } as CSSProperties} />
			))}
		</span>
	);
}
