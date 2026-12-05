"use client";

import { Group, Panel, Separator, useDefaultLayout, type PanelImperativeHandle } from "react-resizable-panels";
import { createContext, useContext, useImperativeHandle, useRef, type ComponentProps } from "react";
import { IconGripVertical, IconGripHorizontal } from "@tabler/icons-react";
import { cn } from "@lib/cn";

const Orientation = createContext<"horizontal" | "vertical">("horizontal");
const storage = {
	getItem(key: string) {
		try {
			return typeof window === "undefined" ? null : window.localStorage.getItem(key);
		} catch {
			return null;
		}
	},
	setItem(key: string, value: string) {
		try {
			window.localStorage.setItem(key, value);
		} catch {
			/* Storage can be unavailable in private or embedded contexts. */
		}
	},
};
const noStorage = { getItem: () => null, setItem: () => {} };

export interface ResizableProps extends ComponentProps<typeof Group> {
	autoSaveId?: string;
	storage?: Parameters<typeof useDefaultLayout>[0]["storage"];
}

export interface ResizablePanelProps extends ComponentProps<typeof Panel> {
	onCollapse?: () => void;
	onExpand?: () => void;
}

export interface ResizableHandleProps extends ComponentProps<typeof Separator> {
	type?: "line" | "pill" | "drag";
	withIndicator?: boolean;
}

function percent(value: string | number | undefined) {
	return typeof value === "number" ? `${value}%` : value;
}

function ResizablePanel({ defaultSize, minSize, maxSize, collapsedSize, onCollapse, onExpand, onResize, panelRef, ...props }: ResizablePanelProps) {
	const handle = useRef<PanelImperativeHandle | null>(null);
	const collapsed = useRef<boolean | undefined>(undefined);

	useImperativeHandle(
		panelRef,
		() => ({
			collapse: () => handle.current?.collapse(),
			expand: () => handle.current?.expand(),
			getSize: () => handle.current!.getSize(),
			isCollapsed: () => handle.current?.isCollapsed() ?? false,
			resize: (size) => handle.current?.resize(size),
		}),
		[],
	);

	return (
		<Panel
			{...props}
			defaultSize={percent(defaultSize)}
			minSize={percent(minSize)}
			maxSize={percent(maxSize)}
			collapsedSize={percent(collapsedSize)}
			panelRef={handle}
			onResize={(size, id, previous) => {
				const next = handle.current?.isCollapsed();
				if (next !== undefined && collapsed.current !== undefined && next !== collapsed.current) {
					if (next) onCollapse?.();
					else onExpand?.();
				}

				collapsed.current = next;
				onResize?.(size, id, previous);
			}}
		/>
	);
}

export const Resizable = Object.assign(
	function ResizableRoot({ autoSaveId, storage: customStorage, orientation = "horizontal", defaultLayout, onLayoutChanged, className, ...props }: ResizableProps) {
		const saved = useDefaultLayout({ id: autoSaveId ?? "resizable-unpersisted", storage: autoSaveId ? (customStorage ?? storage) : noStorage });

		return (
			<Orientation value={orientation}>
				{/* The group sets its own inline height, so the caller's sizing classes belong to this wrapper. */}
				<div className={cn("size-full", className)}>
					<Group
						{...props}
						orientation={orientation}
						defaultLayout={defaultLayout ?? (autoSaveId ? saved.defaultLayout : undefined)}
						onLayoutChanged={(layout, meta) => {
							if (autoSaveId) saved.onLayoutChanged(layout, meta);
							onLayoutChanged?.(layout, meta);
						}}
					/>
				</div>
			</Orientation>
		);
	},
	{
		Panel: ResizablePanel,
		Handle: function Handle({ type = "line", withIndicator = type !== "line", children, className, ...props }: ResizableHandleProps) {
			const orientation = useContext(Orientation);

			const Icon = orientation === "horizontal" ? IconGripVertical : IconGripHorizontal;

			return (
				<Separator
					{...props}
					aria-label={props["aria-label"] ?? "Resize handle"}
					className={cn(
						"group/handle bg-separator text-muted hover:bg-separator-secondary data-[separator=hover]:bg-separator-secondary active:bg-accent-soft data-[separator=active]:bg-accent-soft focus-visible:outline-focus relative flex min-h-0 w-px min-w-0 flex-[0_0_1px] cursor-col-resize touch-none items-center justify-center transition-colors duration-120 ease-in-out outline-none select-none before:absolute before:inset-y-0 before:-inset-x-1 before:z-1 before:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 motion-reduce:transition-none data-[orientation=vertical]:h-px data-[orientation=vertical]:w-full data-[orientation=vertical]:basis-px data-[orientation=vertical]:cursor-row-resize data-[orientation=vertical]:before:-inset-y-1 data-[orientation=vertical]:before:inset-x-0",
						className,
					)}
					data-type={type}
					data-orientation={orientation}
				>
					{children ??
						(withIndicator &&
							(type === "drag" ? (
								<span className='bg-default text-muted group-hover/handle:bg-default-hover group-hover/handle:text-foreground absolute flex h-5 w-3.25 items-center justify-center rounded-md transition-colors duration-120 ease-in-out group-data-[orientation=vertical]/handle:h-3.25 group-data-[orientation=vertical]/handle:w-5 motion-reduce:transition-none'>
									<Icon size={10} />
								</span>
							) : (
								<span className='bg-default group-hover/handle:bg-default-hover absolute h-8 w-1.5 rounded-full transition-colors duration-120 ease-in-out group-data-[orientation=vertical]/handle:h-1.5 group-data-[orientation=vertical]/handle:w-8 motion-reduce:transition-none' />
							)))}
				</Separator>
			);
		},
	},
);
