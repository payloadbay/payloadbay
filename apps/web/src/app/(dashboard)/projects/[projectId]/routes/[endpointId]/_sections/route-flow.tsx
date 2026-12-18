"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button, Spinner, Tooltip } from "@heroui/react";
import { IconCopy, IconHistory, IconTrash } from "@tabler/icons-react";
import { useRouter, useSearchParams } from "next/navigation";
import { nodeTitle, type FlowDefinition, type FlowNode } from "@contracts/flow";
import type { FlowTestResult } from "@contracts/flow-test";
import type { Permission } from "@contracts/permissions";
import { FlowBanner, FlowDock, FlowPicker } from "@components/flow/flow-bars";
import { FlowCanvas, FlowList } from "@components/flow/flow-canvas";
import { RunPanel } from "@components/flow/flow-run-panel";
import { FlowDialog } from "@components/flow/flow-dialog";
import { deletable, deletedWith, deleteNode, duplicable, duplicateNode, fingerprint, flowChanges, insertNode, nodeById, same, setupTasks, updateNode, webhookOf, type AddableKind, type FlowResources } from "@components/flow/flow-model";
import { decodeBody, exampleRequest, resultKey, resultLine, runFlow, runFromTest, type FlowRequest, type FlowRun, type FlowScope, type RequestPayload, type StepResult } from "@components/flow/flow-run";
import { type Connection, type Destination, type FlowEnv, type SetupPage } from "@components/flow/flow-setup";
import { PublishDialog, VersionsPanel, type PublishProblem } from "@components/flow/flow-versions";
import { attemptResult, deliveryFailureOf, detailStatus, failureReasonLabel, latestRunAttempts, type EventDetailData } from "@components/events/event-model";
import { ShellActions } from "@components/shell/shell-actions";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { useUnsavedChanges } from "@components/unsaved-changes";
import { isEditableTarget, useGlobalKeys } from "@components/ui/use-shortcuts";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { cn } from "@lib/cn";
import { formatTime, pluralize } from "@lib/format";
import { RestrictedSection } from "./restricted-section";
import { publishedDrafts, publishedFlowOf, type PublishedSource, type RouteWorkspace } from "./route-types";

type EventItem = {
	id: string;
	receivedAt: string;
	method: string | null;
	bodyBytes: number;
	responseStatus: number | null;
};

type Payload = { originalBody: string; headers: Record<string, string>; contentType: string };

type TestRecord = { requestId: string; definition: string; result: FlowTestResult };

const phoneQuery = "(max-width: 759px)";

function usePhone() {
	return useSyncExternalStore(
		(onChange) => {
			const query = window.matchMedia(phoneQuery);
			query.addEventListener("change", onChange);

			return () => query.removeEventListener("change", onChange);
		},
		() => window.matchMedia(phoneQuery).matches,
		() => false,
	);
}

const fromBase64 = (value: string) => new TextDecoder().decode(Uint8Array.from(atob(value), (character) => character.charCodeAt(0)));

function toPayload(event: EventItem, payload: Payload): RequestPayload {
	const text = fromBase64(payload.originalBody);

	return {
		body: decodeBody(text),
		text,
		headers: payload.headers ?? {},
		contentType: payload.contentType,
		method: event.method ?? "POST",
	};
}

const toRequest = (event: EventItem): FlowRequest => ({
	id: event.id,
	kind: "event",
	receivedAt: event.receivedAt,
	method: event.method ?? "POST",
	bytes: event.bodyBytes,
	status: event.responseStatus,
	payload: null,
});

const failure = (cause: unknown) => (cause instanceof Error ? cause.message : "Try again in a moment.");

const listenLimit = 10 * 60 * 1000;

/** The flow editor: the canvas, the node dialogs, testing with real requests, versions and publishing. */
export function RouteFlow({ workspace }: { workspace: RouteWorkspace }) {
	const { route, projectId, endpointId, can } = workspace;
	const flowWorkspace = workspace.flow;

	const router = useRouter();
	const search = useSearchParams();
	const phone = usePhone();

	// Toasts sit just above the test bar instead of covering it, wherever the bar is and however tall it gets.
	const [dockElement, setDockElement] = useState<HTMLDivElement | null>(null);

	useEffect(() => {
		const root = document.documentElement;
		if (!dockElement) return;

		const place = () => {
			const { top } = dockElement.getBoundingClientRect();
			root.style.setProperty("--toast-offset", `${Math.max(16, Math.round(window.innerHeight - top + 12))}px`);
		};

		place();
		const observer = new ResizeObserver(place);
		observer.observe(dockElement);
		window.addEventListener("resize", place);

		return () => {
			observer.disconnect();
			window.removeEventListener("resize", place);
			root.style.removeProperty("--toast-offset");
		};
	}, [dockElement]);

	// ---------- resources ----------
	const [connections, setConnections] = useState<Connection[] | null>(null);
	const [secrets, setSecrets] = useState<string[] | null>(null);
	const [destinations, setDestinations] = useState<Destination[] | null>(null);

	const [resourceLoads, setResourceLoads] = useState(0);

	const reloadResources = useCallback(async () => {
		const [channels, secretRows, groups] = await Promise.allSettled([api<Connection[]>(`/projects/${projectId}/alert-channels`), api<{ name: string; revoked_at: string | null }[]>(`/secrets?scopeType=project&scopeId=${projectId}`), api<Destination[]>(`/projects/${projectId}/target-groups`)]);
		// What didn't load stays unknown: the canvas must not ask to connect something that may be connected already.
		if (channels.status === "fulfilled") setConnections(channels.value.filter((channel) => ["discord", "slack", "teams"].includes(channel.preset)));
		if (secretRows.status === "fulfilled") setSecrets([...new Set(secretRows.value.filter((row) => !row.revoked_at).map((row) => row.name))].sort());
		if (groups.status === "fulfilled") setDestinations(groups.value);
		// People without access to one of them still see the flow; only a failure is worth a message.
		const failed = [channels, secretRows, groups].find((result) => result.status === "rejected" && !(result.reason instanceof ApiFailure && [403, 404].includes(result.reason.status)));
		if (failed) notify.failed("Couldn't load your connections", { description: failure((failed as PromiseRejectedResult).reason), retry: () => setResourceLoads((count) => count + 1) });
	}, [projectId]);

	useEffect(() => {
		const timer = window.setTimeout(() => void reloadResources());

		return () => window.clearTimeout(timer);
	}, [reloadResources, resourceLoads]);

	const destination = destinations?.find((group) => group.id === route.forwardGroupId) ?? null;

	// Until the destinations have loaded, the route's own answer says whether it has one.
	const destinationName = destination?.name ?? (destinations ? null : route.forwardGroupId ? (route.forwardGroupName ?? "Your app") : null);

	const resources: FlowResources = useMemo(() => ({ connections: connections && connections.map(({ id, name, preset }) => ({ id, name, preset })), secrets, destination: destinationName ? { name: destinationName, targets: destination?.targets.map((target) => target.name) ?? [] } : null }), [connections, secrets, destination, destinationName]);

	// ---------- requests ----------
	const [events, setEvents] = useState<EventItem[]>([]);
	const [requestsKnown, setRequestsKnown] = useState(false);
	const [payloads, setPayloads] = useState<Record<string, RequestPayload>>({});
	const [requestId, setRequestId] = useState<string | null>(null);
	const [listening, setListening] = useState<{ known: string[]; at: number } | null>(null);
	const [timedOut, setTimedOut] = useState(false);
	const [example, setExample] = useState<FlowRequest | null>(null);

	const loadEvents = useCallback(async () => {
		const page = await api<{ items: EventItem[] }>(`/events?endpointId=${endpointId}&limit=10`).catch(() => null);
		if (page) setEvents(page.items);

		return page?.items ?? null;
	}, [endpointId]);

	useEffect(() => {
		const timer = window.setTimeout(async () => {
			const items = await loadEvents();
			if (items?.[0]) setRequestId((current) => current ?? items[0].id);
			setRequestsKnown(true);
		});

		return () => window.clearTimeout(timer);
	}, [loadEvents]);

	const requests: FlowRequest[] = useMemo(() => [...events.map((event) => ({ ...toRequest(event), payload: payloads[event.id] ?? null })), ...(example ? [example] : [])], [events, payloads, example]);

	const request = requests.find((item) => item.id === requestId) ?? null;

	// The chosen request's body and headers load once.
	useEffect(() => {
		const event = events.find((item) => item.id === requestId);
		if (!event || payloads[event.id]) return;
		let active = true;
		api<Payload>(`/events/${event.id}/payload`).then(
			(payload) => active && setPayloads((current) => ({ ...current, [event.id]: toPayload(event, payload) })),
			(cause) => active && notify.failed("Couldn't load the request", { description: failure(cause) }),
		);

		return () => {
			active = false;
		};
	}, [requestId, events, payloads]);

	// Small bodies of the other requests load in the background, so the menu can name them by their type.
	const named = useRef(new Set<string>());

	const mayRead = can("payload.read");

	useEffect(() => {
		if (!mayRead) return;
		for (const event of events) {
			if (named.current.has(event.id) || event.id === requestId || event.bodyBytes > 65536) continue;
			named.current.add(event.id);
			api<Payload>(`/events/${event.id}/payload`).then(
				(payload) => setPayloads((current) => ({ ...current, [event.id]: toPayload(event, payload) })),
				() => {
					// The menu shows its method and time; choosing it loads it again and reports a failure.
				},
			);
		}
	}, [events, requestId, mayRead]);

	/** A request that arrived while listening, to be tested once its body is loaded. */
	const arrived = useRef<string | null>(null);

	// Listening waits for the route's next request: it is stored like any other, and the editor takes it to test with.
	useEffect(() => {
		if (!listening) return;
		let loading = false;
		let done = false;
		const timer = window.setInterval(async () => {
			if (loading) return;
			if (Date.now() - listening.at > listenLimit) {
				setListening(null);
				setTimedOut(true);

				return;
			}

			loading = true;
			const items = await loadEvents();
			loading = false;
			const fresh = items?.[0];
			if (done || !fresh || listening.known.includes(fresh.id)) return;
			done = true;
			setListening(null);
			setRequestId(fresh.id);
			// The request is tested as soon as its body has loaded; the dock and the run panel show the result.
			arrived.current = fresh.id;
		}, 2000);

		return () => {
			done = true;
			window.clearInterval(timer);
		};
	}, [listening, loadEvents]);

	const listen = useCallback(async () => {
		setTimedOut(false);
		// What already arrived doesn't count, so the list has to be known before waiting starts.
		const items = await loadEvents();
		if (items) setListening({ known: items.map((item) => item.id), at: Date.now() });
		else notify.failed("Couldn't start listening", { description: "The route's requests couldn't be loaded." });
	}, [loadEvents]);

	const copyAddress = useCallback(() => {
		if (route.ingressUrl) void navigator.clipboard.writeText(route.ingressUrl).then(() => notify.done("Address copied", { description: "Send a request to it. It appears here." }));
	}, [route.ingressUrl]);

	// ---------- flow and history ----------
	const flow = flowWorkspace?.definition ?? null;

	const [past, setPast] = useState<FlowDefinition[]>([]);
	const [future, setFuture] = useState<FlowDefinition[]>([]);
	const lastEdit = useRef<{ key: string; at: number } | null>(null);

	const change = useCallback(
		(next: FlowDefinition | ((current: FlowDefinition) => FlowDefinition), key?: string) => {
			if (!flowWorkspace || !flow) return;
			const value = typeof next === "function" ? next(flow) : next;
			if (same(value, flow)) return;
			// Typing in one node is one step to undo, not one per key.
			const merge = key && lastEdit.current?.key === key && Date.now() - lastEdit.current.at < 1500;
			lastEdit.current = key ? { key, at: Date.now() } : null;
			if (!merge) setPast((current) => [...current.slice(-99), flow]);
			setFuture([]);
			flowWorkspace.setDefinition(value);
		},
		[flowWorkspace, flow],
	);

	const undo = useCallback(() => {
		if (!flowWorkspace || !flow || !past.length) return;
		setFuture((current) => [flow, ...current]);
		setPast((current) => current.slice(0, -1));
		lastEdit.current = null;
		flowWorkspace.setDefinition(past.at(-1)!);
	}, [flowWorkspace, flow, past]);

	const redo = useCallback(() => {
		if (!flowWorkspace || !flow || !future.length) return;
		setPast((current) => [...current, flow]);
		setFuture((current) => current.slice(1));
		lastEdit.current = null;
		flowWorkspace.setDefinition(future[0]);
	}, [flowWorkspace, flow, future]);

	// ---------- autosave ----------
	// Every change is saved shortly after it is made, one save at a time. A failed save retries by itself after 2, 4, 8,
	// 16 and then every 30 seconds; Publish and leaving the page wait for a save that is still pending.
	const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
	const latest = useRef(flowWorkspace);
	const inFlight = useRef<Promise<boolean> | null>(null);
	const failures = useRef(0);
	const retryTimer = useRef<number | undefined>(undefined);
	const mounted = useRef(true);

	useEffect(() => {
		latest.current = flowWorkspace;
	});

	const dirty = flowWorkspace?.dirty ?? false;
	const readOnlyRoute = !can("code.edit");

	/** Saves what the canvas shows, after any save already running; resolves to whether everything is stored. */
	const flush = useCallback(async (): Promise<boolean> => {
		while (inFlight.current) await inFlight.current;
		const target = latest.current;
		if (!target?.changed()) {
			setSaveState((state) => (state === "failed" ? "idle" : state));

			return true;
		}

		window.clearTimeout(retryTimer.current);

		const run = (async () => {
			setSaveState("saving");
			try {
				await target.save({ quiet: true });
				failures.current = 0;
				setSaveState("saved");

				return true;
			} catch (cause) {
				setSaveState("failed");
				const conflict = cause instanceof ApiFailure && cause.code === "version_conflict";
				// Someone else saved meanwhile: saving again would overwrite their change, so that is the user's call.
				if (conflict || !mounted.current) notify.failed("Couldn't save the flow", { description: failure(cause), retry: conflict ? undefined : () => void flush() });
				else {
					const delay = Math.min(30000, 2000 * 2 ** failures.current);
					failures.current += 1;
					retryTimer.current = window.setTimeout(() => void flush(), delay);
				}

				return false;
			}
		})();

		inFlight.current = run;
		try {
			return await run;
		} finally {
			if (inFlight.current === run) inFlight.current = null;
		}
	}, []);

	const retrySave = useCallback(() => {
		failures.current = 0;
		void flush();
	}, [flush]);

	useEffect(() => {
		if (!dirty || readOnlyRoute) return;
		const timer = window.setTimeout(() => void flush(), 700);

		return () => window.clearTimeout(timer);
	}, [dirty, flow, readOnlyRoute, flush]);

	useEffect(() => {
		if (saveState !== "saved") return;
		const timer = window.setTimeout(() => setSaveState("idle"), 2000);

		return () => window.clearTimeout(timer);
	}, [saveState]);

	// Leaving the editor for another part of the route saves what is pending instead of dropping it.
	useEffect(() => {
		mounted.current = true;

		return () => {
			mounted.current = false;
			window.clearTimeout(retryTimer.current);
			if (latest.current?.changed()) void flush();
		};
	}, [flush]);

	const saveFailed = saveState === "failed" && dirty;

	// Only a save that failed asks whether to discard; a pending one is waited for (below).
	const { dialog: unsavedDialog } = useUnsavedChanges(saveFailed);

	useEffect(() => {
		if (!dirty || saveFailed || readOnlyRoute) return;

		const leave = (href: string) => void flush().then((saved) => saved && router.push(href));

		const click = (event: MouseEvent) => {
			if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
			if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
			const target = new URL(anchor.href);
			if (target.origin !== location.origin || target.pathname === location.pathname) return;
			event.preventDefault();
			event.stopPropagation();
			leave(target.pathname + target.search + target.hash);
		};

		const navigate = (event: Event) => {
			const href = (event as CustomEvent<{ href: string }>).detail.href;
			if (new URL(href, location.href).pathname === location.pathname) return;
			event.preventDefault();
			leave(href);
		};

		const unload = (event: BeforeUnloadEvent) => event.preventDefault();

		window.addEventListener("payloadbay:before-navigate", navigate);
		window.addEventListener("beforeunload", unload);
		document.addEventListener("click", click, true);

		return () => {
			window.removeEventListener("payloadbay:before-navigate", navigate);
			window.removeEventListener("beforeunload", unload);
			document.removeEventListener("click", click, true);
		};
	}, [dirty, saveFailed, readOnlyRoute, flush, router]);

	// ---------- versions ----------
	const [versionsOpen, setVersionsOpen] = useState(search.get("versions") === "1" || ["versions", "history"].includes(search.get("section") ?? ""));
	const [viewing, setViewing] = useState<string | null>(null);
	// The run panel takes the same place as Versions; one at a time.
	const [runOpen, setRunOpen] = useState(false);
	/** A node pointed at in the run panel, ringed on the canvas. */
	const [pointed, setPointed] = useState<string | null>(null);
	const [focus, setFocus] = useState<{ id: string; at: number } | null>(null);
	const [sources, setSources] = useState<Record<string, PublishedSource>>({});

	const viewed = viewing ? sources[viewing] : null;

	const published = workspace.current;

	const publishedFlow = useMemo(() => (published ? publishedFlowOf(published) : null), [published]);

	const viewedFlow = useMemo(() => (viewed ? publishedFlowOf(viewed) : null), [viewed]);

	useEffect(() => {
		if (!viewing || sources[viewing]) return;
		api<PublishedSource>(`/endpoints/${endpointId}/publications?id=${viewing}`).then(
			(source) => setSources((current) => ({ ...current, [viewing]: source })),
			(cause) => {
				// Back to the draft instead of a banner over an empty canvas.
				setViewing((current) => (current === viewing ? null : current));
				notify.failed("Couldn't load the version", { description: failure(cause), retry: () => setViewing(viewing) });
			},
		);
	}, [viewing, sources, endpointId]);

	// ---------- a failed event, opened from Events ----------
	const eventParam = search.get("event");

	// The event that was just sent again, so the bar doesn't offer it a second time.
	const [retried, setRetried] = useState<string | null>(null);
	const [eventView, setEventView] = useState<{
		id: string;
		detail: string;
		/** A later try got it through. */
		delivered: boolean;
		result: FlowTestResult | null;
		definition: FlowDefinition | null;
	} | null>(null);

	useEffect(() => {
		if (!eventParam) return;
		let active = true;
		void (async () => {
			const [items, detail] = await Promise.all([loadEvents(), api<EventDetailData>(`/events/${eventParam}`).catch(() => null)]);
			if (!active || !detail) return;
			if (!items?.some((item) => item.id === detail.id)) setEvents([...(items ?? []), detail]);
			setRequestId(detail.id);
			const { publicationId } = detail;
			const [result, source] = await Promise.all([api<FlowTestResult>(`/endpoints/${endpointId}/flow/test`, { method: "POST", json: { publicationId, eventId: detail.id } }).catch(() => null), api<PublishedSource>(`/endpoints/${endpointId}/publications?id=${publicationId}`).catch(() => null)]);
			if (!active) return;
			const reason = deliveryFailureOf(detail);
			const attempt = latestRunAttempts(detail)[0];
			setEventView({
				id: detail.id,
				detail: reason ? failureReasonLabel(reason) : attempt ? attemptResult(attempt) : "",
				delivered: detailStatus(detail) === "delivered",
				result,
				definition: source ? publishedFlowOf(source) : null,
			});
		})();

		return () => {
			active = false;
		};
	}, [eventParam]); // eslint-disable-line react-hooks/exhaustive-deps

	// ---------- testing ----------
	const [tests, setTests] = useState<TestRecord | null>(null);
	const [steps, setSteps] = useState<Record<string, StepResult>>({});
	const [testing, setTesting] = useState(false);
	const [shown, setShown] = useState<number | undefined>(undefined);

	const stepOf = useCallback(
		(node: FlowNode, scope: FlowScope) => {
			const key = request ? resultKey(request.id, node, scope) : null;

			return key ? steps[key] : undefined;
		},
		[request, steps],
	);

	const test = useCallback(async () => {
		if (!flow || !request?.payload) return;
		setTesting(true);
		try {
			const body =
				request.kind === "example"
					? {
							example: {
								method: request.payload.method,
								contentType: request.payload.contentType,
								headers: request.payload.headers,
								body: request.payload.text,
							},
						}
					: { eventId: request.id };
			const result = await api<FlowTestResult>(`/endpoints/${endpointId}/flow/test`, { method: "POST", json: { definition: flow, ...body } });
			setTests({ requestId: request.id, definition: fingerprint(flow), result });
			// Signatures and code only run on the server: their outcome is kept for the dialog's previews of this request.
			const stored: Record<string, StepResult> = {};
			const run = runFromTest(flow, result, { request: { id: request.id, kind: request.kind, payload: request.payload }, resources });
			for (const step of result.steps) {
				const node = nodeById(flow, step.nodeId);
				const scope = run.runs[step.nodeId]?.scope;
				const key = node && scope ? resultKey(request.id, node, scope) : null;
				if (key) stored[key] = step;
			}

			setSteps((current) => ({ ...current, ...stored }));
			// The run opens after every test: beside the canvas on a computer, over the list on a phone.
			setRunOpen(true);
			setVersionsOpen(false);

			if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
				setShown(1);
				for (let index = 2; index <= run.order.length; index++) window.setTimeout(() => setShown(index), (index - 1) * 180);
				window.setTimeout(() => setShown(undefined), run.order.length * 180);
			}
		} catch (cause) {
			const unfinished = cause instanceof ApiFailure && cause.code === "flow_invalid";
			notify.failed(unfinished ? "Finish the setup to test" : "Couldn't test the flow", { description: failure(cause), retry: unfinished ? undefined : () => void test() });
		} finally {
			setTesting(false);
		}
	}, [flow, request, endpointId, resources]);

	// A request that arrived while listening is tested as soon as its body is there.
	const testArrived = useEffectEvent(() => {
		if (!request || arrived.current !== request.id || !request.payload) return;
		arrived.current = null;
		if (can("code.test")) void test();
	});

	useEffect(() => {
		testArrived();
	}, [request?.id, request?.payload]);

	// ---------- dialogs ----------
	const [open, setOpen] = useState<{ id: string; fresh?: boolean; page?: SetupPage } | null>(null);
	const [picking, setPicking] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<string | null>(null);
	const [publishing, setPublishing] = useState(false);
	/** Publishing stopped because the latest changes couldn't be saved first. */
	const [publishFailedOnSave, setPublishFailedOnSave] = useState(false);

	const add = useCallback(
		(kind: AddableKind, at: { from: string; port: string }) => {
			if (!flow) return;
			const added = insertNode(flow, kind, at);
			setPicking(null);
			change(added.flow);
			setOpen({ id: added.id, fresh: true });
		},
		[flow, change],
	);

	// Links from other pages: ?step=<node> opens a node, ?add=verify adds a signature check after the Webhook.
	const handled = useRef(false);

	const openFromLink = useEffectEvent(() => {
		if (!flow) return;
		const step = search.get("step");
		if (step && nodeById(flow, step)) setOpen({ id: step });
		if (search.get("add") === "verify" && !flow.nodes.some((node) => node.type === "verify") && can("code.edit")) add("verify", { from: webhookOf(flow).id, port: "next" });
	});

	useEffect(() => {
		if (handled.current || !flow) return;
		const timer = window.setTimeout(() => {
			handled.current = true;
			openFromLink();
		});

		return () => window.clearTimeout(timer);
	}, [flow]);

	const remove = useCallback(
		(id: string, sure = false) => {
			if (!flow) return;
			const node = nodeById(flow, id);
			if (!node || !deletable(flow, node)) return;
			if (!sure && deletedWith(flow, id).length) return setDeleting(id);
			const before = flow;
			change(deleteNode(flow, id));
			setOpen(null);
			setDeleting(null);
			notify.done(`${nodeTitle(node)} deleted`, { undo: () => flowWorkspace?.setDefinition(before) });
		},
		[flow, change, flowWorkspace],
	);

	const duplicate = useCallback((id: string) => flow && change(duplicateNode(flow, id).flow), [flow, change]);

	const nodeActions = useCallback(
		(node: FlowNode) =>
			flow
				? [
						...(duplicable(node)
							? [
									{
										id: "duplicate",
										label: "Duplicate",
										icon: <IconCopy />,
										onAction: () => duplicate(node.id),
									},
								]
							: []),
						...(deletable(flow, node)
							? [
									{
										id: "delete",
										label: "Delete",
										icon: <IconTrash />,
										danger: true,
										onAction: () => remove(node.id),
									},
								]
							: []),
					]
				: [],
		[flow, duplicate, remove],
	);

	const readOnly = readOnlyRoute || Boolean(viewing) || Boolean(eventView);

	const versionsButton = useRef<HTMLButtonElement>(null);
	const [restoring, setRestoring] = useState<string | null>(null);

	const testBlocked = !can("code.test") ? "You can't test this route" : !request?.payload ? "Loading the request…" : null;

	useGlobalKeys((event) => {
		if (event.defaultPrevented || isEditableTarget(event.target) || open || publishing || deleting) return;
		// Escape closes the side panel, unless a menu or popover is open and takes it.
		if (event.key === "Escape" && (versionsOpen || runOpen) && !document.querySelector("[role='menu'], [role='listbox'], [role='dialog']")) {
			event.preventDefault();
			if (versionsOpen) {
				setVersionsOpen(false);
				setViewing(null);
				versionsButton.current?.focus();
			} else {
				setRunOpen(false);
				setPointed(null);
			}

			return;
		}

		if (readOnly) return;
		if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !testBlocked && !testing && !listening) {
			event.preventDefault();
			void test();

			return;
		}

		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
			event.preventDefault();
			if (event.shiftKey) redo();
			else undo();
		}
	});

	if (!flowWorkspace || !flow)
		return (
			<div className='p-6'>
				<RestrictedSection title="You can't see this route's flow" permission='Read code' scopeName={workspace.projectName} />
			</div>
		);

	// ---------- what is shown ----------
	// While a version loads, the canvas keeps the current flow (dimmed) instead of going blank.
	const versionLoading = Boolean(viewing && !viewedFlow);
	const shownFlow = viewing ? (viewedFlow ?? flow) : eventView ? (eventView.definition ?? flow) : flow;
	const payloadRequest = request?.payload ? { id: request.id, kind: request.kind, payload: request.payload } : null;
	const testRun: FlowRun | null = eventView?.result && shownFlow && payloadRequest ? runFromTest(shownFlow, eventView.result, { request: payloadRequest, resources }) : tests && payloadRequest && tests.requestId === payloadRequest.id && !viewing ? runFromTest(flow, tests.result, { request: payloadRequest, resources }) : null;
	const preview = payloadRequest ? runFlow(flow, { request: payloadRequest, resources, stepOf }) : null;
	const stale = Boolean(tests && tests.definition !== fingerprint(flow));
	const changes = flowChanges(publishedFlow, flow);
	const tasks = setupTasks(flow, resources);
	const nextVersion = Math.max(0, ...workspace.history.map((item) => item.version_number)) + 1;
	const currentVersion = workspace.history.find((item) => item.id === route.activePublicationId);
	const viewedVersion = workspace.history.find((item) => item.id === viewing);
	const marks: Record<string, string> =
		viewing && viewedFlow
			? Object.fromEntries(
					flowChanges(viewedFlow, flow)
						.filter((item) => item.kind !== "Added")
						.map((item) => [item.node.id, item.kind === "Removed" ? "Not in draft" : "Changed since"]),
				)
			: {};

	const env: FlowEnv = {
		projectId,
		endpointId,
		flow,
		readOnly,
		resources,
		connections: connections ?? [],
		destinations: destinations ?? [],
		destination,
		request,
		loading: !requestsKnown,
		run: preview,
		runToward: (id) =>
			payloadRequest
				? runFlow(flow, {
						request: payloadRequest,
						resources,
						stepOf,
						toward: id,
					})
				: null,
		address: route.ingressUrl ?? "",
		listening: Boolean(listening),
		timedOut,
		testing,
		can: {
			secrets: can("secrets.manage"),
			connections: can("notifications.rules.manage" as Permission),
			destinations: can("destinations.configure"),
			test: can("code.test"),
		},
		update: (id, update) => change((current) => updateNode(current, id, update), id),
		open: (id) => setOpen({ id }),
		listen: () => void listen(),
		stop: () => setListening(null),
		useExample: () => {
			const item = exampleRequest();
			setExample(item);
			setRequestId(item.id);
			setListening(null);
		},
		test,
		reloadResources,
		chooseDestination: async (groupId) => {
			const saved = await api<{ groupId: string | null; version: number }>(`/endpoints/${endpointId}`, { method: "PATCH", version: route.version, json: { groupId } });
			workspace.setRoute((previous) => ({
				...previous,
				forwardGroupId: saved.groupId,
				forwardGroupName: destinations?.find((group) => group.id === saved.groupId)?.name ?? null,
				version: saved.version,
			}));
		},
		connectApp: async (name, url) => {
			const group = await api<{ id: string; name: string }>(`/projects/${projectId}/target-groups`, { method: "POST", json: { name, target: { name, deliveryUrl: url } } });
			const saved = await api<{ groupId: string | null; version: number }>(`/endpoints/${endpointId}`, { method: "PATCH", version: route.version, json: { groupId: group.id } });
			workspace.setRoute((previous) => ({
				...previous,
				forwardGroupId: saved.groupId,
				forwardGroupName: group.name,
				version: saved.version,
			}));
			await reloadResources();
			notify.done(`${name} connected`, { description: "Events from this route are delivered to it." });
		},
		codeStale: (node) => {
			const scope = preview?.runs[node.id]?.scope;
			const key = request && scope ? resultKey(request.id, node, scope) : null;

			return Boolean(key && !steps[key] && tests?.requestId === request?.id);
		},
	};

	async function restore(id: string) {
		if (restoring) return;
		const version = workspace.history.find((item) => item.id === id);
		setRestoring(id);
		try {
			// A pending save would land on top of the restored flow.
			if (!(await flush())) return;
			const source = sources[id] ?? (await api<PublishedSource>(`/endpoints/${endpointId}/publications?id=${id}`));
			const replaced = await workspace.writeDrafts(publishedDrafts(source));
			if (!replaced) return;
			setViewing(null);
			setPast([]);
			setFuture([]);
			notify.done(`Version ${version?.version_number} restored to your draft`, { description: currentVersion ? `Version ${currentVersion.version_number} stays published.` : undefined, undo: () => void workspace.writeDrafts(replaced) });
		} catch (cause) {
			notify.failed("Couldn't restore the version", { description: failure(cause), retry: () => void restore(id) });
		} finally {
			setRestoring(null);
		}
	}

	async function retryEvent() {
		if (!eventView) return;
		try {
			await api(`/events/${eventView.id}/replay`, { method: "POST", idempotencyKey: crypto.randomUUID(), json: { publicationPolicy: "current" } });
			const id = eventView.id;
			setRetried(id);
			notify.done("Event sent again", { description: "It runs with the published version.", action: { label: "See the result", onPress: () => router.push(`?section=events&event=${id}`) } });
		} catch (cause) {
			notify.failed("Couldn't send the event again", { description: failure(cause), retry: () => void retryEvent() });
		}
	}

	const stopAt = testRun && shownFlow ? resultLine(shownFlow, testRun) : null;
	const stopNode = stopAt?.nodeId && shownFlow ? nodeById(shownFlow, stopAt.nodeId) : undefined;
	const summary =
		testRun && !eventView
			? {
					status: testRun.answer?.status ?? null,
					steps: testRun.order.length,
					stopped: stopAt?.nodeId && stopNode ? { nodeId: stopNode.id, title: nodeTitle(stopNode), tone: stopAt.tone === "danger" ? ("danger" as const) : ("warning" as const) } : undefined,
					stale,
				}
			: null;

	function showRun() {
		setRunOpen(true);
		setVersionsOpen(false);
	}

	const status = viewing && viewedVersion ? `Viewing version ${viewedVersion.version_number}` : !currentVersion ? "Not published" : changes.length ? `Version ${currentVersion.version_number} published · ${pluralize(changes.length, "change")}` : `Version ${currentVersion.version_number} published`;
	const nothingToPublish = Boolean(currentVersion && !changes.length);
	const publishBlocked = viewing ? "Go back to the draft to publish" : nothingToPublish && currentVersion ? `Version ${currentVersion.version_number} is published. Nothing changed since.` : null;
	const publishTone = tasks.length || workspace.publishError ? "danger" : nothingToPublish ? "success" : "warning";

	// Diagnostics name what failed; the nodes they point at get a button to open them.
	const publishProblem: PublishProblem | null = publishFailedOnSave
		? { message: "Your latest changes aren't saved yet. Try again in a moment.", nodes: [] }
		: workspace.publishError
			? {
					message: workspace.publishError.message,
					nodes: flow.nodes.filter((node) => workspace.publishError!.diagnostics.some((item) => item.sourceId === node.id || item.message.includes(`"${nodeTitle(node)}"`))).map((node) => ({ id: node.id, title: nodeTitle(node) })),
				}
			: null;

	const dock = viewing ? (
		<FlowBanner title={`Version ${viewedVersion?.version_number ?? ""}, read only`}>
			<Button size='sm' variant='ghost' className='rounded-full max-sm:h-11' onPress={() => setViewing(null)}>
				Back to draft
			</Button>
			{can("code.edit") && (
				<Button size='sm' className='rounded-full max-sm:h-11' isPending={restoring === viewing} isDisabled={Boolean(restoring && restoring !== viewing) || versionLoading} onPress={() => void restore(viewing)}>
					{restoring === viewing && <Spinner size='sm' color='current' aria-hidden='true' />}
					Restore to draft
				</Button>
			)}
		</FlowBanner>
	) : eventView ? (
		<FlowBanner tone={eventView.delivered ? undefined : "danger"} title={`Event from ${request?.receivedAt ? formatTime(request.receivedAt) : "earlier"} ${stopNode ? `stopped at ${nodeTitle(stopNode)}` : eventView.delivered ? "failed at first" : "couldn't be delivered"}`} detail={eventView.delivered ? "A later try delivered it." : stopNode ? undefined : eventView.detail}>
			{can("events.replay") && !eventView.delivered && retried !== eventView.id && (
				<Button size='sm' variant='ghost' className='rounded-full max-sm:h-11' onPress={() => void retryEvent()}>
					Retry
				</Button>
			)}
			<Button
				size='sm'
				className='rounded-full max-sm:h-11'
				onPress={() => {
					setEventView(null);
					router.replace("?section=flow");
					if (!eventView.delivered && stopNode && nodeById(flow, stopNode.id)) setOpen({ id: stopNode.id });
				}}
			>
				{eventView.delivered ? "Back to draft" : "Fix it"}
			</Button>
		</FlowBanner>
	) : readOnly || !requestsKnown ? null : (
		<FlowDock
			requests={requests}
			request={request}
			listening={Boolean(listening)}
			timedOut={timedOut}
			running={testing}
			testBlocked={testBlocked}
			result={summary}
			onListen={() => void listen()}
			onStop={() => setListening(null)}
			onCopyAddress={copyAddress}
			onPick={(id) => {
				setTimedOut(false);
				setRequestId(id);
			}}
			onTest={() => void test()}
			onOpen={(id) => setOpen({ id })}
			onShowRun={showRun}
			onClear={() => {
				setTests(null);
				setRunOpen(false);
			}}
		/>
	);

	const measuredDock = dock && (
		<div ref={setDockElement} className='max-w-full min-w-0'>
			{dock}
		</div>
	);

	const saveText = saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : null;
	const saveStatus = saveFailed ? (
		<span className='flex items-center gap-1 text-xs'>
			<span className='text-danger'>Not saved</span>
			<Button size='sm' variant='ghost' className='text-danger h-6 rounded-full px-2 text-xs' onPress={retrySave}>
				Try again
			</Button>
		</span>
	) : (
		saveText && <span className='text-muted text-xs'>{saveText}</span>
	);

	const actions = (
		<>
			{saveFailed && (
				<span role='status' className='flex shrink-0 items-center sm:hidden'>
					<Button size='sm' variant='ghost' className='text-danger rounded-full' aria-label='Not saved. Try again' onPress={retrySave}>
						Not saved
					</Button>
				</span>
			)}
			<span className='text-muted max-w-56 truncate text-xs tabular-nums max-[1800px]:hidden'>{status}</span>
			<Tooltip delay={400}>
				<Button
					ref={versionsButton}
					size='sm'
					isIconOnly={phone}
					variant={versionsOpen ? "secondary" : "ghost"}
					className='shrink-0 rounded-full'
					aria-label='Versions'
					onPress={() => {
						setVersionsOpen(!versionsOpen);
						setRunOpen(false);
					}}
					aria-pressed={versionsOpen}
				>
					<IconHistory size={16} aria-hidden='true' />
					{!phone && "Versions"}
				</Button>
				<Tooltip.Content>Versions · {status}</Tooltip.Content>
			</Tooltip>
			{can("code.publish") && (
				<Tooltip delay={400} isDisabled={!publishBlocked}>
					<Button
						size='sm'
						variant={publishBlocked ? "ghost" : "primary"}
						className={cn("shrink-0 rounded-full", publishBlocked && "aria-disabled:pointer-events-auto aria-disabled:cursor-default", nothingToPublish && !viewing && "text-muted aria-disabled:opacity-100")}
						aria-disabled={publishBlocked ? true : undefined}
						onPress={() => {
							if (publishBlocked) return;
							setPublishFailedOnSave(false);
							setPublishing(true);
						}}
					>
						<span aria-hidden='true' className={cn("size-2 shrink-0 rounded-full", publishTone === "danger" ? "bg-danger" : publishTone === "success" ? "bg-success" : "bg-warning")} />
						{nothingToPublish ? "Published" : "Publish"}
					</Button>
					<Tooltip.Content>{publishBlocked}</Tooltip.Content>
				</Tooltip>
			)}
		</>
	);

	const renderPicker = ({ from, port }: { from: string; port: string }) => <FlowPicker flow={flow} from={from} port={port} onAdd={(kind) => add(kind, { from, port })} />;

	const deletingNode = deleting ? nodeById(flow, deleting) : undefined;
	const dialogFlow = viewing && shownFlow ? shownFlow : flow;

	return (
		<div className='flex h-full min-h-0 flex-col'>
			<ShellActions fallbackClassName='border-border bg-surface flex h-13 shrink-0 items-center justify-end gap-1.5 border-b pr-4 pl-3'>{actions}</ShellActions>

			<div className='relative flex min-h-0 flex-1'>
				<div className='relative min-h-0 min-w-0 flex-1'>
					{versionLoading && (
						<div className='bg-background/40 pointer-events-none absolute inset-0 z-10 grid place-items-center'>
							<Spinner aria-label='Loading the version' />
						</div>
					)}
					{shownFlow &&
						(phone ? (
							<div className='bg-background h-full overflow-y-auto'>
								<FlowList flow={shownFlow} resources={resources} run={testRun} readOnly={readOnly} listening={Boolean(listening)} onOpen={(id) => setOpen({ id })} picking={picking} onPickingChange={setPicking} renderPicker={renderPicker} />
								{measuredDock && <div className='fixed inset-x-3 bottom-3 z-10 flex justify-center'>{measuredDock}</div>}
							</div>
						) : (
							<FlowCanvas
								flow={shownFlow}
								resources={resources}
								run={testRun}
								shown={shown}
								readOnly={readOnly}
								listening={Boolean(listening)}
								selected={open?.id}
								marks={marks}
								fitKey={viewing && viewedFlow ? viewing : (eventView?.id ?? "draft")}
								compact={versionsOpen || (runOpen && Boolean(testRun))}
								picking={picking}
								onPickingChange={setPicking}
								renderPicker={renderPicker}
								highlighted={pointed}
								focus={focus}
								nodeActions={nodeActions}
								onOpen={(id) => setOpen({ id })}
								onDuplicate={duplicate}
								onDelete={(id) => remove(id)}
								history={{
									canUndo: past.length > 0,
									canRedo: future.length > 0,
									onUndo: undo,
									onRedo: redo,
								}}
								dock={measuredDock}
								saveStatus={saveStatus}
							/>
						))}
				</div>
				{runOpen && !versionsOpen && testRun && request && shownFlow && (
					<RunPanel
						flow={shownFlow}
						run={testRun}
						request={request}
						durationMs={(eventView?.result ?? tests?.result)?.durationMs ?? null}
						stale={stale && !eventView}
						endpointId={endpointId}
						connections={connections ?? []}
						destination={destination}
						canSend={can("code.test") && !eventView}
						active={open?.id ?? null}
						testing={testing}
						onHover={setPointed}
						onSelect={(id) => setFocus({ id, at: Date.now() })}
						onOpen={(id) => setOpen({ id })}
						onTest={() => void test()}
						onClose={() => {
							setRunOpen(false);
							setPointed(null);
						}}
					/>
				)}
				{versionsOpen && (
					<VersionsPanel
						versions={[...workspace.history]
							.filter((item) => !item.archived)
							.sort((a, b) => b.version_number - a.version_number)
							.map((item) => ({
								id: item.id,
								number: item.version_number,
								note: item.note ?? null,
								by: item.created_by_name ?? null,
								at: item.created_at,
								current: item.id === route.activePublicationId,
							}))}
						selected={viewing ?? "draft"}
						changes={changes.length}
						published={Boolean(currentVersion)}
						canRestore={can("code.edit")}
						restoring={restoring}
						loading={versionLoading ? viewing : null}
						onSelect={(id) => {
							setEventView(null);
							setViewing(id === "draft" ? null : id);
							// On a phone the list covers the canvas; the read only banner carries Back to draft and Restore.
							if (phone) setVersionsOpen(false);
						}}
						onRestore={(id) => void restore(id)}
						onClose={() => {
							setVersionsOpen(false);
							setViewing(null);
						}}
					/>
				)}
			</div>

			{open && nodeById(dialogFlow, open.id) && <FlowDialog key={open.id} nodeId={open.id} env={dialogFlow === flow ? env : { ...env, flow: dialogFlow, run: null }} nodeActions={nodeActions} fresh={open.fresh} page={open.page} onClose={() => setOpen(null)} />}

			<PublishDialog
				isOpen={publishing}
				onClose={() => setPublishing(false)}
				version={nextVersion}
				tasks={tasks}
				changes={changes}
				first={!currentVersion}
				untested={!tests || stale}
				problem={publishProblem}
				onOpen={(id) => setOpen({ id })}
				onPublish={async (note) => {
					// A save still pending goes first; publishing never asks to discard it.
					setPublishFailedOnSave(false);
					if (!(await flush())) {
						setPublishFailedOnSave(true);

						return false;
					}

					return workspace.publish(note);
				}}
			/>

			{unsavedDialog}

			<ConfirmDialog
				isOpen={Boolean(deletingNode)}
				onClose={() => setDeleting(null)}
				title={`Delete ${deletingNode ? nodeTitle(deletingNode).replace(/\?$/, "") : ""}?`}
				confirmLabel='Delete'
				onConfirm={() => {
					if (deleting) remove(deleting, true);
				}}
			>
				{deletingNode &&
					`This also deletes the other path: ${deletedWith(flow, deletingNode.id)
						.map((node) => nodeTitle(node))
						.join(", ")}.`}
			</ConfirmDialog>
		</div>
	);
}
