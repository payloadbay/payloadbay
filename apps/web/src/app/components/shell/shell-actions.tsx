"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

type ShellActionsSlot = {
	target: HTMLElement | null;
	setTarget: (element: HTMLElement | null) => void;
};

const ShellActionsContext = createContext<ShellActionsSlot | null>(null);

/** Lets a full page editor put its own actions into the shell's top bar instead of a second bar of its own. */
export function ShellActionsProvider({ children }: { children: ReactNode }) {
	const [target, setTarget] = useState<HTMLElement | null>(null);

	const value = useMemo(() => ({ target, setTarget }), [target]);

	return <ShellActionsContext.Provider value={value}>{children}</ShellActionsContext.Provider>;
}

/** The place in the top bar where a page's actions appear. Takes no room while no page fills it. */
export function ShellActionsTarget({ className }: { className?: string }) {
	const slot = useContext(ShellActionsContext);

	return <div ref={slot?.setTarget} className={className} />;
}

/**
 * Renders the page's actions in the shell's top bar. Outside the shell (tests, a page rendered on its own) they
 * render in place, so they are never lost.
 */
export function ShellActions({ children, fallbackClassName }: { children: ReactNode; fallbackClassName?: string }) {
	const slot = useContext(ShellActionsContext);

	if (!slot) return <div className={fallbackClassName}>{children}</div>;
	if (!slot.target) return null;

	return createPortal(children, slot.target);
}
