"use client";

import type { ReactNode } from "react";
import { Button, Label, ListBox, Select, Tabs } from "@heroui/react";
import { IconWand } from "@tabler/icons-react";
import { CodeEditor } from "@components/code-editor";
import { notify } from "@lib/feedback";

export type BodyFormat = "json" | "xml" | "plaintext";

export const bodyContentTypes: Record<BodyFormat, string> = { json: "application/json", xml: "application/xml", plaintext: "text/plain" };

export function validateHttpBody(format: BodyFormat, body: string) {
	if (format === "json") {
		try {
			JSON.parse(body);
		} catch {
			throw Error("Correct the JSON body or choose Text before running the request.");
		}
	} else if (format === "xml" && new DOMParser().parseFromString(body, "application/xml").querySelector("parsererror")) throw Error("Correct the XML body or choose Text before running the request.");
}

/** Pretty-prints a JSON body with two-space indentation; other text is returned unchanged. */
export function formatHttpBody(format: BodyFormat, body: string) {
	if (format !== "json") return body;

	return JSON.stringify(JSON.parse(body), null, 2);
}

/** Number of entries in a JSON object, for tab counts; 0 when the text isn't an object yet. */
function countEntries(source?: string) {
	try {
		const parsed: unknown = JSON.parse(source ?? "{}");

		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed).length : 0;
	} catch {
		return 0;
	}
}

const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

type HttpRequestEditorProps = {
	body: string;
	headers: string;
	secrets?: string;
	format: BodyFormat;
	method?: string;
	methodLabel?: string;
	bodyLabel: string;
	/** Name of the body tab: "Body" for requests, "Payload" for script tests. */
	bodyTabLabel?: string;
	headersLabel: string;
	onBodyChange: (value: string) => void;
	onHeadersChange: (value: string) => void;
	onSecretsChange?: (value: string) => void;
	onFormatChange: (value: BodyFormat) => void;
	onMethodChange?: (value: string) => void;
	/** Shown between the method and the action on the request line, such as the target URL. */
	url?: ReactNode;
	controls?: ReactNode;
	checks?: ReactNode;
	action?: ReactNode;
};

/**
 * Published requests and dry script tests share the same editing interaction: one request
 * line (method, URL, send), then Body · Headers · Secrets · Checks.
 */
export function HttpRequestEditor({ body, headers, secrets, format, method, methodLabel = "HTTP method", bodyLabel, bodyTabLabel = "Body", headersLabel, onBodyChange, onHeadersChange, onSecretsChange, onFormatChange, onMethodChange, url, controls, checks, action }: HttpRequestEditorProps) {
	const headerCount = countEntries(headers);
	const secretCount = countEntries(secrets);
	const bodyless = method === "GET" || method === "HEAD";

	function formatBody() {
		try {
			onBodyChange(formatHttpBody(format, body));
		} catch {
			notify.failed("Couldn't format the body", { description: "Correct the JSON first." });
		}
	}

	return (
		<section className='flex min-w-0 flex-col gap-4' aria-label='Request editor'>
			{(controls || (method && onMethodChange) || url || action) && (
				<div className='flex min-w-0 flex-wrap items-end gap-2'>
					{controls}
					{method && onMethodChange && (
						<Select variant='secondary' className='w-28 shrink-0' aria-label={methodLabel} value={method} onChange={(key) => onMethodChange(String(key ?? ""))}>
							<Label className='sr-only'>Method</Label>
							<Select.Trigger>
								<Select.Value />
								<Select.Indicator />
							</Select.Trigger>
							<Select.Popover>
								<ListBox>
									{methods.map((value) => (
										<ListBox.Item key={value} id={value}>
											{value}
											<ListBox.ItemIndicator />
										</ListBox.Item>
									))}
								</ListBox>
							</Select.Popover>
						</Select>
					)}
					{url && <div className='flex min-w-0 flex-[1_1_12rem]'>{url}</div>}
					{action && <div className={url ? "flex shrink-0" : "ml-auto flex shrink-0"}>{action}</div>}
				</div>
			)}
			<Tabs defaultSelectedKey='body' variant='secondary'>
				<Tabs.ListContainer>
					<Tabs.List aria-label='Request sections' className='max-sm:[&>[role=tab]]:px-2.5'>
						<Tabs.Tab id='body'>
							{bodyTabLabel}
							<Tabs.Indicator />
						</Tabs.Tab>
						<Tabs.Tab id='headers'>
							Headers
							{headerCount > 0 && (
								<span aria-hidden='true' className='text-muted ml-1.5 tabular-nums'>
									{headerCount}
								</span>
							)}
							<Tabs.Indicator />
						</Tabs.Tab>
						{onSecretsChange && (
							<Tabs.Tab id='secrets'>
								Secrets
								{secretCount > 0 && (
									<span aria-hidden='true' className='text-muted ml-1.5 tabular-nums'>
										{secretCount}
									</span>
								)}
								<Tabs.Indicator />
							</Tabs.Tab>
						)}
						{checks && (
							<Tabs.Tab id='checks'>
								Checks
								<Tabs.Indicator />
							</Tabs.Tab>
						)}
					</Tabs.List>
				</Tabs.ListContainer>
				<Tabs.Panel id='body' className='min-w-0 pt-4'>
					{bodyless ? (
						<p className='text-muted py-4 text-sm'>{method} requests have no body.</p>
					) : (
						<div className='flex min-w-0 flex-col gap-3'>
							<div className='flex flex-wrap items-end gap-2'>
								<Select variant='secondary' className='w-36' aria-label='Body format' value={format} onChange={(key) => onFormatChange(String(key ?? "") as BodyFormat)}>
									<Label>Body format</Label>
									<Select.Trigger>
										<Select.Value />
										<Select.Indicator />
									</Select.Trigger>
									<Select.Popover>
										<ListBox>
											<ListBox.Item id='json'>
												JSON
												<ListBox.ItemIndicator />
											</ListBox.Item>
											<ListBox.Item id='xml'>
												XML
												<ListBox.ItemIndicator />
											</ListBox.Item>
											<ListBox.Item id='plaintext'>
												Text
												<ListBox.ItemIndicator />
											</ListBox.Item>
										</ListBox>
									</Select.Popover>
								</Select>
								{format === "json" && (
									<Button size='sm' variant='ghost' className='ml-auto' onPress={formatBody}>
										<IconWand size={16} aria-hidden='true' />
										Format
									</Button>
								)}
							</div>
							<CodeEditor language={format} label={bodyLabel} value={body} onChange={onBodyChange} />
						</div>
					)}
				</Tabs.Panel>
				<Tabs.Panel id='headers' className='min-w-0 pt-4'>
					<CodeEditor language='json' label={headersLabel} value={headers} onChange={onHeadersChange} />
				</Tabs.Panel>
				{onSecretsChange && (
					<Tabs.Panel id='secrets' className='min-w-0 pt-4'>
						<CodeEditor language='json' label='Synthetic secrets' value={secrets ?? "{}"} onChange={onSecretsChange} />
					</Tabs.Panel>
				)}
				{checks && (
					<Tabs.Panel id='checks' className='pt-4'>
						{checks}
					</Tabs.Panel>
				)}
			</Tabs>
		</section>
	);
}
