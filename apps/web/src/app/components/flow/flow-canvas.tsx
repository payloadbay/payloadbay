"use client";

import "@xyflow/react/dist/style.css";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { Background, BackgroundVariant, Controls, MarkerType, ReactFlow, ReactFlowProvider, ViewportPortal, useEdgesState, useNodesState, useReactFlow, type Connection, type Edge, type IsValidConnection, type OnDelete, type OnNodeDrag, type OnNodesChange } from "@xyflow/react";
import { flowLaneNames, flowLanes, flowNodeCatalog, nodeTitle, type FlowDefinition, type FlowLane, type FlowNodeType } from "@contracts/flow";
import { cn } from "@lib/cn";
import { connect, nodeById, problemsByNode, removeNodes, stepSummary, type FlowTraceStep, dragType, canvasMinZoom, viewportFor } from "./flow-model";
import { FlowStepNode, type StepNode } from "./flow-step-node";

type FlowCanvasProps = {
	flow: FlowDefinition;
	problems: { nodeId?: string; message: string }[];
	selectedId: string | null;
	onSelect: (id: string | null) => void;
	onChange: (update: (previous: FlowDefinition) => FlowDefinition) => void;
	/** Drops from the Add step list land as a new step of that type at the pointer. */
	onDropStep?: (type: FlowNodeType, lane: FlowLane, position: { x: number; y: number }) => void;
	/** The path the last test run took, to light up the steps it passed. */
	trace?: FlowTraceStep[];
	editable: boolean;
	destination?: string | null;
	className?: string;
};

const nodeTypes = { step: FlowStepNode };

/** Gap between the two lanes on the canvas; node positions are stored per lane, so the processing lane is shifted down. */
const laneGap = 120;

const laneHeadroom = 60;

const laneBottom = 180;

function laneOffsets(flow: FlowDefinition) {
	const ingressHeight = Math.max(0, ...flow.nodes.filter((node) => node.lane === "ingress").map((node) => node.position.y)) + laneBottom;

	return { ingress: 0, processing: ingressHeight + laneGap };
}

function Canvas({ flow, problems, selectedId, onSelect, onChange, onDropStep, trace, editable, destination, className }: FlowCanvasProps) {
	const instance = useReactFlow();

	const offsets = useMemo(() => laneOffsets(flow), [flow]);

	const byNode = useMemo(() => problemsByNode(problems), [problems]);

	const reached = useMemo(() => new Map((trace ?? []).map((step) => [step.step, step.outcome])), [trace]);

	const derived = useMemo<StepNode[]>(
		() =>
			flow.nodes.map((node) => ({
				id: node.id,
				type: "step",
				position: { x: node.position.x, y: node.position.y + offsets[node.lane] },
				data: {
					node,
					summary: stepSummary(node, { destination }),
					problems: byNode.get(node.id)?.length ?? 0,
					outcome: reached.has(node.id) ? reached.get(node.id) : undefined,
					editable,
				},
				selected: node.id === selectedId,
				draggable: editable,
				deletable: editable && !flowNodeCatalog[node.type].start,
				ariaLabel: `Step: ${nodeTitle(node)}`,
			})),
		[flow, offsets, byNode, reached, editable, destination, selectedId],
	);

	const derivedEdges = useMemo<Edge[]>(
		() =>
			flow.edges.map((edge) => {
				const from = nodeById(flow, edge.from);
				const port = from ? flowNodeCatalog[from.type].ports.find((candidate) => candidate.id === edge.port) : undefined;
				const labelled = from ? flowNodeCatalog[from.type].ports.length > 1 : false;

				return {
					id: `${edge.from}:${edge.port}->${edge.to}`,
					source: edge.from,
					sourceHandle: edge.port,
					target: edge.to,
					type: "smoothstep",
					label: labelled ? port?.label : undefined,
					deletable: editable,
					markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
					animated: reached.has(edge.from) && reached.has(edge.to),
					ariaLabel: `${port?.label ?? edge.port} of ${from ? nodeTitle(from) : edge.from} leads to ${nodeTitle(nodeById(flow, edge.to) ?? { type: "code" })}`,
				};
			}),
		[flow, editable, reached],
	);

	const [nodes, setNodes, applyNodeChanges] = useNodesState<StepNode>(derived);
	const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(derivedEdges);

	// The flow is the source of truth; measured sizes and an ongoing drag stay with the canvas.
	useEffect(() => {
		setNodes((previous) => {
			const known = new Map(previous.map((node) => [node.id, node]));

			return derived.map((node) => {
				const before = known.get(node.id);

				return before
					? {
							...before,
							...node,
							position: before.dragging ? before.position : node.position,
							measured: before.measured,
						}
					: node;
			});
		});
	}, [derived, setNodes]);

	useEffect(() => {
		setEdges(derivedEdges);
	}, [derivedEdges, setEdges]);

	const laneBands = useMemo(
		() =>
			flowLanes.map((lane) => {
				const laneNodes = flow.nodes.filter((node) => node.lane === lane);
				const minX = Math.min(0, ...laneNodes.map((node) => node.position.x)) - 40;
				const maxX = Math.max(320, ...laneNodes.map((node) => node.position.x + 224)) + 40;
				const height = lane === "ingress" ? offsets.processing - laneGap + laneHeadroom : Math.max(0, ...laneNodes.map((node) => node.position.y)) + laneBottom + laneHeadroom;

				return {
					lane,
					x: minX,
					y: offsets[lane] - laneHeadroom,
					width: maxX - minX,
					height,
				};
			}),
		[flow, offsets],
	);

	// Fit once the steps are measured, and again whenever a step is added, so a new step never lands out of sight.
	// The lanes are wider than their steps, so the view fits the lanes, at no more than 100 %.
	const fittedIds = useRef<Set<string> | null>(null);

	const fitFrame = useRef(0);

	const wrapper = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!nodes.length || !nodes.every((node) => node.measured)) return;
		const added = fittedIds.current === null || nodes.some((node) => !fittedIds.current!.has(node.id));
		fittedIds.current = new Set(nodes.map((node) => node.id));
		if (!added) return;
		// React Flow takes a new step's measured size into its own store after this render, so fit on the next frame.
		// Later renders must not cancel it (they run right away for unrelated updates); only unmounting does.
		cancelAnimationFrame(fitFrame.current);
		fitFrame.current = requestAnimationFrame(() => {
			const box = wrapper.current?.getBoundingClientRect();
			if (box?.width && box.height) void instance.setViewport(viewportFor(laneBands, box));
		});
	}, [nodes, instance, laneBands]);

	useEffect(() => () => cancelAnimationFrame(fitFrame.current), []);

	// The selected step belongs to the page, which passes it back in as `selectedId`. Only selections the user makes on the
	// canvas (a click, Enter on a focused step, a click on the empty canvas) are reported up. Reporting React Flow's own
	// selection state instead would echo every programmatic selection back and forth without end.
	const onNodesChange = useCallback<OnNodesChange<StepNode>>(
		(changes) => {
			const selections = changes.getByType("select");
			if (selections.length) {
				const chosen = selections.find((change) => change.selected);
				if (chosen) {
					if (chosen.id !== selectedId) onSelect(chosen.id);
				} else if (selections.some((change) => change.id === selectedId)) onSelect(null);
			}

			applyNodeChanges(changes);
		},
		[applyNodeChanges, onSelect, selectedId],
	);

	// Finished moves go back to the flow in lane coordinates; the canvas keeps the node where it was dropped meanwhile.
	const onNodeDragStop = useCallback<OnNodeDrag<StepNode>>(
		(_event, _node, moved) => {
			onChange((previous) => {
				let next = previous;
				for (const item of moved) {
					const lane = item.data.node.lane;
					next = { ...next, nodes: next.nodes.map((node) => (node.id === item.id ? { ...node, position: { x: Math.round(item.position.x), y: Math.round(Math.max(0, item.position.y - offsets[lane])) } } : node)) };
				}

				return next;
			});
		},
		[onChange, offsets],
	);

	const onDelete = useCallback<OnDelete<StepNode, Edge>>(
		({ nodes: removedNodes, edges: removedEdges }) => {
			const ids = removedNodes.map((node) => node.id);
			const edgeIds = new Set(removedEdges.map((edge) => edge.id));
			onChange((previous) => {
				const next = ids.length ? removeNodes(previous, ids) : previous;

				return edgeIds.size ? { ...next, edges: next.edges.filter((edge) => !edgeIds.has(`${edge.from}:${edge.port}->${edge.to}`)) } : next;
			});
			if (selectedId && ids.includes(selectedId)) onSelect(null);
		},
		[onChange, selectedId, onSelect],
	);

	const isValidConnection = useCallback<IsValidConnection<Edge>>(
		(connection) => {
			const from = nodeById(flow, connection.source);
			const to = nodeById(flow, connection.target);
			if (!from || !to || !connection.sourceHandle) return false;
			if (from.lane !== to.lane || from.id === to.id) return false;

			return !flowNodeCatalog[to.type].start;
		},
		[flow],
	);

	const onConnect = useCallback(
		(connection: Connection) => {
			if (!connection.sourceHandle) return;
			onChange((previous) => connect(previous, { from: connection.source, port: connection.sourceHandle!, to: connection.target }));
		},
		[onChange],
	);

	const onDrop = useCallback(
		(event: React.DragEvent) => {
			const type = event.dataTransfer.getData(dragType) as FlowNodeType;
			if (!type || !onDropStep) return;
			event.preventDefault();
			const point = instance.screenToFlowPosition({ x: event.clientX, y: event.clientY });
			const lane: FlowLane = point.y >= offsets.processing - laneGap / 2 ? "processing" : "ingress";
			onDropStep(type, lane, { x: Math.round(point.x), y: Math.round(Math.max(0, point.y - offsets[lane])) });
		},
		[instance, offsets, onDropStep],
	);

	return (
		<div className={cn("border-border bg-surface-secondary relative min-h-0 w-full overflow-hidden rounded-2xl border", className)} data-testid='flow-canvas' ref={wrapper}>
			<ReactFlow<StepNode, Edge>
				nodes={nodes}
				edges={edges}
				nodeTypes={nodeTypes}
				onNodesChange={onNodesChange}
				onEdgesChange={onEdgesChange}
				onNodeDragStop={onNodeDragStop}
				onDelete={onDelete}
				onConnect={onConnect}
				isValidConnection={isValidConnection}
				onDragOver={(event) => {
					if (event.dataTransfer.types.includes(dragType)) {
						event.preventDefault();
						event.dataTransfer.dropEffect = "move";
					}
				}}
				onDrop={onDrop}
				nodesConnectable={editable}
				nodesDraggable={editable}
				elementsSelectable
				deleteKeyCode={editable ? ["Backspace", "Delete"] : null}
				multiSelectionKeyCode={null}
				minZoom={canvasMinZoom}
				maxZoom={1.5}
				proOptions={{ hideAttribution: true }}
				defaultEdgeOptions={{ type: "smoothstep" }}
				aria-label='Flow canvas'
			>
				<ViewportPortal>
					{laneBands.map((band) => (
						<div key={band.lane} aria-hidden='true' className='border-border/70 bg-surface/40 pointer-events-none absolute rounded-3xl border border-dashed' style={{ transform: `translate(${band.x}px, ${band.y}px)`, width: band.width, height: band.height }}>
							<span className='text-muted absolute top-3 left-4 text-xs font-medium tracking-wide uppercase'>{flowLaneNames[band.lane]}</span>
						</div>
					))}
				</ViewportPortal>
				<Background variant={BackgroundVariant.Dots} gap={20} size={1.5} />
				<Controls showInteractive={false} position='bottom-right' className='max-sm:hidden' />
			</ReactFlow>
		</div>
	);
}

/** The route's flow as a diagram: two lanes, draggable steps, connections between outlets. */
export function FlowCanvas(props: FlowCanvasProps) {
	return (
		<ReactFlowProvider>
			<Canvas {...props} />
		</ReactFlowProvider>
	);
}
