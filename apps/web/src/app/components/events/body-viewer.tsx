"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Button, ToggleButton, ToggleButtonGroup, Tooltip } from "@heroui/react";
import { IconCopy, IconDownload, IconTextWrap } from "@tabler/icons-react";
import { notify } from "@lib/feedback";
import { formatBytes } from "@lib/format";
import { cn } from "@lib/cn";

type BodyViewerProps = {
	/** The decoded text. */
	value: string;
	/** Accessible name of the body (also used by tests): "Original request body". */
	label: string;
	contentType?: string;
	/** File name for the download button. */
	fileName?: string;
	/** Extra controls on the left of the toolbar, such as Body / Headers tabs. */
	toolbar?: ReactNode;
	className?: string;
};

function prettify(value: string) {
	try {
		return JSON.stringify(JSON.parse(value), null, 2);
	} catch {
		return null;
	}
}

/** Read-only request or response body: line numbers, Pretty / Raw for JSON, wrap, copy and download. */
export function BodyViewer({ value, label, contentType, fileName, toolbar, className }: BodyViewerProps) {
	const pretty = useMemo(() => prettify(value), [value]);

	const [mode, setMode] = useState<"pretty" | "raw">("pretty");
	const [wrap, setWrap] = useState(false);

	const shown = mode === "pretty" && pretty !== null ? pretty : value;
	const lines = shown.split("\n");
	const bytes = new TextEncoder().encode(value).length;

	async function copy() {
		try {
			await navigator.clipboard.writeText(value);
			notify.done(`${label} copied`);
		} catch {
			notify.failed("Couldn't copy", { description: "Select the text and copy it by hand." });
		}
	}

	function download() {
		const url = URL.createObjectURL(new Blob([value], { type: contentType || "text/plain" }));
		const link = document.createElement("a");
		link.href = url;
		link.download = fileName ?? "body.txt";
		link.click();
		URL.revokeObjectURL(url);
	}

	return (
		<div className={cn("flex min-w-0 flex-col gap-2", className)}>
			<div className='flex min-w-0 flex-wrap items-center gap-2'>
				{toolbar}
				<span className='text-muted min-w-0 truncate text-xs'>{[contentType, formatBytes(bytes)].filter(Boolean).join(" · ")}</span>
				<div className='ml-auto flex items-center gap-1'>
					{pretty !== null && (
						<ToggleButtonGroup aria-label='Body format' selectionMode='single' disallowEmptySelection selectedKeys={new Set([mode])} onSelectionChange={(keys) => setMode(([...keys][0] as "pretty" | "raw") ?? "pretty")} size='sm'>
							<ToggleButton id='pretty'>Pretty</ToggleButton>
							<ToggleButton id='raw'>Raw</ToggleButton>
						</ToggleButtonGroup>
					)}
					<Tooltip delay={300}>
						<Button isIconOnly size='sm' variant={wrap ? "secondary" : "ghost"} aria-label='Wrap long lines' aria-pressed={wrap} onPress={() => setWrap((current) => !current)}>
							<IconTextWrap size={16} aria-hidden='true' />
						</Button>
						<Tooltip.Content>Wrap long lines</Tooltip.Content>
					</Tooltip>
					<Tooltip delay={300}>
						<Button isIconOnly size='sm' variant='ghost' aria-label={`Download ${label.toLowerCase()}`} onPress={download}>
							<IconDownload size={16} aria-hidden='true' />
						</Button>
						<Tooltip.Content>Download</Tooltip.Content>
					</Tooltip>
					<Button size='sm' variant='ghost' onPress={() => void copy()}>
						<IconCopy size={16} aria-hidden='true' />
						Copy
					</Button>
				</div>
			</div>
			<div className='bg-surface-secondary max-h-[28rem] min-w-0 overflow-auto rounded-xl'>
				<div className='flex min-w-max font-mono text-xs leading-5'>
					<div aria-hidden='true' className='text-muted sticky left-0 shrink-0 select-none bg-inherit py-3 pr-3 pl-3 text-right tabular-nums'>
						{lines.map((_, index) => (
							<div key={index}>{index + 1}</div>
						))}
					</div>
					<pre aria-label={label} className={cn("min-w-0 py-3 pr-4", wrap ? "max-w-[min(56rem,80vw)] whitespace-pre-wrap break-all" : "whitespace-pre")}>
						{shown}
					</pre>
					{!value && <span className='text-muted py-3 font-sans'>Empty body</span>}
				</div>
			</div>
		</div>
	);
}
