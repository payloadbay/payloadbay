import { twMerge } from "tailwind-merge";

type ClassValue = string | false | null | undefined;

/** Join Tailwind class names, drop falsy entries and let the last conflicting utility win. */
export function cn(...values: ClassValue[]) {
	return twMerge(values.filter(Boolean).join(" "));
}
