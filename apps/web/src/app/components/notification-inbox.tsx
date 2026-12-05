"use client";

import { useLiveSubscription } from "@components/live-subscription";
import { LoadingState } from "@components/loading-state";
import { useFeedbackToast } from "@lib/feedback";
import { useEffect, useState, useCallback, useId } from "react";
import { Button, Popover, Chip, Dropdown, Label, Tooltip } from "@heroui/react";

import { IconBell, IconAlertTriangle, IconAlertOctagon, IconCheck, IconX, IconClockPause } from "@tabler/icons-react";
import { api } from "@lib/api-client";

type Scope = { type: "instance" | "organization" | "workspace" | "project"; id: string };
type Notice = {
	id: string;
	subject: string;
	severity: "info" | "warning" | "critical";
	kind: string;
	scopeName?: string;
	data: Record<string, unknown>;
};

const runtimeNames: Record<string, string> = { runc: "ordinary Docker (runc)", runsc: "gVisor (runsc)", kata: "Kata Containers (kata)" };

function containmentSummary(data: Record<string, unknown>) {
	const mode = typeof data.configuredMode === "string" ? data.configuredMode : "runc";
	const name = runtimeNames[mode] ?? mode;
	if (data.isolation === "hardened") return `Configured mode: ${name}. Script execution has container and resource limits plus a hardened runtime. This is configuration, not host attestation.`;
	if (data.isolation === "degraded") return `Configured mode: ${name}. This hosted instance requires a hardened runtime, so script execution is refused until one is configured.`;

	return `Configured mode: ${name}. Script execution has container and resource limits; additional host isolation is optional.`;
}

export function NotificationInbox({ scope, label = "Notifications" }: { scope?: Scope; label?: string }) {
	const descriptionId = useId();

	const closeControlId = useId();

	const { subscribe } = useLiveSubscription();

	const [open, setOpen] = useState(false);
	const [items, setItems] = useState<Notice[]>([]);
	const [selected, setSelected] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState<string | null>(null);

	useFeedbackToast(error, "", { error: "Notifications error", success: "Success" });

	const scopeType = scope?.type;
	const scopeId = scope?.id;

	const fetchData = useCallback(() => api<Notice[]>(scopeType && scopeId ? "/notifications?scopeType=" + scopeType + "&scopeId=" + encodeURIComponent(scopeId) : "/notifications?account=true"), [scopeType, scopeId]);

	const receive = useCallback((items: Notice[]) => {
		setItems(items);
		setError("");
		setLoading(false);
	}, []);

	const failed = useCallback((cause: unknown) => {
		setError(cause instanceof Error ? cause.message : "Notifications unavailable");
		setLoading(false);
	}, []);

	const load = useCallback(async () => {
		try {
			receive(await fetchData());
		} catch (cause) {
			failed(cause);
		}
	}, [fetchData, receive, failed]);

	useEffect(() => {
		let active = true;

		const refresh = () =>
			fetchData().then(
				(data) => {
					if (active) receive(data);
				},
				(cause) => {
					if (active) failed(cause);
				},
			);

		void refresh();
		const expiryTimer = setInterval(() => {
			if (document.visibilityState === "visible") void refresh();
		}, 30000);
		const stopNotification = subscribe("notification.changed", refresh);
		const stopResync = subscribe("resync-required", refresh);

		return () => {
			active = false;
			clearInterval(expiryTimer);
			stopNotification();
			stopResync();
		};
	}, [fetchData, receive, failed, scope?.type, scope?.id, subscribe]);

	async function snooze(id: string, minutes: number) {
		setBusy(id);
		try {
			await api("/notifications/" + id + "/snooze", { method: "POST", json: { minutes } });
			await load();
			document.getElementById(closeControlId)?.focus({ preventScroll: true });
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not snooze notification");
		} finally {
			setBusy(null);
		}
	}

	async function dismiss(id: string) {
		setBusy(id);
		try {
			await api("/notifications/" + id + "/dismiss", { method: "POST" });
			await load();
			document.getElementById(closeControlId)?.focus({ preventScroll: true });
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not dismiss notification");
		} finally {
			setBusy(null);
		}
	}

	const critical = items.some((item) => item.severity === "critical");
	const warning = items.some((item) => item.severity === "warning");
	const Icon = critical ? IconAlertOctagon : warning ? IconAlertTriangle : IconBell;
	const severity = critical ? "critical" : warning ? "warning" : "info";
	const description = loading ? "Loading notifications." : items.length > 0 ? `${items.length} active notification${items.length === 1 ? "" : "s"}. Highest severity: ${severity}.` : error ? "Notifications unavailable." : "No active notifications.";

	return (
		<Popover isOpen={open} onOpenChange={setOpen}>
			<Button isIconOnly variant='ghost' aria-label={label} aria-describedby={descriptionId} onPress={() => setOpen(true)} className={"relative " + (critical ? "text-danger" : warning ? "text-warning" : "text-accent")}>
				<span id={descriptionId} className='sr-only'>
					{description}
				</span>
				<Icon size={20} aria-hidden='true' />
				{items.length > 0 && (
					<span aria-label='Active notification count' className='bg-accent text-accent-foreground absolute -right-1 -top-1 min-w-4 rounded-full px-1 text-[10px]'>
						{items.length}
					</span>
				)}
			</Button>

			<Popover.Content placement='bottom end' className='w-[calc(100vw-2rem)] max-w-md'>
				<Popover.Dialog aria-label={label} className='flex max-h-[min(36rem,calc(100dvh-8rem))] flex-col'>
					<header className='mb-3 flex items-center justify-between gap-3'>
						<Popover.Heading>{label}</Popover.Heading>
						<Button id={closeControlId} isIconOnly size='sm' variant='ghost' aria-label='Close notifications' onPress={() => setOpen(false)}>
							<IconX size={18} />
						</Button>
					</header>
					<div className='-mx-1 flex min-h-0 flex-col gap-4 overflow-y-auto px-1 py-1'>
						{loading ? (
							<LoadingState label='Loading notifications…' />
						) : error ? (
							<div className='flex flex-col items-start gap-3'>
								<p>Notifications unavailable.</p>
								<Button variant='secondary' onPress={() => void load()}>
									Retry loading notifications
								</Button>
							</div>
						) : (
							items.length === 0 && <p className='text-muted'>No active notifications.</p>
						)}
						{items.map((item) => (
							<article key={item.id} className='border-border border-b pb-4 last:border-b-0 last:pb-0'>
								<Button aria-label={item.subject} variant='ghost' className='h-auto w-full justify-start whitespace-normal px-2 py-2 text-left' onPress={() => setSelected(selected === item.id ? null : item.id)} aria-expanded={selected === item.id}>
									<span className='flex min-w-0 flex-col gap-2'>
										<span>{item.subject}</span>
										<span className='flex flex-wrap items-center gap-2'>
											<Chip size='sm' color={item.severity === "critical" ? "danger" : item.severity === "warning" ? "warning" : "accent"}>
												{item.severity}
											</Chip>
											{item.scopeName && <span className='text-muted text-xs'>{item.scopeName}</span>}
										</span>
									</span>
								</Button>
								{selected === item.id && item.kind === "executor.containment-advice" && (
									<>
										<p className='text-muted mt-2 text-sm'>{containmentSummary(item.data)}</p>
										<p className='mt-3 text-sm'>{typeof item.data.instructions === "string" ? item.data.instructions : ""}</p>
									</>
								)}
								{selected === item.id && item.kind !== "executor.containment-advice" && <p className='text-muted mt-2 text-sm'>{typeof item.data.observedCount === "number" ? `${item.data.observedCount} failed operations in ${item.data.windowSeconds} seconds. Your configured threshold is ${item.data.threshold}.` : typeof item.data.message === "string" ? item.data.message : "A configured notification condition needs attention."}</p>}
								<div className='mt-3 flex items-center justify-end gap-2'>
									<Dropdown>
										<Button isIconOnly size='sm' variant='secondary' aria-label={"Snooze notification " + item.subject} isDisabled={busy !== null}>
											<IconClockPause size={18} aria-hidden='true' />
										</Button>
										<Dropdown.Popover placement='bottom end'>
											<Dropdown.Menu aria-label='Snooze duration' onAction={(key) => void snooze(item.id, Number(key))}>
												<Dropdown.Item id='15' textValue='15 minutes'>
													<Label>15 minutes</Label>
												</Dropdown.Item>
												<Dropdown.Item id='60' textValue='One hour'>
													<Label>One hour</Label>
												</Dropdown.Item>
												<Dropdown.Item id='1440' textValue='One day'>
													<Label>One day</Label>
												</Dropdown.Item>
											</Dropdown.Menu>
										</Dropdown.Popover>
									</Dropdown>
									<Tooltip>
										<Button isIconOnly size='sm' variant='secondary' isDisabled={busy !== null} aria-label={"Dismiss notification " + item.subject} onPress={() => void dismiss(item.id)}>
											<IconCheck size={18} aria-hidden='true' />
										</Button>
										<Tooltip.Content>Dismiss</Tooltip.Content>
									</Tooltip>
								</div>
							</article>
						))}
					</div>
				</Popover.Dialog>
			</Popover.Content>
		</Popover>
	);
}
