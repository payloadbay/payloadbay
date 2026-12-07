import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

// React only runs effects and state updates inside act() when it knows it is in a test environment.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });

// happy-dom rejects `finished` when an animation is cancelled on unmount; browsers do not treat that as an error.
const animate = Element.prototype.animate;
Element.prototype.animate = function (this: Element, ...args: Parameters<Element["animate"]>) {
	const animation = animate.apply(this, args);
	animation.finished.catch(() => undefined);
	animation.ready.catch(() => undefined);

	return animation;
};

const mounted = new Set<{ root: Root; container: HTMLElement }>();

/** Render into a detached happy-dom container. Call `cleanup()` (or use `afterEach(cleanup)`) to unmount. */
export async function render(element: ReactElement) {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	const entry = { root, container };
	mounted.add(entry);
	await act(async () => {
		root.render(element);
	});

	return {
		container,
		rerender: (next: ReactElement) =>
			act(async () => {
				root.render(next);
			}),
	};
}

export async function cleanup() {
	for (const entry of mounted) {
		await act(async () => entry.root.unmount());
		entry.container.remove();
	}

	mounted.clear();
}

export { act };
