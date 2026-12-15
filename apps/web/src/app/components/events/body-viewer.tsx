"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Button, ToggleButton, ToggleButtonGroup, Tooltip } from "@heroui/react";
import { IconCopy, IconDownload, IconEye, IconEyeOff, IconTextWrap } from "@tabler/icons-react";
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
				{/* One row per line with the number drawn by a CSS counter, so a wrapped line keeps one number and the text stays copyable as is. */}
				{value ? (
					<pre aria-label={label} className={cn("py-3 pr-4 font-mono text-xs leading-5 [counter-reset:line]", wrap ? "whitespace-pre-wrap break-all" : "w-max min-w-full whitespace-pre")}>
						{lines.map((line, index) => (
							<span key={index} className='before:text-muted relative block pl-14 [counter-increment:line] before:absolute before:left-0 before:w-10 before:text-right before:tabular-nums before:select-none before:content-[counter(line)]'>
								{line}
								{index < lines.length - 1 ? "\n" : ""}
							</span>
						))}
					</pre>
				) : (
					<p aria-label={label} className='text-muted px-4 py-3 text-xs'>
						Empty body
					</p>
				)}
			</div>
		</div>
	);
}

/** Header values that grant access; they stay masked until the viewer reveals them. */
const sensitiveHeaders = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token)$/i;

type HeadersTableProps = {
	headers: Record<string, string>;
	/** Accessible name: "Request headers". */
	label: string;
	toolbar?: ReactNode;
	className?: string;
};

/**
 * Request or response headers as sorted name and value rows, each value copyable, credentials masked. Name and value
 * sit side by side only where the table itself is wide enough, so a narrow pane stacks them instead of squeezing values.
 */
export function HeadersTable({ headers, label, toolbar, className }: HeadersTableProps) {
	const [revealed, setRevealed] = useState<Set<string>>(new Set());

	const rows = Object.entries(headers).sort(([a], [b]) => a.localeCompare(b));

	async function copy(name: string, value: string) {
		try {
			await navigator.clipboard.writeText(value);
			notify.done(`${name} copied`);
		} catch {
			notify.failed("Couldn't copy", { description: "Select the text and copy it by hand." });
		}
	}

	return (
		<div className={cn("flex min-w-0 flex-col gap-2", className)}>
			{toolbar && <div className='flex min-w-0 flex-wrap items-center gap-2'>{toolbar}</div>}
			{rows.length ? (
				<dl aria-label={label} className='bg-surface-secondary divide-separator @container/headers flex max-h-[28rem] min-w-0 flex-col divide-y overflow-auto rounded-xl font-mono text-xs'>
					{rows.map(([name, value]) => {
						const masked = sensitiveHeaders.test(name) && !revealed.has(name);

						return (
							<div key={name} className='group grid min-w-0 grid-cols-1 gap-x-4 gap-y-0.5 px-3 py-2 @min-[36rem]/headers:grid-cols-[minmax(6rem,12rem)_minmax(0,1fr)_auto] @min-[36rem]/headers:items-center'>
								<dt className='text-muted min-w-0 truncate' title={name}>
									{name}
								</dt>
								<dd className='min-w-0 break-all'>{masked ? "••••••••" : value}</dd>
								<dd className='flex items-center gap-1 @min-[36rem]/headers:opacity-0 @min-[36rem]/headers:group-focus-within:opacity-100 @min-[36rem]/headers:group-hover:opacity-100'>
									{sensitiveHeaders.test(name) && (
										<Button isIconOnly size='sm' variant='ghost' aria-label={masked ? `Show ${name}` : `Hide ${name}`} onPress={() => setRevealed((current) => new Set(masked ? [...current, name] : [...current].filter((item) => item !== name)))}>
											{masked ? <IconEye size={16} aria-hidden='true' /> : <IconEyeOff size={16} aria-hidden='true' />}
										</Button>
									)}
									<Button isIconOnly size='sm' variant='ghost' aria-label={`Copy ${name}`} onPress={() => void copy(name, value)}>
										<IconCopy size={16} aria-hidden='true' />
									</Button>
								</dd>
							</div>
						);
					})}
				</dl>
			) : (
				<p className='text-muted bg-surface-secondary rounded-xl px-4 py-3 text-xs'>No headers</p>
			)}
		</div>
	);
}
