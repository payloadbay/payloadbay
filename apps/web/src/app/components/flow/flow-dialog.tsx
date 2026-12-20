"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, Chip, Modal, Spinner } from "@heroui/react";
import { Tooltip } from "@components/ui/tooltip";
import { IconAlertTriangle, IconArrowLeft, IconBraces, IconCheck, IconChevronLeft, IconChevronRight, IconExclamationMark, IconFlask, IconForms, IconLink, IconPlayerStop, IconRefresh, IconRoute, IconSettings, IconWebhook, IconX } from "@tabler/icons-react";
import { flowPorts, nextOf, nodeKind, nodeTitle, type FlowNode } from "@contracts/flow";
import { RowMenu, type RowMenuItem } from "@components/ui/row-menu";
import { cn } from "@lib/cn";
import { notify } from "@lib/feedback";
import { formatBytes, formatTime, pluralize } from "@lib/format";
import { edgeInto, formatDelay, inBackground, needOf, nodeById } from "./flow-model";
import { ColumnEmpty, DataGroup, StatusLine, ValueTree } from "./flow-data";
import { NodeIcon } from "./flow-icons";
import { MockedCard, mockedRequest, sendForReal } from "./flow-mock";
import { requestTitle, type NodeRun } from "./flow-run";
import { NodeSetup, pageTitle, ScopeGroups, SetupPageForm, statusNames, type FlowEnv, type SetupPage } from "./flow-setup";
import { FieldRegistry, shortPath, type InsertTarget } from "./template-field";

type Tab = "input" | "setup" | "output";

type FlowDialogProps = {
	nodeId: string;
	env: FlowEnv;
	nodeActions: (node: FlowNode) => RowMenuItem[];
	/** Just added: focus the first field. */
	fresh?: boolean;
	page?: SetupPage | null;
	onClose: () => void;
};

/** Values a node's settings can take: they come from Input. */
const takesValues = (node: FlowNode) => node.type === "condition" || node.type === "set" || node.type === "message" || node.type === "respond" || (node.type === "send" && node.body === "template");

const fieldName = (path: string) =>
	shortPath(path)
		.replace(/[^A-Za-z0-9_]/g, "_")
		.replace(/^(\d)/, "_$1");

/**
 * A node opened from the canvas: what comes in on the left, its settings in the middle, what goes out on the right.
 * Changes are saved as they are made; below 1024 px the three columns become tabs.
 */
export function FlowDialog({ nodeId, env: shared, nodeActions, fresh, page: firstPage, onClose }: FlowDialogProps) {
	const node = nodeById(shared.flow, nodeId);
	// On a path this request doesn't take, its data still helps to set the node up.
	const led = shared.run && !shared.run.runs[nodeId] ? shared.runToward(nodeId) : null;
	const offPath = Boolean(led?.runs[nodeId]);
	const env = offPath ? { ...shared, run: led } : shared;

	const [tab, setTab] = useState<Tab>("setup");
	const [page, setPage] = useState<SetupPage | null>(firstPage ?? null);
	const [busy, setBusy] = useState<string | null>(null);
	const [sent, setSent] = useState<Record<string, { of: string; ok: boolean; text: string }>>({});
	const targets = useRef(new Map<string, InsertTarget>());
	const focused = useRef<string | null>(null);
	/** The field a clicked value goes into: the one used last, else the first empty one. */
	const [target, setTarget] = useState<{ key: string; label: string } | null>(null);
	const [fallback, setFallback] = useState<{ key: string; label: string } | null>(null);
	const [dragging, setDragging] = useState(false);
	const [teaching, setTeaching] = useState(false);
	const setup = useRef<HTMLDivElement>(null);

	const setNode = nodeById(shared.flow, nodeId)?.type === "set";
	const scopeRun = (shared.run && !shared.run.runs[nodeId] ? shared.runToward(nodeId) : shared.run)?.runs[nodeId];

	const registry = useMemo(
		() => ({
			register: (target: InsertTarget) => {
				targets.current.set(target.key, target);

				return () => {
					if (targets.current.get(target.key) === target) targets.current.delete(target.key);
				};
			},
			focus: (key: string, label: string) => {
				focused.current = key;
				setTarget((current) => (current?.key === key ? current : { key, label }));
			},
			insertInto: (key: string, path: string) => targets.current.get(key)?.insert(path),
			// In Set fields a click adds a new field unless one was chosen.
			target: target?.key ?? (setNode ? null : fallback?.key) ?? null,
			targetLabel: target?.label ?? (setNode ? "a new field" : fallback?.label) ?? null,
			dragging,
			setDragging,
			teaching,
			setTeaching,
			picker: scopeRun ? (onPick: (path: string) => void) => <ScopeGroups scope={scopeRun.scope} groups={scopeRun.groups.map((group) => ({ title: nodeTitle(group.node), node: group.node, added: group.added }))} onPick={onPick} /> : null,
		}),
		[target, fallback, dragging, teaching, scopeRun, setNode],
	);

	// Until a field is used, a clicked value goes into the first empty one.
	useEffect(() => {
		const empty = [...targets.current.values()].find((item) => item.element()?.isConnected && !item.element()?.textContent);
		const next = empty ?? [...targets.current.values()].find((item) => item.element()?.isConnected);
		setFallback((current) => (next ? (current?.key === next.key && current.label === next.label ? current : { key: next.key, label: next.label }) : null));
	}, [node, page, tab]);

	const focusSetup = () => setup.current?.querySelector<HTMLElement>("[data-field],input:not([readonly]),textarea,[data-first]")?.focus();

	// The form that just closed held the focus.
	function closePage() {
		setPage(null);
		window.setTimeout(focusSetup, 0);
	}

	useEffect(() => {
		if (!fresh && !firstPage) return;
		const timer = window.setTimeout(() => focusSetup(), 120);

		return () => window.clearTimeout(timer);
	}, [fresh, firstPage, nodeId]);

	if (!node) return null;
	const run = env.run?.runs[node.id];
	const readOnly = env.readOnly;

	function pick(path: string) {
		if (!node) return;
		if (window.matchMedia("(max-width: 1023px)").matches) setTab("setup");
		const known = focused.current ? targets.current.get(focused.current) : undefined;
		if (known?.element()?.isConnected) return known.insert(path);
		if (node.type === "set") return addField(path);
		const first = fallback ? targets.current.get(fallback.key) : undefined;
		first?.insert(path);
	}

	function addField(path: string) {
		env.update(nodeId, (current) => (current.type === "set" && current.fields.length < 20 ? { ...current, fields: [...current.fields, { name: fieldName(path), value: `{{ ${path} }}` }] } : current));
	}

	const action = actionOf(node, env, run, busy, offPath);

	async function runAction() {
		if (!node || !action || action.disabled) return;
		if (action.id === "listen") return env.listen();
		if (action.id === "stop") return env.stop();
		setBusy(action.id);
		try {
			if (action.id === "code") await env.test();
			else if ((action.id === "message" || action.id === "send") && (node.type === "message" || node.type === "send") && run) {
				const result = await sendForReal(node, run, {
					connections: env.connections,
					destination: env.destination,
					payload: env.request?.payload ?? null,
					endpointId: env.endpointId,
				});
				setSent((current) => ({ ...current, [node.id]: result }));
			}
		} catch (cause) {
			notify.failed("Couldn't run the test", { description: cause instanceof Error ? cause.message : undefined });
		} finally {
			setBusy(null);
		}
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key === "Escape" && page) {
			event.stopPropagation();
			event.preventDefault();
			closePage();
		} else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			void runAction();
		}
	}

	const twoColumns = node.type === "webhook";
	const previous = edgeInto(env.flow, node.id);
	const ports = flowPorts(node);
	const next = ports.length === 1 ? nodeById(env.flow, nextOf(env.flow, node.id, ports[0].id)) : undefined;
	const blocked = node.type === "webhook" ? null : blockedState(node, env);
	const actions = readOnly ? [] : nodeActions(node);

	const actionButton = (compact: boolean) =>
		action && !page && !readOnly ? (
			<Button size={compact ? "sm" : "md"} variant={action.primary ? "primary" : "outline"} className='rounded-full' onPress={() => void runAction()} isDisabled={Boolean(action.disabled) || Boolean(busy)} isPending={busy === action.id}>
				{action.icon}
				{action.label}
			</Button>
		) : null;

	return (
		<Modal isOpen onOpenChange={(open) => !open && onClose()}>
			<Modal.Backdrop>
				<Modal.Container placement='center' className='max-sm:p-0'>
					<Modal.Dialog aria-label={nodeTitle(node)} className='h-[min(100dvh-48px,800px)] w-[min(100vw-48px,1360px)] max-w-none overflow-hidden p-0 max-sm:h-dvh max-sm:w-screen max-sm:rounded-none'>
						<FieldRegistry value={registry}>
							<div onKeyDownCapture={onKeyDown} className='flex size-full flex-col'>
								<header className='border-border flex h-14 shrink-0 items-center gap-3 border-b pr-3 pl-4'>
									<NodeIcon node={node} size={20} connected={node.type !== "message" || Boolean(node.connection)} />
									<input
										aria-label='Node name'
										value={node.label ?? nodeKind(node)}
										readOnly={readOnly}
										maxLength={60}
										onChange={(event) => env.update(node.id, (current) => ({ ...current, label: event.target.value }))}
										onBlur={(event) => !event.target.value.trim() && env.update(node.id, (current) => ({ ...current, label: undefined }))}
										onKeyDown={(event) => {
											if (event.key !== "Enter" && event.key !== "Escape") return;
											// Escape leaves the name, it doesn't close the dialog.
											event.stopPropagation();
											event.currentTarget.blur();
										}}
										className='hover:bg-surface-secondary focus:bg-surface-secondary -ml-2 max-w-105 min-w-15 [field-sizing:content] rounded-lg px-2 py-1 text-base font-semibold outline-none'
									/>
									{node.label && node.label !== nodeKind(node) && <span className='text-muted truncate text-xs max-sm:hidden'>{nodeKind(node)}</span>}
									<span className='flex-1' />
									{actions.length > 0 && <RowMenu label={`More actions for ${nodeTitle(node)}`} items={actions} size='md' />}
									<Tooltip delay={400}>
										<Button isIconOnly variant='ghost' aria-label='Close' onPress={onClose}>
											<IconX size={20} aria-hidden='true' />
										</Button>
										<Tooltip.Content>Close · Esc</Tooltip.Content>
									</Tooltip>
								</header>

								<div role='tablist' aria-label='Parts' className='border-border flex h-12 shrink-0 items-center gap-1 border-b px-2 lg:hidden'>
									{(twoColumns ? (["setup", "output"] as Tab[]) : (["input", "setup", "output"] as Tab[])).map((id) => (
										<button key={id} type='button' role='tab' aria-selected={tab === id} onClick={() => setTab(id)} className={cn("h-9 flex-1 rounded-lg text-sm font-medium", tab === id ? "bg-surface-secondary text-foreground" : "text-muted")}>
											{id === "input" ? "Input" : id === "setup" ? "Setup" : "Output"}
										</button>
									))}
								</div>

								<div className={cn("grid min-h-0 flex-1 max-lg:grid-cols-1", twoColumns ? "lg:grid-cols-[440px_minmax(0,1fr)]" : node.type === "code" ? "lg:grid-cols-[minmax(260px,1fr)_minmax(440px,600px)_minmax(260px,1fr)]" : "lg:grid-cols-[minmax(260px,1fr)_440px_minmax(260px,1fr)]")}>
									{!twoColumns && (
										<Column title='Input' active={tab === "input"} extra={previous && <StepLink env={env} id={previous.from} back />}>
											{blocked ?? (run && <InputColumn node={node} run={run} env={env} offPath={offPath} target={registry.targetLabel} onPick={takesValues(node) && !readOnly ? pick : undefined} />)}
										</Column>
									)}
									<Column title={page ? pageTitle(page) : "Setup"} active={tab === "setup"} surface bodyRef={setup} back={page ? closePage : undefined} extra={<span className='max-lg:hidden'>{actionButton(true)}</span>} fill={node.type === "code" && !page}>
										{page ? <SetupPageForm node={node} page={page} env={env} onDone={closePage} /> : <NodeSetup node={node} env={env} onPage={setPage} onAddField={addField} />}
									</Column>
									<Column title='Output' active={tab === "output"} extra={next && <StepLink env={env} id={next.id} />}>
										<OutputColumn node={node} env={env} offPath={offPath} run={run} blocked={node.type === "webhook" ? null : blockedState(node, env, true)} sent={sent[node.id]?.of === JSON.stringify(node) ? sent[node.id] : undefined} />
									</Column>
								</div>

								{action && !page && !readOnly && tab !== "input" && <footer className='border-border flex shrink-0 justify-end border-t p-3 lg:hidden'>{actionButton(false)}</footer>}
							</div>
						</FieldRegistry>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

type ColumnProps = {
	title: string;
	active: boolean;
	surface?: boolean;
	extra?: ReactNode;
	back?: () => void;
	fill?: boolean;
	bodyRef?: React.Ref<HTMLDivElement>;
	children: ReactNode;
};

function Column({ title, active, surface, extra, back, fill, bodyRef, children }: ColumnProps) {
	return (
		<section aria-label={title} className={cn("border-border flex min-h-0 min-w-0 flex-col lg:border-l lg:first:border-l-0", surface ? "bg-surface" : "bg-surface-secondary/60", !active && "max-lg:hidden")}>
			<div className='border-border flex h-12 shrink-0 items-center gap-2 border-b px-4 max-lg:hidden'>
				{back && (
					<Button isIconOnly size='sm' variant='ghost' aria-label='Back to setup' className='-ml-2 size-7 min-w-0' onPress={back}>
						<IconArrowLeft size={16} aria-hidden='true' />
					</Button>
				)}
				<span className='min-w-0 flex-1 truncate text-sm font-semibold'>{title}</span>
				{extra}
			</div>
			{back && (
				<div className='flex h-11 shrink-0 items-center gap-2 px-2 lg:hidden'>
					<Button size='sm' variant='ghost' onPress={back}>
						<IconArrowLeft size={16} aria-hidden='true' />
						{title}
					</Button>
				</div>
			)}
			<div ref={bodyRef} className={cn("min-h-0 flex-1 overflow-auto p-4 [scrollbar-gutter:stable]", fill && "flex flex-col")}>
				{children}
			</div>
		</section>
	);
}

function StepLink({ env, id, back }: { env: FlowEnv; id: string; back?: boolean }) {
	const node = nodeById(env.flow, id);
	if (!node) return null;

	return (
		<Button size='sm' variant='ghost' className='-mr-2 h-7 max-w-40 rounded-full px-2' onPress={() => env.open(id)} aria-label={`Open ${nodeTitle(node)}`}>
			{back && <IconChevronLeft size={16} aria-hidden='true' />}
			<span className='truncate'>{nodeTitle(node)}</span>
			{!back && <IconChevronRight size={16} aria-hidden='true' />}
		</Button>
	);
}

type Action = {
	id: "listen" | "stop" | "code" | "message" | "send";
	label: string;
	icon?: ReactNode;
	primary?: boolean;
	disabled?: string;
};

function actionOf(node: FlowNode, env: FlowEnv, run: NodeRun | undefined, busy: string | null, offPath: boolean): Action | null {
	const noRequest = !env.request ? "Listen for a request first" : undefined;
	if (node.type === "webhook") return env.listening ? { id: "stop", label: "Stop listening", icon: <IconPlayerStop size={16} aria-hidden='true' /> } : { id: "listen", label: env.request ? "Listen again" : "Listen for a request", primary: !env.request };
	if (node.type === "code")
		return {
			id: "code",
			label: busy === "code" || env.testing ? "Running" : "Run code",
			primary: true,
			icon: <IconFlask size={16} aria-hidden='true' />,
			disabled: noRequest ?? (!env.can.test ? "You can't run code here" : offPath ? "This request took the other path" : undefined),
		};
	if (node.type === "message") {
		const connected = env.connections.some((item) => item.id === node.connection);

		return {
			id: "message",
			label: "Send test message",
			primary: connected,
			disabled: !connected ? "Connect first" : !node.text.trim() ? "Write the message first" : (noRequest ?? (!run ? "This request doesn't reach this node" : undefined)),
		};
	}

	if (node.type === "send")
		return {
			id: "send",
			label: "Send test request",
			primary: Boolean(env.destination),
			disabled: !env.destination?.targets.length ? "Connect your app first" : undefined,
		};

	return null;
}

const LoadingRequest = () => <ColumnEmpty icon={<Spinner size='sm' />} title='Loading the request' />;

/** Why no data reaches this node, as the column's empty state; null when it does. */
function blockedState(node: FlowNode, env: FlowEnv, output = false): ReactNode {
	const run = env.run;
	if (env.loading || (env.request && !env.request.payload)) return <LoadingRequest />;
	if ((!env.request || !run) && output)
		return (
			<ColumnEmpty icon={<IconWebhook />} title='No output yet'>
				What this node passes on shows here after a test.
			</ColumnEmpty>
		);
	if (!env.request || !run)
		return (
			<ColumnEmpty
				icon={<IconWebhook />}
				title='No input yet'
				action={
					!env.readOnly && (
						<Button variant='outline' className='rounded-full' onPress={env.listen}>
							Listen for a request
						</Button>
					)
				}
			>
				The request&apos;s values show here once one has arrived.
			</ColumnEmpty>
		);
	if (run.runs[node.id]) return null;
	const last = nodeById(env.flow, run.order.at(-1));
	const state = last ? run.runs[last.id] : undefined;
	if (last && state?.state === "broke")
		return (
			<ColumnEmpty
				icon={<IconAlertTriangle />}
				title={`${nodeTitle(last)} broke`}
				action={
					<Button variant='outline' className='rounded-full' onPress={() => env.open(last.id)}>
						Open {nodeTitle(last)}
					</Button>
				}
			>
				{state.why}
			</ColumnEmpty>
		);
	if (last && state?.state === "setup")
		return (
			<ColumnEmpty
				icon={<IconSettings />}
				title={`${nodeTitle(last)} isn't set up`}
				action={
					<Button variant='outline' className='rounded-full' onPress={() => env.open(last.id)}>
						Open {nodeTitle(last)}
					</Button>
				}
			>
				Data can&apos;t pass it yet.
			</ColumnEmpty>
		);
	if (last && state?.state === "unknown")
		return (
			<ColumnEmpty
				icon={<IconFlask />}
				title={`${nodeTitle(last)} hasn't run yet`}
				action={
					!env.readOnly && (
						<Button variant='outline' className='rounded-full' onPress={() => void env.test()} isPending={env.testing}>
							Test flow
						</Button>
					)
				}
			>
				Test the flow to see what reaches this node.
			</ColumnEmpty>
		);

	return (
		<ColumnEmpty icon={<IconRoute />} title='This request took the other path'>
			It doesn&apos;t reach this node. Pick another request in the test bar.
		</ColumnEmpty>
	);
}

function RequestLine({ env }: { env: FlowEnv }) {
	const request = env.request;
	if (!request) return null;

	return (
		<p className='text-muted mb-3 flex min-w-0 items-center gap-2 text-xs tabular-nums'>
			<span className='truncate'>
				{requestTitle(request)}
				{request.kind === "example" ? "" : request.receivedAt ? ` · ${formatTime(request.receivedAt)}` : ""}
			</span>
			{request.kind === "example" && <span className='bg-surface-tertiary shrink-0 rounded-full px-2 py-0.5 font-medium'>Example</span>}
		</p>
	);
}

type InputColumnProps = {
	node: FlowNode;
	run: NodeRun;
	env: FlowEnv;
	offPath: boolean;
	/** The field a clicked value goes into. */
	target: string | null;
	onPick?: (path: string) => void;
};

function InputColumn({ node, run, env, offPath, target, onPick }: InputColumnProps) {
	return (
		<>
			<RequestLine env={env} />
			{offPath && <p className='text-muted mb-3 text-xs'>This request took the other path. You can still use its values here.</p>}
			{onPick && <p className='text-muted mb-3 text-xs lg:hidden'>{target ? `Tap a value to put it in ${target}.` : node.type === "set" ? "Tap a value to add it as a field." : "Tap a value to use it."}</p>}
			<ScopeGroups scope={run.scope} groups={run.groups.map((group) => ({ title: nodeTitle(group.node), node: group.node, added: group.added }))} onPick={onPick} />
		</>
	);
}

type OutputProps = {
	node: FlowNode;
	env: FlowEnv;
	run: NodeRun | undefined;
	blocked: ReactNode;
	offPath: boolean;
	sent?: { ok: boolean; text: string };
};

function OutputColumn({ node, env, run, blocked, offPath, sent }: OutputProps) {
	const request = env.request;
	const need = needOf(node, env.resources);

	if (node.type === "webhook") {
		if (env.listening && !env.readOnly)
			return (
				<ColumnEmpty
					icon={<Spinner size='sm' />}
					title='Waiting for a request'
					action={
						!request && (
							<Button variant='ghost' className='rounded-full' onPress={env.useExample}>
								Use an example instead
							</Button>
						)
					}
				>
					Send one to the address <span className='max-lg:hidden'>on the left</span>
					<span className='lg:hidden'>under Setup</span>. It appears here. The published version still answers it; you get a copy to test with.
				</ColumnEmpty>
			);
		if (env.loading || (request && !request.payload)) return <LoadingRequest />;
		if (!request?.payload)
			return (
				<ColumnEmpty
					icon={<IconWebhook />}
					title={env.timedOut ? "No request arrived" : "No requests yet"}
					action={
						!env.readOnly && (
							<Button variant='outline' className='rounded-full' onPress={env.useExample}>
								Use an example
							</Button>
						)
					}
				>
					{env.timedOut ? "Waited 10 minutes." : "Listen for a real one, or start with an example."}
				</ColumnEmpty>
			);
		const checked = env.flow.nodes.some((item) => item.type === "verify" && !needOf(item, env.resources));

		return (
			<>
				{request.kind === "example" ? (
					<p className='mb-3 flex items-center gap-2 text-sm'>
						<span className='bg-surface-tertiary rounded-full px-2 py-0.5 text-xs font-medium'>Example</span>
						<span className='text-muted'>Not a real request</span>
					</p>
				) : (
					<StatusLine icon={<IconCheck />} tone='success'>
						Received {request.receivedAt ? formatTime(request.receivedAt) : ""} · {request.method} · {formatBytes(request.bytes)}
					</StatusLine>
				)}
				{request.kind !== "example" && !checked && (
					<StatusLine icon={<IconExclamationMark />} tone='warning'>
						Signature not checked yet
					</StatusLine>
				)}
				<DataGroup title='Body' count={typeof request.payload.body === "object" && request.payload.body ? pluralize(Object.keys(request.payload.body).length, "field") : "text"}>
					{typeof request.payload.body === "object" && request.payload.body ? <ValueTree value={request.payload.body} path='body' /> : <pre className='px-2 font-mono text-[13px] whitespace-pre-wrap'>{request.payload.text || "empty"}</pre>}
				</DataGroup>
				<DataGroup title='Headers' count={pluralize(Object.keys(request.payload.headers).length, "header")} defaultOpen={false}>
					<ValueTree value={request.payload.headers} path='headers' />
				</DataGroup>
			</>
		);
	}

	if (node.type === "message" && !env.connections.some((item) => item.id === node.connection))
		return (
			<ColumnEmpty icon={<IconLink />} title='Not connected yet'>
				Connect {nodeKind(node).replace(" message", "")} to see what will be sent.
			</ColumnEmpty>
		);
	if (node.type === "send" && !env.destination)
		return (
			<ColumnEmpty icon={<IconLink />} title='Not connected yet'>
				Connect your app to see what will be sent.
			</ColumnEmpty>
		);
	if (blocked) return blocked;
	if (!run) return null;
	if (offPath && (node.type === "code" || node.type === "verify"))
		return (
			<ColumnEmpty icon={<IconRoute />} title='This request took the other path'>
				Pick another request in the test bar to run this node.
			</ColumnEmpty>
		);

	if (node.type === "verify" || node.type === "condition") {
		if (need)
			return (
				<ColumnEmpty icon={<IconSettings />} title='Not set up yet'>
					{node.type === "condition" ? `${need === "Use a value from the request" ? need : "Set the condition"} to see which path this request takes.` : "Choose a provider and add its signing secret."}
				</ColumnEmpty>
			);

		return (
			<>
				{node.type === "condition" ? (
					<RequestLine env={env} />
				) : run.note ? (
					<StatusLine icon={<IconExclamationMark />} tone='muted'>
						{run.note}
					</StatusLine>
				) : run.state === "refused" ? (
					<StatusLine icon={<IconExclamationMark />} tone='warning'>
						The signature doesn&apos;t match
					</StatusLine>
				) : (
					<StatusLine icon={<IconCheck />} tone='success'>
						The signature matches
					</StatusLine>
				)}
				<div className='flex flex-col gap-2'>
					{flowPorts(node).map((port) => {
						const to = nodeById(env.flow, nextOf(env.flow, node.id, port.id));
						// A signature that wasn't checked yet says nothing about the path.
						const taken = !offPath && run.port === port.id && !(node.type === "verify" && run.note);

						return (
							<button key={port.id} type='button' disabled={!to} onClick={() => to && env.open(to.id)} className={cn("border-border flex min-h-14 min-w-0 items-center gap-3 rounded-xl border px-3 text-left", to && "hover:bg-surface", taken && "border-success")}>
								<span className='min-w-0 flex-1'>
									<span className='text-sm font-medium'>{port.label}</span> <span className='text-muted text-sm'>{to ? nodeTitle(to) : "Nothing, the path ends"}</span>
								</span>
								{taken && (
									<span className='text-success flex shrink-0 items-center gap-1 text-xs font-medium'>
										<IconCheck size={16} aria-hidden='true' />
										This request
									</span>
								)}
								{to && <IconChevronRight size={16} aria-hidden='true' className='text-muted shrink-0' />}
							</button>
						);
					})}
				</div>
			</>
		);
	}

	if (node.type === "set" || node.type === "code") {
		if (run.state === "setup")
			return (
				<ColumnEmpty icon={<IconForms />} title='No fields yet'>
					Add a field to see the result.
				</ColumnEmpty>
			);
		if (run.state === "broke")
			return (
				<>
					<p className='text-danger text-sm font-medium'>{run.why}</p>
					<p className='mt-1 text-sm'>{run.line ? `The code stopped at line ${run.line}.` : "The code couldn't run."} Nothing is passed on.</p>
					<Logs run={run} />
				</>
			);
		if (run.state === "unknown")
			return (
				<ColumnEmpty
					icon={<IconBraces />}
					title='Not run yet'
					action={
						!env.readOnly && (
							<Button variant='outline' className='rounded-full' onPress={() => void env.test()} isPending={env.testing}>
								Run code
							</Button>
						)
					}
				>
					Run the code with this request to see what it adds.
				</ColumnEmpty>
			);
		const added = run.added ?? {};
		const count = Object.keys(added).length;
		if (!count)
			return (
				<ColumnEmpty icon={<IconBraces />} title='No new fields'>
					Return an object to add fields.
				</ColumnEmpty>
			);
		const unchanged = Object.fromEntries(Object.entries(run.scope.data).filter(([key]) => !(key in added)));

		return (
			<>
				{node.type === "code" && env.codeStale(node) ? (
					<StatusLine icon={<IconRefresh />} tone='muted'>
						Changed since the last run
					</StatusLine>
				) : (
					<StatusLine icon={<IconCheck />} tone='success'>
						{pluralize(count, "field")} added{run.large ? ", too large to show in full" : ""}
					</StatusLine>
				)}
				<ValueTree value={added} path='data' before={run.scope.data} />
				<div className='h-2' />
				<DataGroup title='Unchanged' count={pluralize(Object.keys(unchanged).length + (typeof run.scope.body === "object" && run.scope.body ? Object.keys(run.scope.body).length : 1), "field")} defaultOpen={false}>
					<ValueTree value={unchanged} path='data' />
					<ValueTree value={run.scope.body} path='body' />
				</DataGroup>
				<Logs run={run} />
			</>
		);
	}

	if (node.type === "respond" && run.answer)
		return (
			<>
				<p className='text-muted mb-2 text-sm'>The sender gets</p>
				<div className='border-border bg-surface rounded-xl border p-4'>
					<div className='mb-3 flex min-w-0 items-center gap-2'>
						<Chip size='sm' variant='soft' color={run.answer.status < 300 ? "success" : run.answer.status < 500 ? "warning" : "danger"}>
							<Chip.Label>{statusNames[run.answer.status] ?? run.answer.status}</Chip.Label>
						</Chip>
						<span className='text-muted truncate font-mono text-xs'>{run.answer.contentType}</span>
					</div>
					<pre className='font-mono text-[13px] wrap-anywhere whitespace-pre-wrap'>{prettyBody(run.answer.body) || <span className='text-muted'>No body</span>}</pre>
				</div>
				{node.store && <p className='text-muted mt-3 text-xs'>Then the event is saved and the flow goes on.</p>}
			</>
		);

	if (node.type === "message" || node.type === "send")
		return (
			<>
				<p className='text-muted mb-2 text-sm'>{node.type === "message" ? "The message this request would post" : "The request your app would get"}</p>
				<MockedCard node={node} request={mockedRequest(node, run, { connections: env.connections, destination: env.destination, payload: env.request?.payload ?? null })} sent={sent} />
				<p className='text-muted mt-3 text-xs'>Tests don&apos;t send anything. {node.type === "message" ? "Send test message" : "Send test request"} posts it once, for real.</p>
			</>
		);

	return <p className='text-muted text-sm'>{node.type === "retry" ? `The nodes after the answer run again after ${formatDelay(node.delayMs ?? 300000)}.` : inBackground(env.flow, node.id) ? "The path ends here. Nothing is sent." : "The path ends here."}</p>;
}

/** A JSON body indented for reading; any other body as it is. */
function prettyBody(body: string) {
	if (!/^\s*[[{]/.test(body)) return body;
	try {
		return JSON.stringify(JSON.parse(body), null, 2);
	} catch {
		return body;
	}
}

function Logs({ run }: { run: NodeRun }) {
	if (!run.logs?.length) return null;

	return (
		<DataGroup title='Logs' count={String(run.logs.length)}>
			<ul className='flex flex-col gap-1 px-2'>
				{run.logs.map((entry, index) => (
					<li key={index} className={cn("font-mono text-xs wrap-anywhere", entry.level === "error" ? "text-danger" : entry.level === "warn" ? "text-warning" : "text-foreground")}>
						{entry.message}
					</li>
				))}
			</ul>
		</DataGroup>
	);
}
