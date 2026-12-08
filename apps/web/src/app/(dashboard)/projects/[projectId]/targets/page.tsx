"use client";

import { use, useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { Button, Card, Chip, Table } from "@heroui/react";
import { IconArrowDown, IconArrowUp, IconGripVertical, IconPencil, IconPlayerPause, IconPlayerPlay, IconPlugConnected, IconPlus, IconRoute, IconTarget, IconTrash, IconWorld } from "@tabler/icons-react";
import { BentoGrid } from "@components/ui/bento-grid";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { CopyableValue } from "@components/ui/copyable-value";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState, ListSkeleton, NoAccessState } from "@components/ui/page-state";
import { ProblemAlert } from "@components/ui/problem-alert";
import { RefreshHint } from "@components/ui/refresh-hint";
import { RelativeTime } from "@components/ui/relative-time";
import { RowMenu, type RowMenuItem } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import { useTableReorder } from "@components/ui/use-table-reorder";
import { hasProblem, healthyCount, isHealthy, receivingTarget, strategyLabels, targetHealth, type Destination, type Target } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { cn } from "@lib/cn";
import { useApiResource } from "@lib/use-api-resource";
import { formatDuration } from "@lib/duration";
import { notify } from "@lib/feedback";
import { pluralize } from "@lib/format";
import { resolveStatus } from "@lib/status";
import type { ProjectSummary } from "@types";
import { applyOrder, DestinationDialog, failureMessage, RoutingDialog, RoutingOverview, RunnerDialog, RunnerTokenDialog, SharedRunnerDialog, TargetDialog } from "./destination-dialogs";
import { ScriptDestinations, type ScriptDestination } from "./script-destinations";

type RouteSummary = { id: string; name: string; forward_group_id: string | null };

type TargetKind = Target["kind"];

type Confirmation = {
	title: string;
	body: ReactNode;
	label: string;
	run: () => Promise<unknown>;
	/** Turns a known API refusal into a message that says how to fix it. */
	explain?: (cause: unknown) => string | undefined;
};

export default function DestinationsPage({ params }: { params: Promise<{ projectId: string }> }) {
	const { projectId } = use(params);

	const projectResource = useApiResource<ProjectSummary>("/projects/" + projectId);
	const destinationsResource = useApiResource<Destination[]>("/projects/" + projectId + "/target-groups");
	const routesResource = useApiResource<RouteSummary[]>("/projects/" + projectId + "/endpoints");
	const scriptsResource = useApiResource<ScriptDestination[]>("/projects/" + projectId + "/destinations");

	const project = projectResource.data ?? null;
	const destinations = destinationsResource.data ?? [];
	const routes = routesResource.data ?? [];
	const scriptDestinations = scriptsResource.data ?? null;
	const loading = projectResource.isLoading || destinationsResource.isLoading || routesResource.isLoading || scriptsResource.isLoading;
	const refreshing = projectResource.isRefreshing || destinationsResource.isRefreshing || routesResource.isRefreshing || scriptsResource.isRefreshing;
	const loadError = projectResource.error ?? destinationsResource.error ?? routesResource.error;
	const failure = loadError ? { message: failureMessage(loadError, "Check your connection and try again."), forbidden: loadError instanceof ApiFailure && loadError.status === 403 } : null;

	const [destinationForm, setDestinationForm] = useState<{ destination?: Destination; thenAdd?: TargetKind } | null>(null);
	const [routingFor, setRoutingFor] = useState<{ destination: Destination; addRule: boolean } | null>(null);
	const [targetForm, setTargetForm] = useState<{ destination: Destination; target?: Target; kind?: TargetKind } | null>(null);
	const [runnerFor, setRunnerFor] = useState<Target | null>(null);
	const [tokenFor, setTokenFor] = useState<{ target: Target; token: string } | null>(null);
	const [sharing, setSharing] = useState(false);
	const [confirming, setConfirming] = useState<Confirmation | null>(null);

	const { refresh: refreshProject } = projectResource;
	const { refresh: refreshDestinations, mutate: mutateDestinations } = destinationsResource;
	const { refresh: refreshRoutes } = routesResource;
	const { refresh: refreshScripts } = scriptsResource;

	const load = useCallback(async () => {
		await Promise.all([refreshProject(), refreshDestinations(), refreshRoutes(), refreshScripts()]);
	}, [refreshProject, refreshDestinations, refreshRoutes, refreshScripts]);

	const loadedDestinations = destinationsResource.data;

	const runnerTargets = destinations.flatMap((destination) => destination.targets).filter((target) => target.kind === "runner");

	const sharedWith = (target: Target) => (target.runner?.credentialId ? runnerTargets.filter((other) => other.id !== target.id && other.runner?.credentialId === target.runner?.credentialId) : []);

	const [handledQuery, setHandledQuery] = useState(false);

	// Links from the project overview open a step directly: ?new=destination[&kind=http|runner] or ?runner=<target id>.
	if (!handledQuery && loadedDestinations && !destinationsResource.isRefreshing && typeof window !== "undefined") {
		setHandledQuery(true);
		const query = new URLSearchParams(window.location.search);
		const runner = query.get("runner");
		const kind = query.get("kind");
		if (query.get("new") === "destination") setDestinationForm({ thenAdd: kind === "http" || kind === "runner" ? kind : undefined });
		if (runner) {
			const target = loadedDestinations.flatMap((destination) => destination.targets).find((item) => item.id === runner);
			if (target) setRunnerFor(target);
		}
	}

	useEffect(() => {
		if (handledQuery && window.location.search) window.history.replaceState(null, "", window.location.pathname);
	}, [handledQuery]);

	if (loading)
		return (
			<Page title='Destinations' description='Where your routes send events. A destination tries its targets in priority order and retries until one accepts.'>
				<ListSkeleton label='Loading destinations…' rows={3} />
			</Page>
		);
	if (failure?.forbidden)
		return (
			<Page title='Destinations'>
				<NoAccessState title="You can't view destinations" description='Ask a project admin for access to this project.' />
			</Page>
		);
	if (failure || !project) return <ErrorState size='page' title="Couldn't load destinations" description={failure?.message} onRetry={() => void load()} />;

	const canEdit = project.permissions.includes("destinations.configure");

	async function reorder(ordered: Target[]) {
		mutateDestinations((current = []) => current.map((destination) => (destination.id === ordered[0]?.groupId ? { ...destination, targets: ordered } : destination)));
		try {
			await applyOrder(ordered);
		} catch (cause) {
			notify.failed("Couldn't change the priority", { description: failureMessage(cause, "Try again."), retry: () => void reorder(ordered) });
		}

		await load();
	}

	async function setEnabled(target: Target, enabled: boolean) {
		try {
			await api("/targets/" + target.id, { method: "PATCH", json: { enabled } });
			await load();
			notify.done(enabled ? `${target.name} is back in rotation` : `${target.name} is out of rotation`, { undo: () => void setEnabled(target, !enabled) });
		} catch (cause) {
			notify.failed(`Couldn't change ${target.name}`, { description: failureMessage(cause, "Try again."), retry: () => void setEnabled(target, enabled) });
		}
	}

	function removeTarget(destination: Destination, target: Target) {
		const remaining = destination.targets.filter((item) => item.id !== target.id);
		const wait = formatDuration(destination.maxWaitSeconds);
		let consequence = "Events go to the remaining targets.";
		if (remaining.length === 0) consequence = `${destination.name} has no other target, so new events wait up to ${wait} for one.`;
		else if (isHealthy(target) && !remaining.some(isHealthy)) {
			const others = remaining.length === 1 ? `The other one, ${remaining[0]!.name}, is ${stateLabel(remaining[0]!)}` : `The other ${remaining.length} aren't healthy`;
			consequence = `It's the only healthy target. ${others}, so new events will wait up to ${wait} for ${remaining.length === 1 ? "it" : "one of them"}.`;
		}

		setConfirming({
			title: `Remove ${target.name}?`,
			body: (
				<>
					<p>{consequence}</p>
					<p className='mt-2'>Past attempts stay in Events.</p>
				</>
			),
			label: "Remove target",
			run: () => api("/targets/" + target.id, { method: "DELETE" }),
			explain: (cause) => (cause instanceof ApiFailure && cause.code === "target_in_routing" ? "A routing rule still uses this target. Remove it from the rules first." : undefined),
		});
	}

	function removeDestination(destination: Destination) {
		setConfirming({
			title: `Delete ${destination.name}?`,
			body: destination.targets.length ? `Removes the destination and its ${pluralize(destination.targets.length, "target")}. Past events stay in Events.` : "Removes the destination. Past events stay in Events.",
			label: "Delete destination",
			run: () => api("/target-groups/" + destination.id, { method: "DELETE" }),
			explain: (cause) => (cause instanceof ApiFailure && cause.code === "group_in_use" ? "A route still sends events to this destination. Point that route at another destination first." : undefined),
		});
	}

	function revokeToken(target: Target) {
		setRunnerFor(null);
		if (sharedWith(target).length) {
			setConfirming({
				title: `Disconnect ${target.name} from its Runner?`,
				body: "This target stops receiving events until it gets a token again. The other targets on that Runner keep working.",
				label: "Disconnect target",
				run: () => api("/targets/" + target.id + "/runner", { method: "DELETE" }),
			});

			return;
		}

		setConfirming({
			title: `Revoke the token for ${target.name}?`,
			body: "The Runner using it disconnects, and this target stops receiving events until you create a new token.",
			label: "Revoke token",
			run: () => api("/targets/" + target.id + "/runner", { method: "DELETE" }),
		});
	}

	async function confirm() {
		if (!confirming) return;

		try {
			await confirming.run();
			await load();
		} catch (cause) {
			notify.failed(`Couldn't ${confirming.label.toLowerCase()}`, { description: confirming.explain?.(cause) ?? failureMessage(cause, "Try again.") });
			throw cause;
		}
	}

	return (
		<Page
			title='Destinations'
			description='Where your routes send events. A destination tries its targets in priority order and retries until one accepts.'
			actions={
				<>
					<RefreshHint isRefreshing={refreshing} />
					{canEdit && runnerTargets.length > 1 && (
						<Button variant='secondary' onPress={() => setSharing(true)}>
							<IconPlugConnected size={18} aria-hidden='true' />
							Share one Runner
						</Button>
					)}
					{canEdit && (
						<Button variant='primary' onPress={() => setDestinationForm({})}>
							<IconPlus size={18} aria-hidden='true' />
							New destination
						</Button>
					)}
				</>
			}
		>
			<BentoGrid>
				{destinations.length === 0 && (
					<BentoGrid.Item>
						<EmptyState
							title='No destinations yet'
							description='A destination holds the URLs or Runners that receive your events.'
							icon={<IconTarget />}
							action={
								canEdit && (
									<Button variant='secondary' onPress={() => setDestinationForm({})}>
										New destination
									</Button>
								)
							}
						/>
					</BentoGrid.Item>
				)}
				{destinations.map((destination) => (
					<BentoGrid.Item key={destination.id}>
						<DestinationCard
							projectId={projectId}
							destination={destination}
							routes={routes.filter((route) => route.forward_group_id === destination.id)}
							canEdit={canEdit}
							onAddTarget={() => setTargetForm({ destination })}
							onEdit={() => setDestinationForm({ destination })}
							onDelete={() => removeDestination(destination)}
							onRouting={(addRule) => setRoutingFor({ destination, addRule })}
							onEditTarget={(target) => setTargetForm({ destination, target })}
							onRunner={setRunnerFor}
							onRemoveTarget={(target) => removeTarget(destination, target)}
							onToggleTarget={(target) => void setEnabled(target, !target.enabled)}
							onReorder={(ordered) => void reorder(ordered)}
						/>
					</BentoGrid.Item>
				))}
				{scriptDestinations !== null && (scriptDestinations.length > 0 || canEdit) && (
					<BentoGrid.Item>
						<ScriptDestinations projectId={projectId} destinations={scriptDestinations} canEdit={canEdit} onChanged={() => void load()} />
					</BentoGrid.Item>
				)}
			</BentoGrid>
			{destinationForm && (
				<DestinationDialog
					projectId={projectId}
					destination={destinationForm.destination}
					onClose={() => setDestinationForm(null)}
					onSaved={(saved) => {
						const thenAdd = destinationForm.thenAdd;
						setDestinationForm(null);
						if (thenAdd) setTargetForm({ destination: { ...saved, targets: saved.targets ?? [] }, kind: thenAdd });
						void load();
					}}
				/>
			)}
			{routingFor && (
				<RoutingDialog
					destination={routingFor.destination}
					addRule={routingFor.addRule}
					onClose={() => setRoutingFor(null)}
					onSaved={() => {
						setRoutingFor(null);
						void load();
					}}
				/>
			)}
			{targetForm && (
				<TargetDialog
					destination={targetForm.destination}
					target={targetForm.target}
					initialKind={targetForm.kind}
					onClose={() => setTargetForm(null)}
					onSaved={(saved, token) => {
						setTargetForm(null);
						if (saved.kind === "runner" && !targetForm.target) {
							if (token) setTokenFor({ target: saved, token });
							else setRunnerFor(saved);
						}

						void load();
					}}
				/>
			)}
			{runnerFor && (
				<RunnerDialog
					key={runnerFor.id}
					target={runnerFor}
					sharedWith={sharedWith(runnerFor)}
					onClose={() => setRunnerFor(null)}
					onToken={(token) => {
						setTokenFor({ target: runnerFor, token });
						setRunnerFor(null);
						void load();
					}}
					onRevoke={() => revokeToken(runnerFor)}
				/>
			)}
			{tokenFor && (
				<RunnerTokenDialog
					key={tokenFor.token}
					target={tokenFor.target}
					token={tokenFor.token}
					onClose={() => {
						setTokenFor(null);
						void load();
					}}
				/>
			)}
			{sharing && <SharedRunnerDialog projectId={projectId} targets={runnerTargets} onClose={() => setSharing(false)} onChanged={() => void load()} />}
			<ConfirmDialog isOpen={confirming !== null} onClose={() => setConfirming(null)} title={confirming?.title ?? ""} confirmLabel={confirming?.label ?? ""} onConfirm={confirm}>
				{confirming?.body}
			</ConfirmDialog>
		</Page>
	);
}

type DestinationCardProps = {
	projectId: string;
	destination: Destination;
	routes: RouteSummary[];
	canEdit: boolean;
	onAddTarget: () => void;
	onEdit: () => void;
	onDelete: () => void;
	onRouting: (addRule: boolean) => void;
	onEditTarget: (target: Target) => void;
	onRunner: (target: Target) => void;
	onRemoveTarget: (target: Target) => void;
	onToggleTarget: (target: Target) => void;
	onReorder: (ordered: Target[]) => void;
};

function DestinationCard({ projectId, destination, routes, canEdit, onAddTarget, onEdit, onDelete, onRouting, onEditTarget, onRunner, onRemoveTarget, onToggleTarget, onReorder }: DestinationCardProps) {
	const strategy = strategyLabels[destination.mode];
	const healthy = healthyCount(destination);
	const total = destination.targets.length;
	const receiving = receivingTarget(destination);
	const problem = destination.targets.find(hasProblem);

	const routesInUse = routes.map((route) => route.name).join(", ");

	return (
		<Card className='gap-4 p-4 sm:p-5'>
			<Card.Header className='flex flex-row items-start justify-between gap-3'>
				<span aria-hidden='true' className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl", problem ? "bg-danger-soft text-danger" : "bg-surface-secondary text-muted")}>
					<IconTarget size={18} />
				</span>
				<div className='flex min-w-0 flex-1 flex-col gap-1.5'>
					<div className='flex min-w-0 flex-wrap items-center gap-2'>
						<h2 className='min-w-0 truncate text-lg font-semibold'>{destination.name}</h2>
						{total > 0 && (
							<Chip size='sm' variant='soft' color={healthy === total ? "success" : healthy === 0 ? "danger" : "warning"} className='shrink-0'>
								<span aria-hidden='true' className='size-1.5 rounded-full bg-current' />
								<Chip.Label>
									{healthy} of {pluralize(total, "target")} healthy
								</Chip.Label>
							</Chip>
						)}
					</div>
					<p className='text-muted text-sm'>
						<Chip size='sm' variant='soft' className='mr-2 align-middle'>
							{strategy.chip}
						</Chip>
						{strategy.sentence} · waits up to {formatDuration(destination.maxWaitSeconds)} for one to be ready
						{routes.length > 0 ? (
							<>
								{" · Used by "}
								{routes.map((route, index) => (
									<span key={route.id}>
										{index > 0 && ", "}
										<Link href={"/projects/" + projectId + "/routes/" + route.id} className='text-accent hover:underline'>
											{route.name}
										</Link>
									</span>
								))}
							</>
						) : (
							" · No route uses it yet"
						)}
					</p>
				</div>
				{canEdit && (
					<div className='flex shrink-0 items-center gap-1'>
						<Button size='sm' variant='secondary' onPress={onAddTarget}>
							<IconPlus size={16} aria-hidden='true' />
							<span className='hidden sm:inline'>Add target</span>
							<span className='sr-only sm:hidden'>Add target</span>
						</Button>
						<RowMenu
							label={"Actions for " + destination.name}
							items={[
								{
									id: "edit",
									label: "Edit destination",
									description: "Name, strategy and wait limit",
									icon: <IconPencil />,
									onAction: onEdit,
								},
								{
									id: "routing",
									label: "Routing rules",
									icon: <IconRoute />,
									onAction: () => onRouting(false),
									isDisabled: total === 0,
								},
								{
									id: "delete",
									label: "Delete destination…",
									icon: <IconTrash />,
									danger: true,
									onAction: onDelete,
									isDisabled: routes.length > 0,
									description: routes.length > 0 ? `Used by ${routesInUse}. Point the route at another destination first.` : undefined,
								},
							]}
						/>
					</div>
				)}
			</Card.Header>

			{problem && <ProblemAlert status='warning' title={problemSentence(destination, problem, receiving)} />}

			<Card.Content className='min-w-0'>
				{total > 0 ? (
					<TargetList destination={destination} receiving={receiving} canEdit={canEdit} onEdit={onEditTarget} onRunner={onRunner} onRemove={onRemoveTarget} onToggle={onToggleTarget} onReorder={onReorder} />
				) : (
					<EmptyState
						bare
						title='No targets yet'
						description='Add the URL or Runner that should receive events.'
						icon={<IconTarget />}
						action={
							canEdit && (
								<Button variant='secondary' onPress={onAddTarget}>
									Add target
								</Button>
							)
						}
					/>
				)}
			</Card.Content>

			<Card.Footer className='border-separator flex flex-col items-stretch gap-3 border-t pt-4'>
				{canEdit && total > 1 && <p className='text-muted text-xs'>Drag a row, or use Move up / Move down, to change priority. Changes apply to the next event.</p>}
				<RoutingOverview destination={destination} canEdit={canEdit} onEdit={onRouting} />
			</Card.Footer>
		</Card>
	);
}

function problemSentence(destination: Destination, problem: Target, receiving: Target | undefined) {
	const state = resolveStatus(targetHealth(problem).domain, targetHealth(problem).status).label.toLowerCase();
	const wait = formatDuration(destination.maxWaitSeconds);

	if (destination.mode === "broadcast") return `${problem.name} is ${state}. Its copies are retried for up to ${wait}.`;
	if (receiving) return `${problem.name} is ${state}, so events go to ${receiving.name} until it ${problem.kind === "runner" ? "reconnects" : "recovers"}.`;

	return `${problem.name} is ${state} and no other target is healthy. New events wait up to ${wait}.`;
}

type TargetListProps = {
	destination: Destination;
	receiving: Target | undefined;
	canEdit: boolean;
	onEdit: (target: Target) => void;
	onRunner: (target: Target) => void;
	onRemove: (target: Target) => void;
	onToggle: (target: Target) => void;
	onReorder: (ordered: Target[]) => void;
};

/** The targets in priority order: a reorderable table on wide screens, cards on phones (reorder from the menu). */
function TargetList({ destination, receiving, canEdit, onEdit, onRunner, onRemove, onToggle, onReorder }: TargetListProps) {
	const targets = destination.targets;
	const canReorder = canEdit && targets.length > 1;

	const ordering = useTableReorder(targets, onReorder, destination.id, !canReorder);

	function move(index: number, offset: number) {
		const next = [...targets];
		[next[index], next[index + offset]] = [next[index + offset]!, next[index]!];
		onReorder(next);
	}

	function menu(target: Target, index: number) {
		const items: RowMenuItem[] = [
			{
				id: "edit",
				label: "Edit target",
				icon: <IconPencil />,
				onAction: () => onEdit(target),
			},
		];
		if (target.kind === "runner")
			items.push({
				id: "runner",
				label: "Connection steps",
				description: "Commands and a new token",
				icon: <IconPlugConnected />,
				onAction: () => onRunner(target),
			});
		if (canReorder) {
			items.push({
				id: "up",
				label: "Move up",
				icon: <IconArrowUp />,
				isDisabled: index === 0,
				onAction: () => move(index, -1),
			});
			items.push({
				id: "down",
				label: "Move down",
				icon: <IconArrowDown />,
				isDisabled: index === targets.length - 1,
				onAction: () => move(index, 1),
			});
		}

		items.push(
			target.enabled
				? {
						id: "pause",
						label: "Take out of rotation",
						description: "It stops receiving events",
						icon: <IconPlayerPause />,
						onAction: () => onToggle(target),
					}
				: {
						id: "resume",
						label: "Put back in rotation",
						icon: <IconPlayerPlay />,
						onAction: () => onToggle(target),
					},
		);
		items.push({
			id: "remove",
			label: "Remove target…",
			icon: <IconTrash />,
			danger: true,
			onAction: () => onRemove(target),
		});

		return <RowMenu label={"Actions for " + target.name} items={items} />;
	}

	function reconnect(target: Target) {
		if (!canEdit || target.kind !== "runner" || !hasProblem(target)) return null;

		return (
			<Button size='sm' variant='secondary' onPress={() => onRunner(target)} className='shrink-0'>
				Reconnect
			</Button>
		);
	}

	return (
		<>
			<div className='hidden lg:block'>
				<Table variant='secondary' className='min-w-0'>
					<Table.ScrollContainer>
						<Table.Content aria-label={"Targets in " + destination.name} dragAndDropHooks={ordering.dragAndDropHooks} className='table-fixed'>
							<Table.Header>
								<Table.Column className='w-20'>Priority</Table.Column>
								<Table.Column isRowHeader>Target</Table.Column>
								<Table.Column className='w-52'>Health</Table.Column>
								<Table.Column className='w-32'>Last response</Table.Column>
								<Table.Column className='w-36'>
									<span className='sr-only'>Actions</span>
								</Table.Column>
							</Table.Header>
							<Table.Body items={targets} dependencies={[ordering.visual, receiving, canEdit]}>
								{(target) => {
									const index = targets.indexOf(target);

									return (
										<Table.Row id={target.id} textValue={target.name} data-reorder-id={target.id} data-reorder-group={destination.id} className={cn(hasProblem(target) && "bg-danger-soft/40", ordering.visual?.source === target.id ? "opacity-50" : ordering.visual?.target === target.id ? "outline-accent outline-2" : undefined)}>
											<Table.Cell>
												<span className='flex items-center gap-1'>
													{canReorder && (
														<span {...ordering.handle(target.id)} data-drag-handle className='inline-flex cursor-grab touch-none active:cursor-grabbing'>
															<Button slot='drag' isIconOnly variant='ghost' size='sm' aria-label={"Drag " + target.name} aria-description='Drag to change the priority, or press Enter for keyboard drag and drop' className='cursor-grab touch-none active:cursor-grabbing'>
																<IconGripVertical size={16} aria-hidden='true' />
															</Button>
														</span>
													)}
													<span className='font-medium tabular-nums'>{index + 1}</span>
												</span>
											</Table.Cell>
											<Table.Cell className='min-w-0 overflow-hidden'>
												<TargetIdentity target={target} receiving={receiving?.id === target.id} />
											</Table.Cell>
											<Table.Cell className='min-w-0 overflow-hidden'>
												<TargetHealth target={target} />
											</Table.Cell>
											<Table.Cell className='text-sm'>
												<LastResponse target={target} />
											</Table.Cell>
											<Table.Cell>
												<span className='flex items-center justify-end gap-1'>
													{reconnect(target)}
													{canEdit && menu(target, index)}
												</span>
											</Table.Cell>
										</Table.Row>
									);
								}}
							</Table.Body>
						</Table.Content>
					</Table.ScrollContainer>
				</Table>
			</div>

			<ol aria-label={"Targets in " + destination.name} className='flex flex-col gap-2 lg:hidden'>
				{targets.map((target, index) => (
					<li key={target.id} className={cn("border-border flex min-w-0 items-center gap-3 rounded-2xl border px-3 py-3", hasProblem(target) && "bg-danger-soft/40")}>
						<span className='text-muted w-5 shrink-0 text-center font-medium tabular-nums' aria-label={"Priority " + (index + 1)}>
							{index + 1}
						</span>
						<span className='flex min-w-0 flex-1 flex-col gap-1.5'>
							<TargetIdentity target={target} receiving={receiving?.id === target.id} />
							<TargetHealth target={target} inline />
						</span>
						<span className='flex shrink-0 items-center gap-1'>
							{reconnect(target)}
							{canEdit && menu(target, index)}
						</span>
					</li>
				))}
			</ol>
		</>
	);
}

function TargetIdentity({ target, receiving }: { target: Target; receiving: boolean }) {
	return (
		<span className='flex min-w-0 flex-col gap-0.5'>
			<span className='flex min-w-0 items-center gap-2'>
				<span className='min-w-0 truncate font-medium'>{target.name}</span>
				{receiving && (
					<Chip size='sm' variant='soft' color='accent' className='shrink-0'>
						Receiving events
					</Chip>
				)}
			</span>
			<span className='text-muted flex min-w-0 items-center gap-1.5 text-xs'>
				{target.kind === "runner" ? <IconPlugConnected size={14} aria-hidden='true' className='shrink-0' /> : <IconWorld size={14} aria-hidden='true' className='shrink-0' />}
				{target.kind === "runner" ? (
					target.deliveryUrl ? (
						<>
							<span className='shrink-0'>Runner ·</span>
							<CopyableValue value={target.deliveryUrl} label='Local URL' tail={16} className='flex-1' />
						</>
					) : (
						<span className='truncate'>Runner · forwards to localhost on that machine</span>
					)
				) : (
					<>
						<span className='shrink-0'>HTTP ·</span>
						{target.deliveryUrl ? <CopyableValue value={target.deliveryUrl} label='Delivery URL' tail={16} className='flex-1' /> : null}
					</>
				)}
			</span>
		</span>
	);
}

function TargetHealth({ target, inline = false }: { target: Target; inline?: boolean }) {
	const health = targetHealth(target);
	const seen = target.runner ? target.runner.lastSeenAt : target.health.lastCheckedAt;

	return (
		<span className={inline ? "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" : "flex min-w-0 flex-col items-start gap-1"}>
			<StatusChip domain={health.domain} status={health.status} dot />
			{seen && (
				<span className='text-muted truncate text-xs'>
					{target.runner ? "Last seen " : "Last check "}
					<RelativeTime value={seen} />
				</span>
			)}
			{inline && target.kind === "http" && <LastResponse target={target} />}
		</span>
	);
}

/** The answer to the last check or delivery: a status chip for an HTTP status, plain text otherwise. */
function LastResponse({ target }: { target: Target }) {
	const status = target.health.lastStatus;

	if (status)
		return (
			<Chip size='sm' variant='soft' color={status < 300 ? "success" : status < 500 ? "warning" : "danger"} className='font-mono'>
				HTTP {status}
			</Chip>
		);

	return <span className='text-muted text-sm'>{target.kind === "http" && target.health.lastError ? "No answer" : "None yet"}</span>;
}

function stateLabel(target: Target) {
	const health = targetHealth(target);

	return resolveStatus(health.domain, health.status).label.toLowerCase();
}
