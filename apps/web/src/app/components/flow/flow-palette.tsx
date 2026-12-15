"use client";

import { Tooltip } from "@heroui/react";
import { flowLaneNames, flowLanes, flowNodeCatalog, type FlowLane, type FlowNodeType } from "@contracts/flow";
import { cn } from "@lib/cn";
import { addableTypes, dragType } from "./flow-model";
import { stepIcons } from "./flow-step-node";

type StepPaletteProps = {
	onAdd: (type: FlowNodeType, lane: FlowLane) => void;
	disabled?: boolean;
	/** The lane whose steps are highlighted, usually that of the selected step. */
	lane?: FlowLane | null;
};

/** The steps that can be added, per lane. Click adds one after the selected step; drag it to place it on the canvas. */
export function StepPalette({ onAdd, disabled = false, lane }: StepPaletteProps) {
	return (
		<div className='flex min-w-0 flex-col gap-2' role='group' aria-label='Add step'>
			{flowLanes.map((current) => (
				<div key={current} className={cn("flex min-w-0 flex-wrap items-center gap-1.5", lane && lane !== current && "opacity-70")}>
					<span className='text-muted w-full text-xs font-medium tracking-wide uppercase sm:w-44'>{flowLaneNames[current]}</span>
					{addableTypes[current].map((type) => {
						const info = flowNodeCatalog[type];
						const StepIcon = stepIcons[type];

						return (
							<Tooltip key={type} delay={400}>
								<button
									type='button'
									disabled={disabled}
									draggable={!disabled}
									aria-label={`Add ${info.title} (${flowLaneNames[current].toLowerCase()})`}
									className='border-border bg-surface hover:bg-surface-secondary focus-visible:outline-focus flex h-8 cursor-grab items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium outline-none focus-visible:outline-2 focus-visible:outline-offset-2 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-50'
									onClick={() => onAdd(type, current)}
									onDragStart={(event) => {
										event.dataTransfer.setData(dragType, type);
										event.dataTransfer.effectAllowed = "move";
									}}
								>
									<StepIcon size={14} aria-hidden='true' className='text-muted' />
									{info.title}
								</button>
								<Tooltip.Content>{info.description} Click to add, or drag onto the canvas.</Tooltip.Content>
							</Tooltip>
						);
					})}
				</div>
			))}
		</div>
	);
}
