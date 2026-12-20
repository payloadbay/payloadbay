"use client";

import type { ReactNode } from "react";
import { labelVariants } from "@heroui/styles";
import { Text } from "react-aria-components";

/**
 * The name of a list option that also has a description. Inside a Select, HeroUI's `Label` would take the select's own label slot and leave the select unnamed, so the option names itself through its label slot instead.
 */
export function OptionLabel({ children }: { children: ReactNode }) {
	return (
		<Text slot='label' className={labelVariants()}>
			{children}
		</Text>
	);
}
