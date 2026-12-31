"use client";

import { useLiveSubscription } from "@components/live-subscription";
import { ListSkeleton } from "@components/ui/page-state";
import { RelativeTime } from "@components/ui/relative-time";
import { notify } from "@lib/feedback";
import { severityStatus } from "@lib/status";
import { useEffect, useState, useCallback, useId } from "react";
import { Badge, Button, Chip, Dropdown, Label, Popover, ScrollShadow } from "@heroui/react";
import { Link } from "react-aria-components";
import { IconAlertOctagon, IconAlertTriangle, IconArrowRight, IconBell, IconBellCog, IconChevronDown, IconInfoCircle, IconX } from "@tabler/icons-react";
import { api } from "@lib/api-client";
import { alertDetails, alertEventsPath } from "@contracts/alerts";
import { formatDateTime, formatSpan, pluralize } from "@lib/format";

type Scope = { type: "instance" | "organization" | "workspace" | "project"; id: string };
type Severity = "info" | "warning" | "critical";
type Notice = {
	id: string;
	subject: string;
	severity: Severity;
	kind: string;
	scope?: Scope;
	scopeName?: string;
	firstSeen?: string;
	lastSeen?: string;
	data: Record<string, unknown>;
};

/** Severity icons and text tones; labels and colours come from `severityStatus` in `@lib/status`. */
const severities: Record<
	Severity,
	{
		label: string;
		color: "default" | "warning" | "danger";
		icon: typeof IconBell;
		tone: string;
	}
> = {
	info: {
		label: severityStatus.info.label,
		color: severityStatus.info.color as "default" | "warning" | "danger",
		icon: IconInfoCircle,
		tone: "text-muted",
	},
	warning: {
		label: severityStatus.warning.label,
		color: severityStatus.warning.color as "default" | "warning" | "danger",
		icon: IconAlertTriangle,
		tone: "text-warning",
	},
	critical: {
		label: severityStatus.critical.label,
		color: severityStatus.critical.color as "default" | "warning" | "danger",
		icon: IconAlertOctagon,
		tone: "text-danger",
	},
};

const runtimeNames: Record<string, string> = { runc: "ordinary Docker (runc)", runsc: "gVisor (runsc)", kata: "Kata Containers (kata)" };

function containmentSummary(data: Record<string, unknown>) {
	const mode = typeof data.configuredMode === "string" ? data.configuredMode : "runc";
	const name = runtimeNames[mode] ?? mode;
	if (data.isolation === "hardened") return `Configured mode: ${name}. Scripts run with container and resource limits plus a hardened runtime.`;
	if (data.isolation === "degraded") return `Configured mode: ${name}. This hosted instance needs a hardened runtime, so scripts don't run until one is configured.`;

	return `Configured mode: ${name}. Scripts run with container and resource limits; extra host isolation is optional.`;
}

function summary(item: Notice) {
	if (item.kind === "executor.containment-advice") return containmentSummary(item.data);
	const failures = alertDetails.safeParse(item.data).data;
	if (failures) {
		const more = (shown: string[], total: number) => shown.join(", ") + (total > shown.length ? ` and ${total - shown.length} more` : "");

		const routes = more(
			failures.routes.map((route) => route.name),
			failures.routeCount,
		);

		return [routes, more(failures.destinations, failures.destinationCount), `first failure ${formatDateTime(failures.firstFailureAt)}`].filter(Boolean).join(" · ");
	}

	if (typeof item.data.observedCount === "number") return `${pluralize(item.data.observedCount, "failed operation")} within ${typeof item.data.windowSeconds === "number" ? formatSpan(item.data.windowSeconds) : "the rule window"} (rule: ${String(item.data.threshold)}).`;
	if (typeof item.data.message === "string") return item.data.message;

	return "A notification rule needs attention.";
}

/** Where to fix it: the page the notice is about. */
function source(item: Notice): { label: string; href: string } | null {
	if (item.kind === "executor.containment-advice") return { label: "Open Installation", href: "/admin/installation" };
	if (item.kind === "organization.plan-usage" && item.scope) return { label: "Open usage and limits", href: `/organizations/${item.scope.id}/usage` };
	const failures = item.scope && alertDetails.safeParse(item.data).data;
	if (item.scope && failures) return { label: "View failed events", href: alertEventsPath(item.scope, failures) };
	if (item.scope?.type === "project") return { label: "Open events", href: "/projects/" + item.scope.id + "/events" };
	if (item.scope?.type === "workspace") return { label: "Open workspace", href: "/workspaces/" + item.scope.id };
	if (item.scope?.type === "organization") return { label: "Open organization", href: "/organizations/" + item.scope.id };

	return null;
}

/**
 * The bell: a count badge coloured by the highest active severity, and a panel listing active
 * notifications with Dismiss and Snooze.
 */
export function NotificationInbox({ scope, label = "Inbox" }: { scope?: Scope; label?: string }) {
	const descriptionId = useId();

	const closeControlId = useId();

	const { subscribe } = useLiveSubscription();

	const [open, setOpen] = useState(false);
	const [items, setItems] = useState<Notice[]>([]);
	const [selected, setSelected] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);

	const scopeType = scope?.type;
	const scopeId = scope?.id;

	const fetchData = useCallback(() => api<Notice[]>(scopeType && scopeId ? "/notifications?scopeType=" + scopeType + "&scopeId=" + encodeURIComponent(scopeId) : "/notifications?account=true"), [scopeType, scopeId]);

	const receive = useCallback((items: Notice[]) => {
		setItems(items);
		setError(false);
		setLoading(false);
	}, []);

	const failed = useCallback(() => {
		setError(true);
		setLoading(false);
	}, []);

	const load = useCallback(async () => {
		try {
			receive(await fetchData());
		} catch {
			failed();
		}
	}, [fetchData, receive, failed]);

	useEffect(() => {
		let active = true;

		const refresh = () =>
			fetchData().then(
				(data) => {
					if (active) receive(data);
				},
				() => {
					if (active) failed();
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

	async function act(item: Notice, action: "snooze" | "dismiss", minutes?: number) {
		setBusy(item.id);
		try {
			await api("/notifications/" + item.id + "/" + action, action === "snooze" ? { method: "POST", json: { minutes } } : { method: "POST" });
			await load();
			document.getElementById(closeControlId)?.focus({ preventScroll: true });
		} catch {
			notify.failed(action === "snooze" ? "Couldn't snooze the notification" : "Couldn't dismiss the notification", { retry: () => void act(item, action, minutes) });
		} finally {
			setBusy(null);
		}
	}

	const severity: Severity = items.some((item) => item.severity === "critical") ? "critical" : items.some((item) => item.severity === "warning") ? "warning" : "info";
	const description = loading ? "Loading notifications." : items.length > 0 ? `${items.length} active notification${items.length === 1 ? "" : "s"}. Highest severity: ${severity}.` : error ? "Notifications unavailable." : "No active notifications.";

	return (
		<Popover isOpen={open} onOpenChange={setOpen}>
			<Button isIconOnly variant='ghost' size='sm' aria-label={label} aria-describedby={descriptionId} onPress={() => setOpen(true)} className='text-muted relative'>
				<span id={descriptionId} className='sr-only'>
					{description}
				</span>
				<Badge.Anchor>
					<IconBell size={20} aria-hidden='true' className='size-5' />
					{items.length > 0 && (
						<Badge size='sm' color={severities[severity].color} aria-label='Active notification count' className='translate-x-2.5 -translate-y-0.5'>
							{items.length}
						</Badge>
					)}
				</Badge.Anchor>
			</Button>

			<Popover.Content placement='bottom end' className='w-[calc(100vw-1rem)] max-w-[400px] p-0'>
				<Popover.Dialog aria-label={label} className='flex max-h-[min(36rem,calc(100dvh-5rem))] flex-col p-0'>
					<header className='border-separator flex shrink-0 items-center gap-2 border-b px-4 py-3'>
						<Popover.Heading className='text-base font-semibold'>{label}</Popover.Heading>
						{items.length > 0 && (
							<Chip size='sm' variant='soft'>
								{items.length} active
							</Chip>
						)}
						<Button id={closeControlId} isIconOnly size='sm' variant='ghost' aria-label='Close inbox' className='ml-auto' onPress={() => setOpen(false)}>
							<IconX size={18} />
						</Button>
					</header>
					<ScrollShadow className='flex min-h-0 flex-col'>
						{loading ? (
							<div className='p-4'>
								<ListSkeleton rows={3} label='Loading notifications' />
							</div>
						) : error ? (
							<div className='flex flex-col items-start gap-3 p-4'>
								<p className='m-0 text-sm'>Notifications unavailable.</p>
								<Button size='sm' variant='secondary' onPress={() => void load()}>
									Try again
								</Button>
							</div>
						) : (
							items.length === 0 && <p className='text-muted m-0 px-4 py-6 text-center text-sm'>No active notifications.</p>
						)}
						{items.map((item) => {
							const meta = severities[item.severity] ?? severities.info;
							const target = source(item);

							return (
								<article key={item.id} className='border-separator flex gap-3 border-b px-4 py-3 last:border-b-0'>
									<meta.icon size={18} aria-hidden='true' className={"mt-2 shrink-0 " + meta.tone} />
									<div className='flex min-w-0 flex-1 flex-col gap-1.5'>
										<Button aria-label={item.subject} aria-expanded={selected === item.id} variant='ghost' className='-mx-2 h-auto min-h-0 justify-start px-2 py-1 text-left text-sm font-medium whitespace-normal' onPress={() => setSelected(selected === item.id ? null : item.id)}>
											{item.subject}
										</Button>
										<div className='text-muted flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs'>
											<Chip size='sm' variant='soft' color={meta.color}>
												{meta.label}
											</Chip>
											{item.scopeName && <span className='min-w-0 truncate'>{item.scopeName}</span>}
											{(item.lastSeen ?? item.firstSeen) && <RelativeTime value={(item.lastSeen ?? item.firstSeen)!} />}
										</div>
										{selected === item.id && (
											<div className='flex flex-col gap-2 text-sm'>
												<p className='text-muted m-0'>{summary(item)}</p>
												{item.kind === "executor.containment-advice" && typeof item.data.instructions === "string" && <p className='m-0'>{item.data.instructions}</p>}
											</div>
										)}
										{target && (
											<Link href={target.href} className='text-accent flex w-fit items-center gap-1 text-xs no-underline hover:underline' onClick={() => setOpen(false)}>
												{target.label}
												<IconArrowRight size={14} aria-hidden='true' />
											</Link>
										)}
										<div className='mt-1 flex items-center gap-2'>
											<Button size='sm' variant='secondary' isDisabled={busy !== null} aria-label={"Dismiss notification " + item.subject} onPress={() => void act(item, "dismiss")}>
												Dismiss
											</Button>
											<Dropdown>
												<Button size='sm' variant='ghost' aria-label={"Snooze notification " + item.subject} isDisabled={busy !== null}>
													Snooze
													<IconChevronDown size={14} aria-hidden='true' />
												</Button>
												<Dropdown.Popover placement='bottom start'>
													<Dropdown.Menu aria-label='Snooze duration' onAction={(key) => void act(item, "snooze", Number(key))}>
														<Dropdown.Item id='15' textValue='15 minutes'>
															<Label>15 minutes</Label>
														</Dropdown.Item>
														<Dropdown.Item id='60' textValue='1 hour'>
															<Label>1 hour</Label>
														</Dropdown.Item>
														<Dropdown.Item id='1440' textValue='1 day'>
															<Label>1 day</Label>
														</Dropdown.Item>
													</Dropdown.Menu>
												</Dropdown.Popover>
											</Dropdown>
										</div>
									</div>
								</article>
							);
						})}
					</ScrollShadow>
					<footer className='border-separator flex shrink-0 items-center border-t px-4 py-2.5'>
						<Link href='/account/notifications' className='text-muted hover:text-foreground flex items-center gap-1.5 text-xs no-underline' onClick={() => setOpen(false)}>
							<IconBellCog size={16} aria-hidden='true' />
							Notification settings
						</Link>
					</footer>
				</Popover.Dialog>
			</Popover.Content>
		</Popover>
	);
}
