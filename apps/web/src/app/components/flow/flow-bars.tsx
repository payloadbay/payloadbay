"use client";

import type { ReactNode } from "react";
import { Button, Dropdown, Kbd, Label, Spinner, Tooltip } from "@heroui/react";
import { IconChevronDown, IconChevronRight, IconFlask, IconWebhook, IconX } from "@tabler/icons-react";
import { nextOf, nodeTitle, type FlowDefinition } from "@contracts/flow";
import { formatDate, formatTime, pluralize } from "@lib/format";
import { cn } from "@lib/cn";
import { useIsMac } from "@components/ui/use-shortcuts";
import { isChannel, kindInfo, nodeById, pickerTitle, type AddableKind } from "./flow-model";
import { KindIcon } from "./flow-icons";
import { requestTitle, type FlowRequest } from "./flow-run";

const endKinds = new Set<AddableKind>(["send", "discord", "slack", "teams", "drop", "delete", "retry"]);

/** Every node, in groups. Nodes that end a path only go at an open end, since nothing can follow them. */
export function pickerGroups(_flow: FlowDefinition, _from: string, _port: string, between: boolean): { title: string; kinds: AddableKind[] }[] {
	const groups: { title: string; kinds: AddableKind[] }[] = [
		{ title: "Flow", kinds: ["verify", "condition", "respond", "retry", "drop", "delete"] },
		{ title: "Data", kinds: ["set", "code"] },
		{ title: "Send", kinds: ["send", "discord", "slack", "teams"] },
	];

	return groups.map((group) => ({ ...group, kinds: between ? group.kinds.filter((kind) => !endKinds.has(kind)) : group.kinds })).filter((group) => group.kinds.length);
}

type FlowPickerProps = {
	flow: FlowDefinition;
	from: string;
	port: string;
	onAdd: (kind: AddableKind) => void;
};

/** The list of nodes that can go at a plus. */
export function FlowPicker({ flow, from, port, onAdd }: FlowPickerProps) {
	const node = nodeById(flow, from);
	const between = Boolean(nextOf(flow, from, port));

	return (
		<div className='flex max-h-[min(560px,calc(100dvh-96px))] flex-col overflow-y-auto pb-1'>
			<div className='px-4 pt-3 pb-2'>
				<p className='text-sm font-semibold'>{pickerTitle(port, between)}</p>
				<p className='text-muted text-xs'>After {node ? nodeTitle(node) : "this"}</p>
			</div>
			{pickerGroups(flow, from, port, between).map((group, index) => (
				<div key={index} className='flex flex-col'>
					<p className='text-muted px-4 pt-2 pb-1 text-xs font-medium'>{group.title}</p>
					{group.kinds.map((kind) => {
						const info = kindInfo(kind);

						return (
							<button key={kind} type='button' autoFocus={index === 0 && kind === group.kinds[0]} onClick={() => onAdd(kind)} className='hover:bg-surface-secondary focus-visible:bg-surface-secondary mx-1 flex min-h-13 items-center gap-3 rounded-lg px-3 text-left outline-none'>
								<KindIcon kind={kind} size={20} muted={false} />
								<span className='min-w-0 flex-1'>
									<span className='block text-sm font-medium'>{info.title}</span>
									<span className='text-muted block truncate text-xs'>{isChannel(kind) ? `Post to a ${info.title.replace(" message", "")} channel` : info.description}</span>
								</span>
							</button>
						);
					})}
				</div>
			))}
		</div>
	);
}

/** The floating bar at the bottom of the canvas. */
function Bar({ tall, children }: { tall?: boolean; children: ReactNode }) {
	return <div className={cn("border-border bg-surface flex max-w-full flex-col gap-1 border p-1 shadow-lg", tall ? "rounded-2xl" : "rounded-full")}>{children}</div>;
}

/** Every control in the bar has one height: HeroUI's small button, raised to a 44 px target on phones. */
const control = "rounded-full max-sm:h-11";

/** The last test in a few words: the sender's status and the steps, or where it stopped. */
export type TestSummary = {
	status: number | null;
	steps: number;
	/** The node the run stopped at, with an error or a missing setting. */
	stopped?: { nodeId: string; title: string; tone: "danger" | "warning" };
	stale?: boolean;
};

type FlowDockProps = {
	requests: FlowRequest[];
	request: FlowRequest | null;
	listening: boolean;
	/** Listening ended after its time limit without a request. */
	timedOut: boolean;
	running: boolean;
	result: TestSummary | null;
	/** Why the flow can't be tested right now; null when it can. */
	testBlocked: string | null;
	onListen: () => void;
	onStop: () => void;
	onCopyAddress: () => void;
	onPick: (id: string) => void;
	onTest: () => void;
	onOpen: (id: string) => void;
	onShowRun: () => void;
	onClear: () => void;
};

/** Today's requests show their time, older ones also their day. */
const arrival = (request: FlowRequest) => {
	if (request.kind === "example") return "Example";
	if (!request.receivedAt) return "";
	const day = formatDate(request.receivedAt);

	return day === formatDate(new Date()) ? formatTime(request.receivedAt) : `${day}, ${formatTime(request.receivedAt)}`;
};

const requestLabel = (request: FlowRequest) => `${requestTitle(request)} · ${arrival(request)}`;

/** Listen for a request, pick one, test the flow with it, and read what happened. */
export function FlowDock({ requests, request, listening, timedOut, running, result, testBlocked, onListen, onStop, onCopyAddress, onPick, onTest, onOpen, onShowRun, onClear }: FlowDockProps) {
	const mac = useIsMac();

	const shown = result && !running;
	const stoppedListening = timedOut && !listening;

	return (
		<Bar tall={Boolean(shown) || (stoppedListening && Boolean(request))}>
			{shown && (
				<div role='status' className='flex min-w-0 items-center gap-1'>
					<Button size='sm' variant='ghost' className={cn(control, "min-w-0 flex-1 justify-start gap-2 px-2")} onPress={onShowRun} aria-label='Show the test run'>
						{result.stopped ? (
							<span className={cn("min-w-0 truncate text-sm", result.stopped.tone === "danger" ? "text-danger" : "text-warning")}>Stopped at {result.stopped.title}</span>
						) : (
							<>
								{result.status !== null && <span className={cn("shrink-0 rounded-md px-1.5 text-xs font-semibold tabular-nums", result.status >= 500 ? "bg-danger-soft text-danger-soft-foreground" : result.status >= 400 ? "bg-warning-soft text-warning-soft-foreground" : "bg-success-soft text-success-soft-foreground")}>{result.status}</span>}
								<span className='min-w-0 truncate text-sm'>{pluralize(result.steps, "step")}</span>
							</>
						)}
						{result.stale && <span className='text-muted truncate text-xs'>· changed since</span>}
						<IconChevronRight size={16} aria-hidden='true' className='text-muted ms-auto shrink-0' />
					</Button>
					{result.stopped && (
						<Button size='sm' variant='outline' className={cn(control, "shrink-0")} onPress={() => onOpen(result.stopped!.nodeId)}>
							Open
						</Button>
					)}
					<Button size='sm' variant='ghost' className={cn(control, "shrink-0")} onPress={onClear}>
						Clear
					</Button>
				</div>
			)}
			{stoppedListening && (
				<div role='status' className='flex min-w-0 items-center gap-2 pl-3'>
					<span className='text-muted min-w-0 flex-1 truncate text-sm'>Stopped listening after 10 min</span>
					<Button size='sm' variant={request ? "ghost" : "primary"} className={cn(control, "shrink-0")} onPress={onListen}>
						<IconWebhook size={16} aria-hidden='true' />
						Listen again
					</Button>
				</div>
			)}
			{listening ? (
				<div className='flex min-w-0 items-center gap-2 pl-3'>
					<Spinner size='sm' aria-hidden='true' />
					<span className='min-w-0 flex-1 truncate text-sm font-medium'>Waiting for a request</span>
					<Button size='sm' variant='ghost' className={control} onPress={onCopyAddress}>
						Copy address
					</Button>
					<Button size='sm' variant='outline' className={control} onPress={onStop}>
						<IconX size={16} aria-hidden='true' />
						Stop
					</Button>
				</div>
			) : !request ? (
				!stoppedListening && (
					<Button size='sm' className={control} onPress={onListen}>
						<IconWebhook size={16} aria-hidden='true' />
						Listen for a request
					</Button>
				)
			) : (
				<div className='flex min-w-0 items-center gap-1'>
					<Dropdown>
						<Button size='sm' variant='ghost' className={cn(control, "max-w-80 min-w-0 flex-1 justify-start max-sm:max-w-none")} aria-label={`Test request: ${requestLabel(request)}`}>
							<span className='truncate tabular-nums'>{requestLabel(request)}</span>
							<IconChevronDown size={16} aria-hidden='true' className='text-muted shrink-0' />
						</Button>
						<Dropdown.Popover placement='top start' className='w-80 max-w-[calc(100vw-24px)]'>
							<Dropdown.Menu aria-label='Test with' selectionMode='single' selectedKeys={[request.id]} onAction={(key) => (key === "listen" ? onListen() : onPick(String(key)))}>
								<Dropdown.Section>
									{requests.map((item) => (
										<Dropdown.Item key={item.id} id={item.id} textValue={requestLabel(item)}>
											<Label className='truncate'>{requestTitle(item)}</Label>
											<span className='ms-auto flex shrink-0 items-center gap-2 text-xs tabular-nums'>
												{item.status !== null && (
													<span className={item.status >= 400 ? "text-danger" : "text-muted"} aria-label={`Answered ${item.status}`}>
														{item.status}
													</span>
												)}
												<span className='text-muted'>{arrival(item)}</span>
											</span>
											<Dropdown.ItemIndicator />
										</Dropdown.Item>
									))}
								</Dropdown.Section>
								<Dropdown.Section>
									<Dropdown.Item id='listen' textValue='Listen for a request'>
										<IconWebhook size={16} aria-hidden='true' />
										<Label>Listen for a request</Label>
									</Dropdown.Item>
								</Dropdown.Section>
							</Dropdown.Menu>
						</Dropdown.Popover>
					</Dropdown>
					<Tooltip delay={400}>
						<Button size='sm' className={cn(control, "shrink-0", testBlocked && "aria-disabled:pointer-events-auto aria-disabled:cursor-not-allowed")} aria-disabled={testBlocked ? true : undefined} isPending={running} onPress={() => !testBlocked && onTest()}>
							{running ? <Spinner size='sm' color='current' aria-hidden='true' /> : <IconFlask size={16} aria-hidden='true' />}
							{running ? "Testing" : result ? "Test again" : "Test flow"}
						</Button>
						<Tooltip.Content>
							{testBlocked ?? (
								<span className='flex items-center gap-2'>
									Test the flow with this request
									<Kbd>
										<Kbd.Abbr keyValue={mac ? "command" : "ctrl"} />
										<Kbd.Abbr keyValue='enter' />
									</Kbd>
								</span>
							)}
						</Tooltip.Content>
					</Tooltip>
				</div>
			)}
		</Bar>
	);
}

type BannerProps = {
	title: string;
	detail?: string;
	tone?: "danger";
	children: ReactNode;
};

/** Takes the test bar's place while a version or a failed event is shown. */
export function FlowBanner({ title, detail, tone, children }: BannerProps) {
	return (
		<div className='border-border bg-surface flex min-h-13 max-w-full items-center gap-3 rounded-full border py-1.75 pr-1.75 pl-4 shadow-lg max-sm:rounded-2xl max-sm:flex-wrap'>
			{tone === "danger" && (
				<span aria-hidden='true' className='bg-danger text-danger-foreground grid size-6 shrink-0 place-items-center rounded-full'>
					<IconX size={14} stroke={2.75} />
				</span>
			)}
			<span className='min-w-0 flex-1 text-sm'>
				<span className='font-medium'>{title}</span>
				{detail && <span className='text-muted'> {detail}</span>}
			</span>
			<span className='flex shrink-0 items-center gap-2'>{children}</span>
		</div>
	);
}
