"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Spinner } from "@heroui/react";
import { IconCheck, IconChevronRight, IconExclamationMark, IconFlask, IconX } from "@tabler/icons-react";
import { nodeTitle, type FlowDefinition, type FlowNode } from "@contracts/flow";
import { StatusChip } from "@components/ui/status-chip";
import { notify } from "@lib/feedback";
import { cn } from "@lib/cn";
import { formatBytes, formatElapsed, formatTime, pluralize } from "@lib/format";
import { httpStatusOf } from "@lib/status";
import { nodeById } from "./flow-model";
import { DataGroup, ValueTree } from "./flow-data";
import { NodeIcon } from "./flow-icons";
import { canSendForReal, MockedCard, mockedRequest, sendForReal, type SendNode, type SentResult } from "./flow-mock";
import { requestTitle, runLine, type FlowRequest, type FlowRun, type NodeRun, type NodeState } from "./flow-run";
import type { Connection, Destination } from "./flow-setup";

type RunPanelProps = {
	flow: FlowDefinition;
	run: FlowRun;
	request: FlowRequest;
	/** How long the test took on the server, when it ran there. */
	durationMs: number | null;
	/** The flow changed since this test. */
	stale: boolean;
	endpointId: string;
	connections: Connection[];
	destination: Destination | null;
	canSend: boolean;
	/** The node the canvas has selected: its row opens and comes into view. */
	active: string | null;
	testing: boolean;
	onHover: (id: string | null) => void;
	onSelect: (id: string) => void;
	onOpen: (id: string) => void;
	onTest: () => void;
	onClose: () => void;
};

const isSend = (node: FlowNode): node is SendNode => node.type === "send" || node.type === "message";

/** The mark at the end of a row, in the same colours as the disc on the canvas. */
const stateMarks: Partial<Record<NodeState, { icon: typeof IconCheck; className: string; label: string }>> = {
	ok: { icon: IconCheck, className: "text-success", label: "Ran" },
	refused: { icon: IconCheck, className: "text-success", label: "Ran" },
	would: { icon: IconCheck, className: "text-success", label: "Ran" },
	setup: { icon: IconExclamationMark, className: "text-warning", label: "Needs setup" },
	broke: { icon: IconX, className: "text-danger", label: "Stopped" },
};

function StateMark({ state }: { state: NodeState }) {
	const mark = stateMarks[state];
	if (!mark) return <span aria-hidden='true' className='size-4 shrink-0' />;
	const Icon = mark.icon;

	return <Icon size={16} stroke={2.25} aria-label={mark.label} className={cn("shrink-0", mark.className)} />;
}

/** The last test as a list that follows the request: what came in, what each node did, and what would go out. */
export function RunPanel({ flow, run, request, durationMs, stale, endpointId, connections, destination, canSend, active, testing, onHover, onSelect, onOpen, onTest, onClose }: RunPanelProps) {
	const [expanded, setExpanded] = useState<string | null>(null);
	const [sent, setSent] = useState<Record<string, SentResult>>({});
	const [sending, setSending] = useState<string | null>(null);
	const list = useRef<HTMLOListElement>(null);

	const failed = run.order.find((id) => run.runs[id].state === "broke" || run.runs[id].state === "setup");
	// The node open on the canvas wins; otherwise the row opened here, and at first the node that stopped.
	const open = active ?? (expanded === null ? (failed ?? null) : expanded);

	// A node selected on the canvas opens its row here.
	useEffect(() => {
		if (!active) return;
		list.current?.querySelector(`[data-row="${CSS.escape(active)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
	}, [active]);

	const context = { connections, destination, payload: request.payload };
	const status = run.answer?.status ?? null;

	async function send(node: SendNode, state: NodeRun) {
		setSending(node.id);
		try {
			const result = await sendForReal(node, state, { ...context, endpointId });
			setSent((current) => ({ ...current, [node.id]: result }));
		} catch (cause) {
			notify.failed("Couldn't send it", { description: cause instanceof Error ? cause.message : undefined, retry: () => void send(node, state) });
		} finally {
			setSending(null);
		}
	}

	return (
		<aside aria-label='Test run' className='border-border bg-surface flex w-90 shrink-0 flex-col border-l max-md:absolute max-md:inset-0 max-md:z-20 max-md:w-full'>
			<div className='border-border flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4'>
				<span className='flex-1 text-sm font-semibold'>Test run</span>
				<Button size='sm' variant='ghost' className='h-7 rounded-full' onPress={onTest} isPending={testing}>
					{testing ? <Spinner size='sm' color='current' aria-hidden='true' /> : <IconFlask size={16} aria-hidden='true' />}
					{testing ? "Testing" : "Test again"}
				</Button>
				<Button isIconOnly size='sm' variant='ghost' aria-label='Close test run' className='size-7 min-w-0' onPress={onClose}>
					<IconX size={16} aria-hidden='true' />
				</Button>
			</div>

			<div className='border-border flex shrink-0 flex-col gap-1 border-b px-4 py-3'>
				<p className='flex min-w-0 items-center gap-2'>
					{status !== null && <StatusChip domain='http' status={httpStatusOf(status).key} label={String(status)} className='tabular-nums' />}
					<span className='min-w-0 truncate text-sm font-medium'>{status === null ? "No answer yet" : `The sender got ${status}`}</span>
				</p>
				{/* The stale note joins this line instead of adding one, so the header keeps its height. */}
				<p className='text-muted truncate text-xs tabular-nums'>
					{[pluralize(run.order.length, "step"), durationMs === null ? null : formatElapsed(Math.max(1, durationMs)), request.kind === "example" ? "Example request" : request.receivedAt ? `Request from ${formatTime(request.receivedAt)}` : null].filter(Boolean).join(" · ")}
					{stale && <span className='text-warning'> · Flow changed</span>}
				</p>
			</div>

			<ol ref={list} aria-busy={testing} className={cn("min-h-0 flex-1 overflow-y-auto py-2 transition-opacity", testing && "opacity-50")} onPointerLeave={() => onHover(null)}>
				{run.order.map((id, index) => {
					const node = nodeById(flow, id);
					const state = run.runs[id];
					if (!node || !state) return null;
					const isOpen = open === id;
					const tone = state.state === "broke" ? "danger" : state.state === "setup" ? "warning" : null;
					const stored = node.type === "respond" && node.store && index < run.order.length - 1;

					return (
						<li key={id} data-row={id} className='flex flex-col' onPointerEnter={() => onHover(id)}>
							<div className={cn("mx-2 flex min-w-0 items-start gap-1 rounded-lg", isOpen && (tone === "danger" ? "bg-danger-soft" : "bg-default"))}>
								<button
									type='button'
									aria-expanded={isOpen}
									onClick={() => {
										setExpanded(isOpen ? "" : id);
										onSelect(id);
									}}
									className={cn("flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]", !isOpen && "hover:bg-default/40")}
								>
									<NodeIcon node={node} size={16} />
									<span className='min-w-0 flex-1'>
										<span className='block truncate text-sm font-medium'>{nodeTitle(node)}</span>
										<span className={cn("block truncate text-xs", tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-muted")}>{node.type === "webhook" ? `${request.method} ${requestTitle(request)}${request.bytes ? ` · ${formatBytes(request.bytes)}` : ""}` : runLine(node, state)}</span>
									</span>
									<span className='flex shrink-0 items-center gap-1'>
										<StateMark state={state.state} />
										<IconChevronRight size={14} aria-hidden='true' className={cn("text-muted shrink-0 transition-transform", isOpen && "rotate-90")} />
									</span>
								</button>
							</div>
							{isOpen && (
								<div className='flex min-w-0 flex-col gap-2 pt-1 pr-4 pb-3 pl-11'>
									<RowDetails node={node} state={state} />
									{isSend(node) && (
										<>
											<MockedCard node={node} request={mockedRequest(node, state, context)} sent={sent[node.id]?.of === JSON.stringify(node) ? sent[node.id] : undefined} />
											{canSend && canSendForReal(node, context) && (
												<Button size='sm' variant='outline' className='self-start rounded-full' isPending={sending === node.id} onPress={() => void send(node, state)}>
													Send for real
												</Button>
											)}
										</>
									)}
									<Button size='sm' variant='ghost' className='h-7 self-start rounded-full px-2' onPress={() => onOpen(id)}>
										Open node
									</Button>
								</div>
							)}
							{stored && (
								<p className='text-muted mx-4 my-1 flex items-center gap-2 text-xs'>
									<span className='bg-border h-px flex-1' />
									Event stored, the sender is done
									<span className='bg-border h-px flex-1' />
								</p>
							)}
						</li>
					);
				})}
			</ol>
		</aside>
	);
}

/** What one node got or made in this run. */
function RowDetails({ node, state }: { node: FlowNode; state: NodeRun }) {
	if (state.state === "broke" || state.state === "setup")
		return (
			<p className={cn("text-sm wrap-anywhere", state.state === "broke" ? "text-danger" : "text-warning")}>
				{state.why}
				{state.line ? ` (line ${state.line})` : ""}
			</p>
		);

	if (node.type === "webhook")
		return (
			<DataGroup title='Body' count={typeof state.scope.body === "object" && state.scope.body ? pluralize(Object.keys(state.scope.body).length, "field") : "1 value"}>
				<ValueTree value={state.scope.body} path='body' />
			</DataGroup>
		);

	if (node.type === "respond" && state.answer)
		return (
			<div className='border-border bg-surface rounded-xl border p-3'>
				<p className='text-sm font-medium'>HTTP {state.answer.status}</p>
				<p className='text-muted mb-2 text-xs'>{state.answer.contentType}</p>
				<pre className='max-h-40 overflow-auto font-mono text-[13px] wrap-anywhere whitespace-pre-wrap'>{state.answer.body || <span className='text-muted'>No body</span>}</pre>
			</div>
		);

	if ((node.type === "set" || node.type === "code") && state.added && Object.keys(state.added).length) return <ValueTree value={state.added} path='data' />;

	if (node.type === "condition" && state.value !== undefined) return <p className='text-muted text-xs wrap-anywhere'>Compared: {state.value || "empty"}</p>;

	if (state.note) return <p className='text-muted text-xs'>{state.note}</p>;

	if (state.logs?.length)
		return (
			<ul className='flex flex-col gap-1'>
				{state.logs.map((entry, index) => (
					<li key={index} className={cn("font-mono text-xs wrap-anywhere", entry.level === "error" ? "text-danger" : entry.level === "warn" ? "text-warning" : "text-foreground")}>
						{entry.message}
					</li>
				))}
			</ul>
		);

	return null;
}
