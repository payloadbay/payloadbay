"use client";

import { createContext, useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChangeKind } from "@domain/changes";

type LiveKind = ChangeKind | "resync-required";
type Listener = () => void;
type LiveState = {
	status: "connecting" | "connected" | "reconnecting" | "offline";
	subscribe: (kind: LiveKind, listener: Listener) => () => void;
};

const kinds: LiveKind[] = ["event.recorded", "event.accepted", "events.pruned", "execution.changed", "attempt.completed", "configuration.changed", "health.changed", "notification.changed", "resync-required"];
const Context = createContext<LiveState | null>(null);

/** One credentialed stream per mounted dashboard; consumers fetch their own authorized data. */
export function LiveSubscription({ instanceId, onReconnect, children }: { instanceId: string; onReconnect: () => Promise<void>; children: ReactNode }) {
	const listeners = useRef(new Map<LiveKind, Set<Listener>>());

	const [status, setStatus] = useState<LiveState["status"]>("connecting");

	const subscribe = useCallback((kind: LiveKind, listener: Listener) => {
		let group = listeners.current.get(kind);
		if (!group) {
			group = new Set();
			listeners.current.set(kind, group);
		}

		group.add(listener);

		return () => {
			group.delete(listener);
		};
	}, []);

	const reconnect = useEffectEvent(() => {
		void onReconnect();
	});

	useEffect(() => {
		const source = new EventSource("/api/v1/changes?scopeType=accessible&scopeId=" + encodeURIComponent(instanceId));
		let opened = false;
		let failures = 0;

		const notify = (kind: LiveKind) => {
			for (const listener of listeners.current.get(kind) ?? []) listener();
		};

		source.onopen = () => {
			failures = 0;
			setStatus("connected");
			if (opened) {
				notify("resync-required");
				reconnect();
			}

			opened = true;
		};

		// The browser keeps retrying; after a few failures in a row say the view is not live instead of an endless "Reconnecting…".
		source.onerror = (event) => {
			failures += 1;
			if (failures === 3) console.warn("Live updates unavailable; the page refreshes when it reconnects.", event);
			setStatus(failures >= 3 ? "offline" : "reconnecting");
		};

		for (const kind of kinds) source.addEventListener(kind, () => notify(kind));

		return () => source.close();
	}, [instanceId]);

	const value = useMemo(() => ({ status, subscribe }), [status, subscribe]);

	return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useLiveSubscription() {
	const value = useContext(Context);

	if (!value) throw Error("Dashboard live subscription is unavailable");

	return value;
}
