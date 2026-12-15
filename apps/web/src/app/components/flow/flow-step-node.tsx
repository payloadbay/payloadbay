"use client";

import { memo } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { IconAlertCircle, IconArrowFork, IconBraces, IconFileCode, IconMailForward, IconPlayerPlay, IconRotateClockwise, IconSend, IconShieldCheck, IconTrash, IconWebhook, type Icon } from "@tabler/icons-react";
import { flowNodeCatalog, nodeTitle, type FlowNode, type FlowNodeType } from "@contracts/flow";
import { cn } from "@lib/cn";

export const stepIcons: Record<FlowNodeType, Icon> = {
	webhook: IconWebhook,
	event: IconPlayerPlay,
	verify: IconShieldCheck,
	condition: IconArrowFork,
	code: IconBraces,
	script: IconFileCode,
	respond: IconSend,
	deliver: IconMailForward,
	drop: IconTrash,
	retry: IconRotateClockwise,
};

export type StepNodeData = {
	node: FlowNode;
	summary: string;
	/** Problems the validator attributes to this step. */
	problems: number;
	/** The outcome the last test run logged for this step, when it was reached. */
	outcome?: string;
	editable: boolean;
};

export type StepNode = Node<StepNodeData, "step">;

/** A step on the canvas: icon, title, one-line summary and its outlets on the right. */
export const FlowStepNode = memo(function FlowStepNode({ data, selected }: NodeProps<StepNode>) {
	const { node, summary, problems, outcome, editable } = data;
	const info = flowNodeCatalog[node.type];
	const StepIcon = stepIcons[node.type];
	const terminal = info.ports.length === 0;

	return (
		<div className={cn("bg-surface text-foreground relative w-56 rounded-xl border shadow-sm transition-shadow", selected ? "border-accent ring-accent/30 ring-2" : problems ? "border-danger" : "border-border", outcome !== undefined && "outline-success outline outline-2 outline-offset-2")}>
			{!info.start && <Handle type='target' position={Position.Left} isConnectable={editable} className='!size-3 !border-2' aria-label={`Into ${nodeTitle(node)}`} />}
			<div className='flex min-w-0 items-start gap-2.5 p-3'>
				<span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", info.start ? "bg-accent-soft text-accent" : terminal ? "bg-surface-secondary text-foreground" : "bg-surface-secondary text-muted")}>
					<StepIcon size={18} aria-hidden='true' />
				</span>
				<div className='flex min-w-0 flex-1 flex-col'>
					<span className='truncate text-sm font-medium' title={nodeTitle(node)}>
						{nodeTitle(node)}
					</span>
					<span className='text-muted truncate text-xs' title={summary}>
						{summary}
					</span>
					{outcome !== undefined && <span className='text-success mt-1 truncate font-mono text-[0.6875rem]'>{outcome ? `→ ${outcome}` : "reached"}</span>}
				</div>
				{problems > 0 && (
					<span className='text-danger shrink-0' aria-label={`${problems} ${problems === 1 ? "problem" : "problems"}`} title={`${problems} ${problems === 1 ? "problem" : "problems"}`}>
						<IconAlertCircle size={18} aria-hidden='true' />
					</span>
				)}
			</div>
			{info.ports.length > 0 && (
				<div className='border-border flex flex-col gap-1 border-t px-3 py-1.5'>
					{info.ports.map((port) => (
						<div key={port.id} className='relative flex h-5 items-center justify-end'>
							<span className={cn("text-xs", port.required ? "text-muted" : "text-muted/70")}>{info.ports.length > 1 || port.id !== "next" ? port.label : "Next"}</span>
							<Handle type='source' position={Position.Right} id={port.id} isConnectable={editable} className='!size-3 !border-2' style={{ top: "50%", right: -12 }} aria-label={`${port.label} outlet of ${nodeTitle(node)}`} />
						</div>
					))}
				</div>
			)}
		</div>
	);
});
