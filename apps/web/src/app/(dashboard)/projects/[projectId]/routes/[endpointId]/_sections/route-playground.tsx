"use client";

import { useState } from "react";
import { Alert, Button, Card, Chip, ScrollShadow, Spinner, Tabs } from "@heroui/react";
import Link from "next/link";
import { HttpRequestEditor, bodyContentTypes, validateHttpBody } from "@components/http-request-editor";
import { CopyableValue } from "@components/ui/copyable-value";
import { Page } from "@components/ui/page-header";
import { notify } from "@lib/feedback";
import { formatBytes, formatElapsed } from "@lib/format";
import { RestrictedSection } from "./restricted-section";
import type { RouteWorkspace } from "./route-types";
import type { SampleRequest } from "./route-script-test";

type PlaygroundResult = {
	status: number;
	statusText: string;
	body: string;
	headers: Record<string, string>;
	durationMs: number;
	bytes: number;
};

type RoutePlaygroundProps = {
	workspace: RouteWorkspace;
	request: SampleRequest;
	onRequestChange: (update: Partial<SampleRequest>) => void;
};

export function RoutePlayground({ workspace, request, onRequestChange }: RoutePlaygroundProps) {
	const { route, can, history } = workspace;

	const [headers, setHeaders] = useState("{}");
	const [sending, setSending] = useState(false);
	const [result, setResult] = useState<PlaygroundResult | null>(null);
	const [fieldError, setFieldError] = useState("");

	const liveVersion = history.find((publication) => publication.id === route.activePublicationId);
	const description = route.forwardGroupId ? `Send a real HTTP request to this route's receiving URL. It is delivered to ${route.forwardGroupName ?? "its target group"} like any other event.` : `Send a real HTTP request to this route's receiving URL. It runs the current version${liveVersion ? ` (v${liveVersion.version_number})` : ""} and is delivered like any other event.`;
	const bodyless = ["GET", "HEAD"].includes(request.method);

	if (!route.ingressUrl)
		return (
			<Page title='Playground' description={description}>
				<RestrictedSection title="You can't send requests to this route" permission='Configure routes' scopeName={workspace.projectName} hide='playground' />
			</Page>
		);

	const ingressUrl = route.ingressUrl;

	async function send() {
		setFieldError("");

		let outgoing: Headers;

		try {
			const parsed: unknown = JSON.parse(headers);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.values(parsed).some((value) => typeof value !== "string")) throw Error();
			outgoing = new Headers(parsed as Record<string, string>);
		} catch {
			setFieldError("Headers must be a JSON object with text values.");

			return;
		}

		try {
			if (!bodyless) validateHttpBody(request.format, request.body);
		} catch (cause) {
			setFieldError(cause instanceof Error ? cause.message : "Correct the body first.");

			return;
		}

		if (!outgoing.has("content-type")) outgoing.set("content-type", bodyContentTypes[request.format]);
		setSending(true);
		setResult(null);
		const started = performance.now();

		try {
			const response = await fetch(ingressUrl, {
				method: request.method,
				credentials: "omit",
				headers: outgoing,
				redirect: "error",
				signal: AbortSignal.timeout(15000),
				...(bodyless ? {} : { body: request.body }),
			});
			const text = await response.text();
			setResult({
				status: response.status,
				statusText: response.statusText,
				body: text,
				headers: Object.fromEntries(response.headers),
				durationMs: performance.now() - started,
				bytes: new Blob([text]).size,
			});
		} catch (cause) {
			notify.failed("Couldn't send the request", { description: cause instanceof Error ? cause.message : undefined, retry: () => void send() });
		} finally {
			setSending(false);
		}
	}

	return (
		<Page title='Playground' description={description}>
			{route.activePublicationId ? (
				<Alert status='warning'>
					<Alert.Indicator />
					<Alert.Content className='min-w-0'>
						<Alert.Title>{route.forwardGroupId ? `Requests sent here are delivered to ${route.forwardGroupName ?? "the target group"}` : "Requests sent here run the current version and are delivered like any other event"}</Alert.Title>
						<Alert.Description>{route.forwardGroupId ? "Use test data." : "Use test data. To try scripts without delivering anything, use Script test."}</Alert.Description>
					</Alert.Content>
					{!route.forwardGroupId && can("code.test") && (
						<Link href='?section=test' className='button button--sm button--ghost shrink-0'>
							Open Script test
						</Link>
					)}
				</Alert>
			) : (
				<Alert status='accent'>
					<Alert.Indicator />
					<Alert.Content className='min-w-0'>
						<Alert.Title>Publish this route to send requests</Alert.Title>
						<Alert.Description>The receiving URL rejects requests until the first version is published.</Alert.Description>
					</Alert.Content>
					{can("code.publish") && (
						<Link href='?section=history' className='button button--sm button--secondary shrink-0'>
							Review and publish
						</Link>
					)}
				</Alert>
			)}

			<div className='grid min-w-0 items-stretch gap-4 lg:grid-cols-2'>
				<Card aria-label='Request' className='min-w-0'>
					<Card.Content className='flex min-w-0 flex-col gap-2'>
						<HttpRequestEditor
							body={request.body}
							headers={headers}
							format={request.format}
							method={request.method}
							bodyLabel='Playground request body'
							headersLabel='Playground request headers'
							onBodyChange={(body) => onRequestChange({ body })}
							onHeadersChange={setHeaders}
							onFormatChange={(format) => onRequestChange({ format })}
							onMethodChange={(method) => onRequestChange({ method })}
							url={
								<div className='bg-field-background border-field-border flex h-10 w-full min-w-0 items-center rounded-xl border pr-1 pl-3'>
									<CopyableValue value={ingressUrl} label='Request URL' tail={6} className='w-full justify-between' />
								</div>
							}
							action={
								<Button onPress={() => void send()} isPending={sending} isDisabled={!route.activePublicationId || sending}>
									Send
								</Button>
							}
						/>
						<p role='alert' className='text-danger min-h-5 text-sm'>
							{fieldError}
						</p>
					</Card.Content>
				</Card>

				<Card className='min-w-0'>
					<Card.Header className='flex flex-row flex-wrap items-center justify-between gap-2'>
						<Card.Title>Response</Card.Title>
						{result && (
							<div className='flex min-w-0 items-center gap-2'>
								<Chip size='sm' variant='soft' color={result.status < 400 ? "success" : "danger"}>
									{result.status}
									{result.statusText ? ` ${result.statusText}` : ""}
								</Chip>
								<span className='text-muted text-xs tabular-nums'>
									{formatElapsed(result.durationMs)} · {formatBytes(result.bytes)}
								</span>
							</div>
						)}
					</Card.Header>
					<Card.Content className='flex min-w-0 flex-1 flex-col gap-3'>
						{sending ? (
							<div role='status' className='text-muted flex flex-1 items-center justify-center gap-2 py-12 text-sm'>
								<Spinner size='sm' aria-hidden='true' />
								Waiting for the response…
							</div>
						) : result ? (
							<>
								<Tabs defaultSelectedKey='body' variant='secondary'>
									<Tabs.ListContainer>
										<Tabs.List aria-label='Response sections'>
											<Tabs.Tab id='body'>
												Body
												<Tabs.Indicator />
											</Tabs.Tab>
											<Tabs.Tab id='headers'>
												Headers
												<span aria-hidden='true' className='text-muted ml-1.5 tabular-nums'>
													{Object.keys(result.headers).length}
												</span>
												<Tabs.Indicator />
											</Tabs.Tab>
										</Tabs.List>
									</Tabs.ListContainer>
									<Tabs.Panel id='body' className='pt-3'>
										<ScrollShadow className='max-h-96'>
											<pre aria-label='Response body' className='bg-field-background min-h-40 rounded-xl p-3 font-mono text-[0.8125rem] break-all whitespace-pre-wrap'>
												{result.body || "Empty response body"}
											</pre>
										</ScrollShadow>
									</Tabs.Panel>
									<Tabs.Panel id='headers' className='pt-3'>
										<ScrollShadow className='max-h-96'>
											<dl aria-label='Response headers' className='bg-field-background grid min-w-0 grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-xl p-3 font-mono text-xs'>
												{Object.entries(result.headers).map(([name, value]) => (
													<div key={name} className='contents'>
														<dt className='text-muted truncate'>{name}</dt>
														<dd className='break-all'>{value}</dd>
													</div>
												))}
											</dl>
										</ScrollShadow>
									</Tabs.Panel>
								</Tabs>
								<Link href='?section=events' className='button button--sm button--ghost mt-auto self-start'>
									Open events
								</Link>
							</>
						) : (
							<p className='text-muted flex flex-1 items-center justify-center py-12 text-center text-sm'>Send a request to see the response here.</p>
						)}
					</Card.Content>
				</Card>
			</div>
		</Page>
	);
}
