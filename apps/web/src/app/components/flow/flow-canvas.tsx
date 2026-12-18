"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Button, Kbd, Popover, Tooltip } from "@heroui/react";
import { IconArrowBackUp, IconArrowForwardUp, IconCheck, IconCopy, IconExclamationMark, IconLoader2, IconMaximize, IconMinus, IconPlus, IconX } from "@tabler/icons-react";
import { flowPorts, flowProblems, nodeTitle, type FlowDefinition, type FlowNode } from "@contracts/flow";
import { RowMenu, type RowMenuItem } from "@components/ui/row-menu";
import { useIsMac } from "@components/ui/use-shortcuts";
import { cn } from "@lib/cn";
import { duplicable, edgeKey, flowWires, layoutFlow, needOf, nodeById, summaryOf, webhookOf, type FlowResources, type FlowWire } from "./flow-model";
import { NodeIcon } from "./flow-icons";
import { runLine, type FlowRun } from "./flow-run";

export type Look = {
	ring: "" | "ok" | "bad" | "wait";
	disc: "" | "ok" | "warn" | "bad" | "run";
	text: string;
	tone: "" | "warning" | "danger";
};

/** How a node looks right now: its setup, the last run through it, and whether it is busy. */
/** The first problem of each node, as the short text the node shows. */
function nodeProblems(flow: FlowDefinition) {
	const found = new Map<string, string>();
	for (const problem of flowProblems(flow)) if (problem.nodeId && !found.has(problem.nodeId)) found.set(problem.nodeId, problem.setup ?? problem.message);

	return found;
}

export function lookOf(
	node: FlowNode,
	options: {
		resources: FlowResources;
		run: FlowRun | null;
		shown?: number;
		listening?: boolean;
		busy?: string | null;
		/** What the flow says is wrong at this node, such as a path nothing answers. */
		problem?: string;
	},
): Look {
	const { run, resources } = options;
	const passed = run && run.order.slice(0, options.shown ?? Infinity).includes(node.id) ? run.runs[node.id] : null;
	const need = (node.type === "webhook" ? undefined : needOf(node, resources)) ?? options.problem;
	const look: Look = {
		ring: "",
		disc: "",
		text: need ?? summaryOf(node, resources),
		tone: "",
	};
	if (node.type === "webhook" && options.listening) {
		look.ring = "wait";
		look.text = "Waiting for a request";
	}

	// Like any node: red when it stopped, green when it ran. Why it stopped is in its Output.
	if (passed?.state === "broke") Object.assign(look, { ring: "bad", disc: "bad" });
	else if (passed?.state === "ok" || passed?.state === "refused" || passed?.state === "would") Object.assign(look, { ring: "ok", disc: "ok" });
	if (passed) look.text = runLine(node, passed);
	if (need && look.disc !== "bad")
		Object.assign(look, {
			disc: "warn",
			text: need,
			tone: "warning",
			ring: look.ring === "ok" ? "" : look.ring,
		});
	if (options.busy === node.id) look.disc = "run";

	return look;
}

const discs = {
	ok: { icon: IconCheck, className: "bg-success text-success-foreground" },
	warn: { icon: IconExclamationMark, className: "bg-warning text-warning-foreground" },
	bad: { icon: IconX, className: "bg-danger text-danger-foreground" },
	run: { icon: IconLoader2, className: "bg-surface text-accent [&>svg]:animate-spin" },
};

/** The small round mark at a tile's corner. */
export function StatusDisc({ disc, className }: { disc: Look["disc"]; className?: string }) {
	if (!disc) return null;
	const { icon: Icon, className: tone } = discs[disc];

	return (
		<span aria-hidden='true' className={cn("border-background absolute -top-1 -right-1 grid size-6 place-items-center rounded-full border-2", tone, className)}>
			<Icon size={14} stroke={2.75} />
		</span>
	);
}

const rings = {
	"": "before:border-[1.5px] before:border-[color-mix(in_oklab,var(--foreground)_14%,transparent)] hover:before:border-[color-mix(in_oklab,var(--foreground)_28%,transparent)]",
	ok: "before:border-2 before:border-success",
	bad: "before:border-2 before:border-danger",
	wait: "before:border-2 before:border-accent",
};

type NodeTileProps = {
	node: FlowNode;
	look: Look;
	connected: boolean;
	selected?: boolean;
	size?: "lg" | "sm";
	className?: string;
} & Omit<ComponentProps<"button">, "className">;

/** Where the disc sits: at the corner of a square, on the edge of the round Webhook (its centre on the circle at 45 degrees). */
function discPlace(node: FlowNode, size: "lg" | "sm") {
	if (size === "sm") return cn("size-5 [&>svg]:size-3", node.type === "webhook" ? "-top-0.5 -right-0.5" : "-top-1.5 -right-1.5");

	return node.type === "webhook" ? "top-0.5 right-0.5" : undefined;
}

/** A node's tile: its icon in a square (the Webhook in a circle), with the state mark. */
export function NodeTile({ node, look, connected, selected, size = "lg", className, ...props }: NodeTileProps) {
	return (
		<button
			type='button'
			data-node={node.id}
			className={cn(
				"bg-surface-secondary focus-visible:ring-accent focus-visible:ring-offset-background relative grid shrink-0 place-items-center transition-shadow outline-none before:pointer-events-none before:absolute before:inset-0 before:rounded-[inherit] before:transition-colors focus-visible:ring-2 focus-visible:ring-offset-4",
				size === "lg" ? "size-24 rounded-[20px]" : "size-12 rounded-xl",
				node.type === "webhook" && "rounded-full",
				rings[look.ring],
				selected && "shadow-[0_0_0_4px_color-mix(in_oklab,var(--accent)_35%,transparent)]",
				className,
			)}
			{...props}
		>
			<NodeIcon node={node} size={size === "lg" ? 44 : 24} stroke={size === "lg" ? 1.75 : undefined} connected={connected} />
			<StatusDisc disc={look.disc} className={discPlace(node, size)} />
		</button>
	);
}

const at = (x: number, y: number) => ({ "--l": `${x}px`, "--t": `${y}px` }) as CSSProperties;

const placed = "absolute left-[var(--l)] top-[var(--t)]";

const wireTone = "stroke-[color-mix(in_oklab,var(--muted)_80%,transparent)]";

const arrowTone = "fill-[color-mix(in_oklab,var(--muted)_80%,transparent)]";

export type PickAt = { from: string; port: string; between: boolean };

export type FlowCanvasProps = {
	flow: FlowDefinition;
	resources: FlowResources;
	/** The run whose path is drawn green: the last test, or a failed event. */
	run: FlowRun | null;
	/** How many of the run's steps are drawn yet, while it is being played. */
	shown?: number;
	readOnly?: boolean;
	listening?: boolean;
	busy?: string | null;
	selected?: string | null;
	/** A node pointed at from outside the canvas, such as a row of the run panel: it gets a ring. */
	highlighted?: string | null;
	/** Moves the view to this node; `at` changes to move there again. */
	focus?: { id: string; at: number } | null;
	/** Chips over nodes, such as "Changed since". */
	marks?: Record<string, string>;
	/** Changes when the canvas should fit the flow again. */
	fitKey?: string | number;
	/** A side panel takes room: fit allows a smaller zoom. */
	compact?: boolean;
	picking: string | null;
	onPickingChange: (key: string | null) => void;
	renderPicker: (at: PickAt) => ReactNode;
	nodeActions: (node: FlowNode) => RowMenuItem[];
	onOpen: (id: string) => void;
	onDuplicate: (id: string) => void;
	onDelete: (id: string) => void;
	history: {
		canUndo: boolean;
		canRedo: boolean;
		onUndo: () => void;
		onRedo: () => void;
	};
	/** Floats at the bottom centre: the test bar or the version banner. */
	dock?: ReactNode;
	/** Whether the draft is saved, above the undo buttons. */
	saveStatus?: ReactNode;
};

type Camera = { x: number; y: number; z: number };

const minZoom = 0.25;

const maxZoom = 1.5;

/** Room kept between a node brought into view and the canvas edge, in screen pixels. */
const viewMargin = 64;

/** The camera moved by the least amount that shows a node (its tile and the label below) with some room around it. */
function intoView(camera: Camera, position: { x: number; y: number }, width: number, height: number): Camera {
	const shift = (start: number, size: number, room: number) => {
		if (size + 2 * viewMargin > room) return room / 2 - (start + size / 2);
		if (start < viewMargin) return viewMargin - start;
		if (start + size > room - viewMargin) return room - viewMargin - (start + size);

		return 0;
	};

	const left = camera.x + (position.x - 36) * camera.z;
	const top = camera.y + position.y * camera.z;
	const dx = shift(left, 168 * camera.z, width);
	const dy = shift(top, 150 * camera.z, height);

	return dx === 0 && dy === 0 ? camera : { ...camera, x: camera.x + dx, y: camera.y + dy };
}

/** The plus at an outlet, with the picker in a popover. */
function AddButton({
	wire,
	picking,
	onPickingChange,
	renderPicker,
	x,
	y,
	mid,
	hovered,
}: {
	wire: FlowWire;
	x: number;
	y: number;
	mid: boolean;
	hovered: boolean;
} & Pick<FlowCanvasProps, "picking" | "onPickingChange" | "renderPicker">) {
	const key = wire.key;
	const label = `Add a node after ${nodeTitle(wire.node)}${wire.label ? `, ${wire.label}` : ""}`;
	const open = picking === key;

	return (
		<Popover isOpen={open} onOpenChange={(value) => onPickingChange(value ? key : null)}>
			<Button isIconOnly size='sm' variant='tertiary' aria-label={label} style={at(x, y)} className={cn(placed, "border-border bg-surface hover:border-accent hover:text-accent -mt-3.5 -ml-3.5 size-7 min-w-0 rounded-lg border", mid && !open && !hovered && "opacity-0 transition-opacity hover:opacity-100 focus-visible:opacity-100", open && "bg-accent border-accent text-accent-foreground hover:text-accent-foreground")}>
				<IconPlus size={16} aria-hidden='true' />
			</Button>
			<Popover.Content placement='bottom start' className='w-80 max-w-[calc(100vw-24px)] p-0'>
				<Popover.Dialog aria-label={label} className='p-0'>
					{renderPicker({ from: wire.node.id, port: wire.port, between: Boolean(wire.to) })}
				</Popover.Dialog>
			</Popover.Content>
		</Popover>
	);
}

/**
 * The flow on an endless dotted surface. Nodes place themselves; the surface pans with a drag or the wheel and zooms
 * with ctrl or cmd and the wheel, or with the buttons at the bottom left.
 */
export function FlowCanvas(props: FlowCanvasProps) {
	const { flow, resources, run, readOnly = false, picking, onPickingChange, renderPicker } = props;

	const layout = useMemo(() => layoutFlow(flow), [flow]);

	const problems = useMemo(() => nodeProblems(flow), [flow]);

	const wires = useMemo(() => flowWires(flow, layout), [flow, layout]);

	const box = useRef<HTMLDivElement>(null);
	const stage = useRef<HTMLDivElement>(null);
	const [camera, setCamera] = useState<Camera | null>(null);
	const touched = useRef(false);
	const [hovered, setHovered] = useState<string | null>(null);

	// Moves the app makes (fit, focus, the zoom buttons) glide; wheel, drag and pinch follow the hand at once.
	const [gliding, setGliding] = useState(false);
	const glideTimer = useRef<number | undefined>(undefined);
	const cameraRef = useRef<Camera | null>(null);

	// Runs before the fit and focus effects below, so they see the camera of this render.
	useLayoutEffect(() => {
		cameraRef.current = camera;
	}, [camera]);

	const glide = useCallback(() => {
		window.clearTimeout(glideTimer.current);
		setGliding(true);
		glideTimer.current = window.setTimeout(() => setGliding(false), 220);
	}, []);

	const still = useCallback(() => {
		window.clearTimeout(glideTimer.current);
		setGliding(false);
	}, []);

	useEffect(() => () => window.clearTimeout(glideTimer.current), []);

	const travelled = useMemo(() => new Set(run ? run.edges.slice(0, props.shown === undefined ? undefined : Math.max(0, props.shown - 1)) : []), [run, props.shown]);

	const compact = props.compact ?? false;

	const mac = useIsMac();

	/** A way the request could have gone from a node it passed, but didn't. */
	const skipped = (wire: { key: string; node: FlowNode }) => Boolean(run?.runs[wire.node.id]) && !travelled.has(wire.key) && (props.shown === undefined || run!.order.slice(0, props.shown).includes(wire.node.id));

	const fit = useCallback(() => {
		const element = box.current;
		if (!element) return;
		const width = element.clientWidth;
		const height = element.clientHeight;
		const w = layout.width + 72;
		const h = layout.height + 76;
		const z = Math.max(compact ? 0.55 : 0.75, Math.min(1, (width - (compact ? 48 : 96)) / w, (height - 132) / h));
		const fits = w * z <= width - 48;
		// The first fit only places the flow; later ones move the view, so they glide.
		if (cameraRef.current) glide();
		setCamera({ z, x: fits ? (width - w * z) / 2 + 36 * z : 48 + 36 * z, y: Math.max(24, (height - 72 - h * z) / 2) + 76 * z });
	}, [layout, compact, glide]);

	// Fit when the flow is opened or asked to; after that only while the user hasn't moved the view.
	const fitKey = `${props.fitKey ?? ""}|${compact}`;

	const lastFit = useRef<string | null>(null);

	useLayoutEffect(() => {
		if (lastFit.current !== fitKey) {
			lastFit.current = fitKey;
			touched.current = false;
		}

		if (!touched.current) fit();
	}, [fit, fitKey]);

	useEffect(() => {
		const element = box.current;
		if (!element) return;
		const observer = new ResizeObserver(() => {
			if (!touched.current) fit();
		});
		observer.observe(element);

		return () => observer.disconnect();
	}, [fit]);

	const zoomBy = useCallback((factor: number, cx?: number, cy?: number) => {
		const element = box.current;
		if (!element) return;
		touched.current = true;
		setCamera((current) => {
			if (!current) return current;
			const x = cx ?? element.clientWidth / 2;
			const y = cy ?? element.clientHeight / 2;
			const z = Math.min(maxZoom, Math.max(minZoom, current.z * factor));

			return { z, x: x - ((x - current.x) * z) / current.z, y: y - ((y - current.y) * z) / current.z };
		});
	}, []);

	// The wheel pans; with ctrl or cmd (and a pinch on a trackpad) it zooms. React's own wheel handler can't stop the page zoom.
	useEffect(() => {
		const element = box.current;
		if (!element) return;

		const onWheel = (event: WheelEvent) => {
			if (event.target instanceof Element && event.target.closest("[role=dialog]")) return;
			event.preventDefault();
			still();
			if (event.ctrlKey || event.metaKey) {
				const rect = element.getBoundingClientRect();
				zoomBy(Math.exp(-event.deltaY * 0.01), event.clientX - rect.left, event.clientY - rect.top);

				return;
			}

			touched.current = true;
			setCamera((current) => current && { ...current, x: current.x - event.deltaX, y: current.y - event.deltaY });
		};

		element.addEventListener("wheel", onWheel, { passive: false });

		return () => element.removeEventListener("wheel", onWheel);
	}, [zoomBy, still]);

	// A node asked for from outside comes into view, at the zoom the user has, and only as far as needed.
	useEffect(() => {
		const element = box.current;
		const position = props.focus ? layout.positions[props.focus.id] : undefined;
		const current = cameraRef.current;
		if (!element || !position || !current) return;
		const next = intoView(current, position, element.clientWidth, element.clientHeight);
		if (next.x === current.x && next.y === current.y) return;
		touched.current = true;
		glide();
		setCamera(next);
	}, [props.focus, layout, glide]);

	const drag = useRef<{ x: number; y: number; id: number } | null>(null);
	const [panning, setPanning] = useState(false);

	// Nodes glide to their new place when the layout changes.
	const previous = useRef<Record<string, { x: number; y: number }>>({});

	useLayoutEffect(() => {
		const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		for (const [id, position] of Object.entries(layout.positions)) {
			const before = previous.current[id];
			const element = stage.current?.querySelector<HTMLElement>(`[data-place="${CSS.escape(id)}"]`);
			if (!reduced && before && element && (before.x !== position.x || before.y !== position.y)) element.animate([{ transform: `translate(${before.x - position.x}px,${before.y - position.y}px)` }, { transform: "none" }], { duration: 200, easing: "ease-out" });
		}

		previous.current = layout.positions;
	}, [layout]);

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (event.target instanceof HTMLElement && event.target.closest("input,textarea,[contenteditable=true],[role=dialog],[role=menu]")) return;
		const focused = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-node]")?.dataset.node : undefined;
		if (event.key === "1") fit();
		else if (event.key === "+" || event.key === "=") {
			glide();
			zoomBy(1.2);
		} else if (event.key === "-") {
			glide();
			zoomBy(1 / 1.2);
		} else if (focused && (event.key === "Delete" || event.key === "Backspace") && !readOnly) props.onDelete(focused);
		else if (focused && event.key.startsWith("Arrow")) {
			const from = layout.positions[focused];
			const direction = (
				{
					ArrowRight: [1, 0],
					ArrowLeft: [-1, 0],
					ArrowDown: [0, 1],
					ArrowUp: [0, -1],
				} as Record<string, number[]>
			)[event.key];
			if (!direction || !from) return;
			const next = Object.entries(layout.positions)
				.filter(([id, position]) => id !== focused && (position.x - from.x) * direction[0] + (position.y - from.y) * direction[1] > 0)
				.sort(([, a], [, b]) => Math.hypot(a.x - from.x, (a.y - from.y) * 2) - Math.hypot(b.x - from.x, (b.y - from.y) * 2))[0];
			if (next) stage.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(next[0])}"]`)?.focus();
		} else return;
		event.preventDefault();
	}

	// One 16px grid that scales with the view; the dots fade a little as it zooms out, so a far view doesn't turn grey.
	const dots = 16;
	const style = camera
		? ({
				"--x": `${camera.x}px`,
				"--y": `${camera.y}px`,
				"--z": camera.z,
				"--g": `${dots * camera.z}px`,
				"--dot": `${0.75 * Math.max(camera.z, 0.8)}px`,
				"--dot-tone": `${Math.round(45 * Math.min(1, 0.4 + 0.6 * camera.z))}%`,
			} as CSSProperties)
		: undefined;

	const connected = (node: FlowNode) => node.type !== "message" || Boolean(resources.connections?.some((item) => item.id === node.connection));

	const stop = () => {
		drag.current = null;
		setPanning(false);
	};

	return (
		<div
			ref={box}
			role='application'
			aria-label='Flow'
			tabIndex={-1}
			style={style}
			onKeyDown={onKeyDown}
			onPointerDown={(event) => {
				if (event.button !== 0 || (event.target instanceof Element && event.target.closest("button,a,input,[role=dialog],[data-hit]"))) return;
				still();
				drag.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
				event.currentTarget.setPointerCapture(event.pointerId);
				setPanning(true);
			}}
			onPointerMove={(event) => {
				const start = drag.current;
				if (!start || start.id !== event.pointerId) return;
				touched.current = true;
				drag.current = { ...start, x: event.clientX, y: event.clientY };
				setCamera((current) => current && { ...current, x: current.x + event.clientX - start.x, y: current.y + event.clientY - start.y });
			}}
			onPointerUp={stop}
			onPointerCancel={stop}
			className={cn(
				"bg-background relative h-full min-h-0 w-full min-w-0 touch-none overflow-hidden outline-none select-none",
				"[background-position:var(--x)_var(--y)] [background-size:var(--g)_var(--g)] bg-[radial-gradient(circle,color-mix(in_oklab,var(--muted)_var(--dot-tone,45%),transparent)_var(--dot),transparent_calc(var(--dot)+0.5px))]",
				gliding && "transition-[background-position,background-size] duration-200 ease-out motion-reduce:transition-none",
				panning ? "cursor-grabbing" : "cursor-grab",
			)}
		>
			<div ref={stage} className={cn("absolute top-0 left-0 origin-top-left [transform:translate(var(--x),var(--y))_scale(var(--z))]", gliding && "transition-transform duration-200 ease-out motion-reduce:transition-none", !camera && "invisible")}>
				<svg aria-hidden='true' className='absolute top-0 left-0 size-px overflow-visible'>
					{wires.map((wire) => {
						const on = travelled.has(wire.key);
						const faded = skipped(wire);
						const lit = hovered === wire.key && !on;

						return (
							<g key={wire.key}>
								<path d={wire.path} fill='none' strokeWidth={2} strokeLinecap='round' vectorEffect='non-scaling-stroke' strokeDasharray={faded ? "4 5" : undefined} className={cn("transition-[stroke,opacity]", on ? "stroke-success" : wireTone, faded && "opacity-50", lit && "stroke-muted opacity-100")} />
								{wire.to && <path d={`M${wire.end.x} ${wire.end.y}l-9 -4.5v9z`} className={cn("transition-[fill,opacity]", on ? "fill-success" : arrowTone, faded && "opacity-50", lit && "fill-muted opacity-100")} />}
								{wire.to && <path d={wire.path} data-hit fill='none' stroke='transparent' strokeWidth={24} pointerEvents='stroke' onPointerEnter={() => setHovered(wire.key)} onPointerLeave={() => setHovered((current) => (current === wire.key ? null : current))} />}
							</g>
						);
					})}
				</svg>

				{wires.map((wire) => {
					const on = travelled.has(wire.key);
					const faded = skipped(wire);
					const midX = (wire.from.x + wire.end.x) / 2;
					const midY = (wire.from.y + wire.end.y) / 2;
					const endX = wire.end.x + (wire.second ? 0 : 14);

					return (
						<Fragment key={wire.key}>
							<span style={at(wire.from.x, wire.from.y)} className={cn(placed, "bg-background pointer-events-none size-3 -translate-1/2 rounded-full border-[1.5px] transition-[border-color,opacity]", on ? "border-success" : "border-[color-mix(in_oklab,var(--muted)_80%,transparent)]", faded && "border-dashed opacity-50", hovered === wire.key && !on && "border-muted opacity-100")} />
							{wire.label && (
								<span style={at(wire.from.x + 16, wire.from.y - (wire.second ? 21 : 22))} className={cn(placed, "text-muted pointer-events-none text-xs font-medium whitespace-nowrap")}>
									{wire.label}
								</span>
							)}
							{wire.to && !readOnly && <AddButton wire={wire} x={wire.node.type === "respond" ? wire.end.x - 48 : midX} y={midY} mid hovered={hovered === wire.key} picking={picking} onPickingChange={onPickingChange} renderPicker={renderPicker} />}
							{!wire.to && !readOnly && <AddButton wire={wire} x={endX} y={wire.end.y + (wire.second ? 14 : 0)} mid={false} hovered={false} picking={picking} onPickingChange={onPickingChange} renderPicker={renderPicker} />}
						</Fragment>
					);
				})}

				{flow.nodes.map((node) => {
					const position = layout.positions[node.id];
					if (!position) return null;
					const look = lookOf(node, {
						resources,
						run,
						shown: props.shown,
						listening: props.listening,
						busy: props.busy,
						problem: problems.get(node.id),
					});
					const title = nodeTitle(node);
					const actions = readOnly ? [] : props.nodeActions(node);

					return (
						<div key={node.id} data-place={node.id} style={at(position.x, position.y)} className={cn(placed, "group/node size-24")}>
							<NodeTile node={node} look={look} connected={connected(node)} selected={props.selected === node.id || props.highlighted === node.id} aria-label={`${title}${look.text ? `, ${look.text}` : ""}`} onClick={() => props.onOpen(node.id)} />
							{actions.length > 0 && (
								<div className='bg-background pointer-events-none absolute -top-10 left-1/2 z-10 flex h-8 -translate-x-1/2 items-center gap-0.5 rounded-lg opacity-0 transition-opacity group-hover/node:pointer-events-auto group-hover/node:opacity-100 group-hover/node:delay-75 group-has-[:focus-visible]/node:pointer-events-auto group-has-[:focus-visible]/node:opacity-100 group-has-[[aria-expanded=true]]/node:pointer-events-auto group-has-[[aria-expanded=true]]/node:opacity-100 after:absolute after:inset-x-0 after:top-full after:h-2 [&_button]:size-8 [&_button]:min-w-0 [&_button]:rounded-lg'>
									{duplicable(node) && (
										<Tooltip delay={400}>
											<Button isIconOnly size='sm' variant='ghost' aria-label={`Duplicate ${title}`} onPress={() => props.onDuplicate(node.id)}>
												<IconCopy size={16} aria-hidden='true' />
											</Button>
											<Tooltip.Content>Duplicate</Tooltip.Content>
										</Tooltip>
									)}
									<RowMenu label={`More actions for ${title}`} items={actions} size='sm' />
								</div>
							)}
							{props.marks?.[node.id] && <span className={cn("bg-surface-secondary text-muted pointer-events-none absolute -top-7 left-1/2 -translate-x-1/2 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap", actions.length > 0 && "transition-opacity group-hover/node:opacity-0 group-has-[:focus-visible]/node:opacity-0 group-has-[[aria-expanded=true]]/node:opacity-0")}>{props.marks[node.id]}</span>}
							<div className={cn("pointer-events-none absolute top-27 text-center", node.type === "verify" ? "-left-5 w-34" : "-left-9 w-42")}>
								<span className='line-clamp-2 text-sm font-medium'>{title}</span>
								<Subtitle text={look.text} className={cn("mt-0.5", look.tone === "danger" ? "text-danger font-medium" : look.tone === "warning" ? "text-warning font-medium" : "text-muted")} />
							</div>
						</div>
					);
				})}
			</div>

			{!readOnly && (
				<div role='status' className='absolute bottom-16 left-5 flex min-h-6 items-center'>
					{props.saveStatus}
				</div>
			)}
			{!readOnly && (
				<div className='border-border bg-surface absolute bottom-4 left-4 flex h-10 items-center rounded-full border p-px shadow-lg'>
					<ZoomButton label='Undo' keys={<ModKeys mac={mac} keys='Z' />} onPress={props.history.onUndo} isDisabled={!props.history.canUndo}>
						<IconArrowBackUp size={20} aria-hidden='true' />
					</ZoomButton>
					<ZoomButton label='Redo' keys={<ModKeys mac={mac} shift keys='Z' />} onPress={props.history.onRedo} isDisabled={!props.history.canRedo}>
						<IconArrowForwardUp size={20} aria-hidden='true' />
					</ZoomButton>
					<span className='bg-border mx-1 h-5 w-px' />
					<ZoomButton label='Fit to view' keys={<Kbd>1</Kbd>} onPress={fit}>
						<IconMaximize size={20} aria-hidden='true' />
					</ZoomButton>
					<ZoomButton
						label='Zoom out'
						keys={<Kbd>-</Kbd>}
						isDisabled={!camera || camera.z <= minZoom + 0.001}
						onPress={() => {
							glide();
							zoomBy(1 / 1.2);
						}}
					>
						<IconMinus size={20} aria-hidden='true' />
					</ZoomButton>
					<ZoomButton
						label='Zoom in'
						keys={<Kbd>+</Kbd>}
						isDisabled={!camera || camera.z >= maxZoom - 0.001}
						onPress={() => {
							glide();
							zoomBy(1.2);
						}}
					>
						<IconPlus size={20} aria-hidden='true' />
					</ZoomButton>
				</div>
			)}

			{props.dock && <div className='absolute bottom-4 left-1/2 flex w-max max-w-[calc(100%-32px)] -translate-x-1/2 justify-center max-xl:bottom-18'>{props.dock}</div>}
		</div>
	);
}

/** Cmd on macOS, Ctrl elsewhere, plus the key. */
function ModKeys({ mac, shift = false, keys }: { mac: boolean; shift?: boolean; keys: string }) {
	return (
		<Kbd>
			{shift && <Kbd.Abbr keyValue='shift' />}
			<Kbd.Abbr keyValue={mac ? "command" : "ctrl"} />
			<Kbd.Content>{keys}</Kbd.Content>
		</Kbd>
	);
}

/** A node's second line under its tile. Cut to one line; the full text shows on hover when it doesn't fit. */
function Subtitle({ text, className }: { text: string; className?: string }) {
	const [cut, setCut] = useState(false);

	return (
		<Tooltip delay={400} isDisabled={!cut}>
			<Tooltip.Trigger aria-hidden='true' tabIndex={-1} className={cn("pointer-events-auto block cursor-default truncate text-xs", className)} onPointerEnter={(event) => setCut(event.currentTarget.scrollWidth > event.currentTarget.clientWidth)}>
				{text}
			</Tooltip.Trigger>
			<Tooltip.Content className='max-w-80 wrap-anywhere'>{text}</Tooltip.Content>
		</Tooltip>
	);
}

type ZoomButtonProps = {
	label: string;
	keys: ReactNode;
	onPress: () => void;
	isDisabled?: boolean;
	children: ReactNode;
};

function ZoomButton({ label, keys, onPress, isDisabled, children }: ZoomButtonProps) {
	return (
		<Tooltip delay={400}>
			<Button isIconOnly variant='ghost' aria-label={label} onPress={onPress} isDisabled={isDisabled} className='size-9 min-w-0 rounded-full'>
				{children}
			</Button>
			<Tooltip.Content>
				<span className='flex items-center gap-2'>
					{label}
					{keys}
				</span>
			</Tooltip.Content>
		</Tooltip>
	);
}

type FlowListProps = Pick<FlowCanvasProps, "flow" | "resources" | "run" | "readOnly" | "listening" | "busy" | "onOpen" | "picking" | "onPickingChange" | "renderPicker">;

/** The flow on a phone: one column top to bottom, the two ways out of a node in boxes below it. */
export function FlowList({ flow, resources, run, readOnly = false, listening, busy, onOpen, picking, onPickingChange, renderPicker }: FlowListProps) {
	const problems = nodeProblems(flow);
	const travelled = new Set(run?.edges ?? []);
	const seen = new Set<string>();

	const addButton = (from: FlowNode, port: string, between: boolean, children: ReactNode, className: string) => {
		const key = edgeKey(from.id, port);

		return (
			<Popover isOpen={picking === key} onOpenChange={(open) => onPickingChange(open ? key : null)}>
				<Button variant='ghost' aria-label={`Add a node after ${nodeTitle(from)}`} className={className}>
					{children}
				</Button>
				<Popover.Content placement='bottom' className='w-80 max-w-[calc(100vw-24px)] p-0'>
					<Popover.Dialog aria-label={`Add a node after ${nodeTitle(from)}`} className='p-0'>
						{renderPicker({ from: from.id, port, between })}
					</Popover.Dialog>
				</Popover.Content>
			</Popover>
		);
	};

	const next = (node: FlowNode, port: string): ReactNode => {
		const target = nodeById(flow, flow.edges.find((edge) => edge.from === node.id && edge.port === port)?.to);
		const on = travelled.has(edgeKey(node.id, port));
		if (target)
			return (
				<>
					<div className={cn("ml-5.5 flex h-10 items-center border-l-2", on ? "border-success" : "border-[color-mix(in_oklab,var(--muted)_70%,transparent)]")}>{!readOnly && addButton(node, port, true, <IconPlus size={16} aria-hidden='true' />, "border-border bg-surface -ml-3.75 size-7 min-w-0 rounded-lg border p-0")}</div>
					{step(target)}
				</>
			);
		if (readOnly) return null;

		return (
			<>
				{addButton(
					node,
					port,
					false,
					<>
						<span className='border-border bg-surface grid size-7 place-items-center rounded-lg border'>
							<IconPlus size={16} aria-hidden='true' />
						</span>
						<span className='text-accent text-xs font-medium'>Add what happens next</span>
					</>,
					"mt-2 h-11 w-full justify-start gap-3 px-2",
				)}
			</>
		);
	};

	const step = (node: FlowNode): ReactNode => {
		if (seen.has(node.id)) return null;
		seen.add(node.id);
		const look = lookOf(node, {
			resources,
			run,
			listening,
			busy,
			problem: problems.get(node.id),
		});
		const ports = flowPorts(node);

		return (
			<div className='flex min-w-0 flex-col'>
				<div className='flex min-h-14 min-w-0 items-center gap-3'>
					<NodeTile node={node} look={look} size='sm' connected={node.type !== "message" || Boolean(resources.connections?.some((item) => item.id === node.connection))} aria-label={`${nodeTitle(node)}${look.text ? `, ${look.text}` : ""}`} onClick={() => onOpen(node.id)} />
					<button type='button' className='min-w-0 flex-1 text-left' onClick={() => onOpen(node.id)} tabIndex={-1} aria-hidden='true'>
						<span className='block truncate text-sm font-semibold'>{nodeTitle(node)}</span>
						<span className={cn("block truncate text-xs", look.tone === "danger" ? "text-danger" : look.tone === "warning" ? "text-warning" : "text-muted")}>{look.text}</span>
					</button>
				</div>
				{ports.length === 2 ? (
					// The branches hang off the node's own line, like a tree, so each one visibly belongs to it.
					<div className='ml-5.5 flex min-w-0 flex-col'>
						{(node.type === "verify" ? [ports[1], ports[0]] : ports).map((port, index, all) => {
							const on = travelled.has(edgeKey(node.id, port.id));
							const last = index === all.length - 1;

							return (
								<div key={port.id} className={cn("relative min-w-0 pt-3 pb-2 pl-6", !last && "border-l-2", !last && (all.slice(index + 1).some((later) => travelled.has(edgeKey(node.id, later.id))) ? "border-success" : "border-[color-mix(in_oklab,var(--muted)_70%,transparent)]"))}>
									<span aria-hidden='true' className={cn("absolute top-0 h-6 w-6 rounded-bl-xl border-b-2 border-l-2", last ? "left-0" : "-left-0.5", on ? "border-success" : "border-[color-mix(in_oklab,var(--muted)_70%,transparent)]")} />
									<span className={cn("relative inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium", on ? "bg-success-soft text-success-soft-foreground" : "bg-default text-muted")}>{port.label}</span>
									<div className='-ml-0.5'>{next(node, port.id)}</div>
								</div>
							);
						})}
					</div>
				) : (
					ports.length === 1 && next(node, ports[0].id)
				)}
			</div>
		);
	};

	return <div className='flex min-w-0 flex-col px-4 pt-4 pb-40'>{step(webhookOf(flow))}</div>;
}
