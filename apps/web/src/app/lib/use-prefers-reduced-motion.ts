import { useSyncExternalStore } from "react";

const query = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void) {
	const media = window.matchMedia(query);

	media.addEventListener("change", onChange);

	return () => media.removeEventListener("change", onChange);
}

/** Live `prefers-reduced-motion` state; unlike a one-time read it follows the system setting while mounted. */
export function usePrefersReducedMotion() {
	return useSyncExternalStore(
		subscribe,
		() => window.matchMedia(query).matches,
		() => false,
	);
}
