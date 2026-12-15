"use client";

import { use, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Card, Chip, Table, Tooltip } from "@heroui/react";
import { IconArrowDown, IconArrowUp, IconGripVertical, IconHeartbeat, IconPencil, IconPlayerPause, IconPlayerPlay, IconPlugConnected, IconPlus, IconRoute, IconSend, IconTarget, IconTrash, IconWorld } from "@tabler/icons-react";
import { BentoGrid } from "@components/ui/bento-grid";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { CopyableValue } from "@components/ui/copyable-value";
import { Page } from "@components/ui/page-header";
import { EmptyState, ErrorState, ListSkeleton, NoAccessState, NotFoundState } from "@components/ui/page-state";
import { ProblemAlert } from "@components/ui/problem-alert";
import { RefreshHint } from "@components/ui/refresh-hint";
import { RelativeTime } from "@components/ui/relative-time";
import { RowMenu, type RowMenuItem } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import { useTableReorder } from "@components/ui/use-table-reorder";
import { destinationAnchor, hasProblem, healthyCount, isHealthy, receivingTarget, strategyLabels, targetHealth, type Destination, type Target } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { cn } from "@lib/cn";
import { useApiResource } from "@lib/use-api-resource";
import { formatDuration } from "@lib/duration";
import { notify } from "@lib/feedback";
import { pluralize } from "@lib/format";
import { resolveStatus } from "@lib/status";
import type { ProjectSummary } from "@types";
import { craneDisplayName, craneServesNote, type CraneCredential } from "@lib/crane";
import { applyOrder, DestinationDialog, failureMessage, RoutingDialog, RoutingOverview, CraneDialog, TargetDialog, type CraneConnected } from "./destination-dialogs";
import { CraneNames, CraneTable, CraneTokenDialog } from "@components/crane/crane-parts";
import { TestReceiverChip } from "@components/test-receiver";
import { NewDestinationDialog } from "./new-destination";

type RouteSummary = {
	id: string;
	name: string;
	slug: string;
	forward_group_id: string | null;
	script_sets_target?: boolean;
};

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

	const router = useRouter();
	const projectResource = useApiResource<ProjectSummary>("/projects/" + projectId);
	const destinationsResource = useApiResource<Destination[]>("/projects/" + projectId + "/target-groups");
	const routesResource = useApiResource<RouteSummary[]>("/projects/" + projectId + "/endpoints");
	// Cranes need both permissions their tokens use; without them the section stays hidden.
	const canManageCranes = Boolean(projectResource.data?.permissions.includes("destinations.configure") && projectResource.data.permissions.includes("payload.read"));

	const cranesResource = useApiResource<{ credentials: CraneCredential[] }>(canManageCranes ? "/projects/" + projectId + "/crane-credentials" : null);

	const cranes = cranesResource.data?.credentials ?? [];

	const project = projectResource.data ?? null;
	const destinations = destinationsResource.data ?? [];
	const routes = routesResource.data ?? [];
	const loading = projectResource.isLoading || destinationsResource.isLoading || routesResource.isLoading;
	const refreshing = projectResource.isRefreshing || destinationsResource.isRefreshing || routesResource.isRefreshing;
	const loadError = projectResource.error ?? destinationsResource.error ?? routesResource.error;
	const failure = loadError ? { message: failureMessage(loadError, "Check your connection and try again."), forbidden: loadError instanceof ApiFailure && loadError.status === 403 } : null;

	const [destinationForm, setDestinationForm] = useState<{ destination?: Destination; thenAdd?: TargetKind } | null>(null);
	const [creatingDestination, setCreatingDestination] = useState(false);
	/** Set when the user came from the project setup checklist: they go back there once the destination can receive events. */
	const [returnToProject, setReturnToProject] = useState(false);
	const [routingFor, setRoutingFor] = useState<{ destination: Destination; addRule: boolean } | null>(null);
	const [targetForm, setTargetForm] = useState<{
		destination: Destination;
		target?: Target;
		kind?: TargetKind;
		defaultKind?: TargetKind;
	} | null>(null);
	const [craneFor, setCraneFor] = useState<Target | null>(null);
	const [tokenFor, setTokenFor] = useState<{ title: string; credential: CraneCredential; token: string } | null>(null);
	const [confirming, setConfirming] = useState<Confirmation | null>(null);

	const { refresh: refreshProject } = projectResource;
	const { refresh: refreshDestinations, mutate: mutateDestinations } = destinationsResource;
	const { refresh: refreshRoutes } = routesResource;
	const { refresh: refreshCranes } = cranesResource;

	const load = useCallback(async () => {
		await Promise.all([refreshProject(), refreshDestinations(), refreshRoutes(), refreshCranes()]);
	}, [refreshProject, refreshDestinations, refreshRoutes, refreshCranes]);

	const loadedDestinations = destinationsResource.data;

	/** A served target opens its Crane; one without a Crane opens Connect. */
	function openCrane(target: Target) {
		if (target.crane?.credentialId) router.push("/projects/" + projectId + "/targets/cranes/" + target.crane.credentialId);
		else setCraneFor(target);
	}

	function craneConnected(target: Target, result: CraneConnected) {
		setCraneFor(null);
		if (result.token) setTokenFor({ title: "Connect " + craneDisplayName(result.credential), credential: result.credential, token: result.token });
		else notify.done(`${target.name} added to ${craneDisplayName(result.credential)}`, { description: craneServesNote(result.credential.state) });
		void load();
	}

	const [handledQuery, setHandledQuery] = useState(false);

	// Links open a step directly: ?new=destination[&kind=http|crane][&from=project], ?addTarget=<destination id>[&from=project], ?crane=<target id> or ?target=<target id>.
	if (!handledQuery && loadedDestinations && !destinationsResource.isRefreshing && typeof window !== "undefined") {
		setHandledQuery(true);
		const query = new URLSearchParams(window.location.search);
		const crane = query.get("crane");
		const kind = query.get("kind");
		const addTo = loadedDestinations.find((destination) => destination.id === query.get("addTarget"));
		setReturnToProject(query.get("from") === "project");
		if (query.get("new") === "destination") {
			if (kind === "crane") setDestinationForm({ thenAdd: "crane" });
			else setCreatingDestination(true);
		}

		if (addTo) setTargetForm({ destination: addTo });
		if (crane) {
			const target = loadedDestinations.flatMap((destination) => destination.targets).find((item) => item.id === crane);
			if (target) openCrane(target);
		}

		// From an event's failed attempt: ?target=<id> opens that target's editor.
		const edit = query.get("target");
		const owner = edit ? loadedDestinations.find((destination) => destination.targets.some((item) => item.id === edit)) : undefined;
		if (owner) setTargetForm({ destination: owner, target: owner.targets.find((item) => item.id === edit) });
	}

	useEffect(() => {
		if (handledQuery && window.location.search) window.history.replaceState(null, "", window.location.pathname + window.location.hash);
	}, [handledQuery]);

	// A new HTTP target is checked within seconds; refresh until every active one has a result, so "Not checked yet" turns live.
	const waitingForCheck = destinations.some((destination) => destination.targets.some((target) => target.kind === "http" && target.enabled && !target.health.lastCheckedAt));

	useEffect(() => {
		if (!waitingForCheck) return;
		const timer = window.setInterval(() => void refreshDestinations(), 3000);

		return () => window.clearInterval(timer);
	}, [waitingForCheck, refreshDestinations]);

	if (loading)
		return (
			<Page title='Destinations'>
				<ListSkeleton label='Loading destinations…' rows={3} />
			</Page>
		);
	if (failure?.forbidden)
		return (
			<Page title='Destinations'>
				<NoAccessState title="You can't view destinations" />
			</Page>
		);
	if (loadError instanceof ApiFailure && (loadError.status === 404 || loadError.status === 400))
		return (
			<Page title='Destinations'>
				<NotFoundState title="This project doesn't exist or you can't see it" backHref='/projects' backLabel='Go to projects' />
			</Page>
		);
	if (failure || !project)
		return (
			<Page title='Destinations'>
				<ErrorState title="Couldn't load destinations" description={failure?.message} onRetry={() => void load()} />
			</Page>
		);

	const canEdit = project.permissions.includes("destinations.configure");

	async function reorder(ordered: Target[]) {
		mutateDestinations((current = []) => current.map((destination) => (destination.id === ordered[0]?.groupId ? { ...destination, targets: ordered } : destination)));
		try {
			await applyOrder(ordered);
			notify.done("Priority changed", { description: "It applies to the next event." });
		} catch (cause) {
			notify.failed("Couldn't change the priority", { description: failureMessage(cause, "Try again."), retry: () => void reorder(ordered) });
		}

		await load();
	}

	async function setEnabled(target: Target, enabled: boolean) {
		try {
			await api("/targets/" + target.id, { method: "PATCH", json: { enabled } });
			await load();
			notify.done(enabled ? `${target.name} turned on` : `${target.name} turned off`, { undo: () => void setEnabled(target, !enabled) });
		} catch (cause) {
			notify.failed(`Couldn't change ${target.name}`, { description: failureMessage(cause, "Try again."), retry: () => void setEnabled(target, enabled) });
		}
	}

	async function sendTest(target: Target) {
		try {
			const result = await api<{
				delivered: boolean;
				status: number | null;
				durationMs: number;
				error?: string;
			}>("/targets/" + target.id + "/test", { method: "POST" });
			if (result.status === null) notify.failed(`${target.name} didn't answer`, { description: result.error === "timeout" ? "It took longer than the delivery timeout." : "Check the delivery URL and that the app is running.", retry: () => void sendTest(target) });
			else if (result.delivered) notify.done(`${target.name} answered HTTP ${result.status}`, { description: `The test event arrived in ${result.durationMs} ms. It isn't stored in Events.` });
			else notify.failed(`${target.name} answered HTTP ${result.status}`, { description: "A real event would count as failed. Check the URL and the authentication.", retry: () => void sendTest(target) });
		} catch (cause) {
			notify.failed("Couldn't send the test event", { description: failureMessage(cause, "Try again."), retry: () => void sendTest(target) });
		}
	}

	async function checkNow(target: Target, quiet = false) {
		try {
			const checked = await api<Target>("/targets/" + target.id + "/check", { method: "POST" });
			await load();
			if (quiet) return;
			if (checked.health.healthy) notify.done(`${target.name} is healthy`, { description: checked.health.lastStatus ? `It answered HTTP ${checked.health.lastStatus}.` : undefined });
			else notify.failed(`${target.name} is failing`, { description: checked.health.lastStatus ? `The health check got HTTP ${checked.health.lastStatus}.` : "The health check got no answer." });
		} catch (cause) {
			if (!quiet) notify.failed("Couldn't run the health check", { description: failureMessage(cause, "Try again."), retry: () => void checkNow(target) });
		}
	}

	/** The destination can receive events: go back to the setup checklist, or offer the next step. */
	function ready(destination: Destination) {
		if (returnToProject) {
			router.push("/projects/" + projectId);

			return;
		}

		if (!routes.some((route) => route.forward_group_id === destination.id)) notify.done(`${destination.name} is ready`, { description: "Create a route that delivers to it.", action: { label: "Create route", onPress: () => router.push(newRouteHref(projectId, destination.id)) } });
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
			description='Where your routes deliver events, with the targets that receive them.'
			actions={
				<>
					<RefreshHint isRefreshing={refreshing} />
					{canManageCranes && (
						<Link href={"/projects/" + projectId + "/targets/cranes/new"} className='button button--secondary'>
							<IconPlugConnected size={18} aria-hidden='true' />
							Connect a Crane
						</Link>
					)}
					{canEdit && (
						<Button variant='primary' onPress={() => setCreatingDestination(true)}>
							<IconPlus size={18} aria-hidden='true' />
							New destination
						</Button>
					)}
				</>
			}
		>
			{cranes.length > 0 && (
				<section aria-labelledby='cranes-heading' className='mb-4 flex min-w-0 flex-col gap-2'>
					<h2 id='cranes-heading' className='text-base font-semibold'>
						Cranes
					</h2>
					<CraneTable projectId={projectId} cranes={cranes} />
				</section>
			)}
			<CraneNames.Provider value={new Map(cranes.map((crane) => [crane.id, craneDisplayName(crane)]))}>
				<BentoGrid>
					{destinations.length === 0 && (
						<BentoGrid.Item>
							<EmptyState
								title='No destinations yet'
								description="A destination is where your routes deliver events: your app's URL, or an app on your laptop through a Crane."
								icon={<IconTarget />}
								action={
									canEdit && (
										<div className='flex flex-wrap justify-center gap-2'>
											<Button variant='primary' onPress={() => setCreatingDestination(true)}>
												<IconWorld size={18} aria-hidden='true' />
												Add HTTP endpoint
											</Button>
											{canManageCranes && (
												<Link href={"/projects/" + projectId + "/targets/cranes/new"} className='button button--secondary'>
													<IconPlugConnected size={18} aria-hidden='true' />
													Connect a local app
												</Link>
											)}
										</div>
									)
								}
							/>
						</BentoGrid.Item>
					)}
					{[...destinations]
						.sort((a, b) => Number(b.targets.some(hasProblem)) - Number(a.targets.some(hasProblem)))
						.map((destination) => (
							<BentoGrid.Item key={destination.id}>
								<DestinationCard
									projectId={projectId}
									destination={destination}
									routes={routes.filter((route) => route.forward_group_id === destination.id)}
									canEdit={canEdit}
									onAddTarget={() => setTargetForm({ destination, defaultKind: destination.targets.at(-1)?.kind })}
									onEdit={() => setDestinationForm({ destination })}
									onDelete={() => removeDestination(destination)}
									onRouting={(addRule) => setRoutingFor({ destination, addRule })}
									onEditTarget={(target) => setTargetForm({ destination, target })}
									onCrane={openCrane}
									onRemoveTarget={(target) => removeTarget(destination, target)}
									onToggleTarget={(target) => void setEnabled(target, !target.enabled)}
									onTestTarget={(target) => void sendTest(target)}
									onCheckTarget={(target) => void checkNow(target)}
									onReorder={(ordered) => void reorder(ordered)}
								/>
							</BentoGrid.Item>
						))}
				</BentoGrid>
			</CraneNames.Provider>
			{creatingDestination && (
				<NewDestinationDialog
					projectId={projectId}
					onClose={() => setCreatingDestination(false)}
					onCrane={() => {
						setCreatingDestination(false);
						setDestinationForm({ thenAdd: "crane" });
					}}
					onCreated={(created) => {
						setCreatingDestination(false);
						void load();
						const first = created.targets[0];
						if (first) void checkNow(first, true);
						ready(created);
					}}
				/>
			)}
			{destinationForm && (
				<DestinationDialog
					projectId={projectId}
					destination={destinationForm.destination}
					onClose={() => setDestinationForm(null)}
					onSaved={(saved) => {
						const created = !destinationForm.destination;
						setDestinationForm(null);
						// A new destination has no target yet, so adding one is the next step.
						if (created) setTargetForm({ destination: { ...saved, targets: saved.targets ?? [] }, kind: destinationForm.thenAdd });
						void load();
					}}
				/>
			)}
			{routingFor && (
				<RoutingDialog
					destination={routingFor.destination}
					routes={(routesResource.data ?? []).filter((route) => route.forward_group_id === routingFor.destination.id)}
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
					projectId={projectId}
					destination={targetForm.destination}
					target={targetForm.target}
					initialKind={targetForm.kind}
					defaultKind={targetForm.defaultKind}
					cranes={cranes}
					onClose={() => setTargetForm(null)}
					onSaved={(saved, crane) => {
						setTargetForm(null);
						if (crane) craneConnected(saved, crane);
						else void load();
						if (saved.kind === "http" && !targetForm.target) {
							void checkNow(saved, true);
							ready(targetForm.destination);
						}
					}}
				/>
			)}
			{craneFor && <CraneDialog key={craneFor.id} projectId={projectId} target={craneFor} cranes={cranes} onClose={() => setCraneFor(null)} onConnected={(result) => craneConnected(craneFor, result)} />}
			{tokenFor && (
				<CraneTokenDialog
					key={tokenFor.token}
					title={tokenFor.title}
					credentialId={tokenFor.credential.id}
					token={tokenFor.token}
					localUrls={tokenFor.credential.targets.map((target) => target.deliveryUrl)}
					onClose={() => {
						setTokenFor(null);
						void load();
						if (returnToProject) router.push("/projects/" + projectId);
					}}
				/>
			)}
			<ConfirmDialog isOpen={confirming !== null} onClose={() => setConfirming(null)} title={confirming?.title ?? ""} confirmLabel={confirming?.label ?? ""} onConfirm={confirm}>
				{confirming?.body}
			</ConfirmDialog>
		</Page>
	);
}

/** The project overview with the New route dialog open, pointed at this destination. */
function newRouteHref(projectId: string, destinationId: string) {
	return "/projects/" + projectId + "?new=route&destination=" + destinationId;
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
	onCrane: (target: Target) => void;
	onRemoveTarget: (target: Target) => void;
	onToggleTarget: (target: Target) => void;
	onTestTarget: (target: Target) => void;
	onCheckTarget: (target: Target) => void;
	onReorder: (ordered: Target[]) => void;
};

function DestinationCard({ projectId, destination, routes, canEdit, onAddTarget, onEdit, onDelete, onRouting, onEditTarget, onCrane, onRemoveTarget, onToggleTarget, onTestTarget, onCheckTarget, onReorder }: DestinationCardProps) {
	const strategy = strategyLabels[destination.mode];
	const healthy = healthyCount(destination);
	const total = destination.targets.length;
	// Turned-off targets are a choice, not a problem: the health chip counts only the active ones.
	const active = destination.targets.filter((target) => target.enabled).length;
	// Targets that haven't been checked yet are neither healthy nor failing.
	const unchecked = destination.targets.filter((target) => target.enabled && targetHealth(target).status === "unknown").length;
	const receiving = receivingTarget(destination);
	const problem = destination.targets.find(hasProblem);
	const anchor = destinationAnchor(destination.id);

	const [highlighted, setHighlighted] = useState(false);

	useEffect(() => {
		if (window.location.hash !== "#" + anchor) return;
		document.getElementById(anchor)?.scrollIntoView({ block: "start" });
		// eslint-disable-next-line react-hooks/set-state-in-effect -- a link to this card highlights it briefly
		setHighlighted(true);
		const timer = window.setTimeout(() => setHighlighted(false), 2000);

		return () => window.clearTimeout(timer);
	}, [anchor]);

	const routeHref = (route: RouteSummary) => "/projects/" + projectId + "/routes/" + route.id;

	const scriptRoutes = routes.filter((route) => route.script_sets_target).map((route) => ({ name: route.name, href: routeHref(route) + "?section=code" }));
	const checked = active - unchecked;
	const chipColor = active === 0 || checked === 0 ? "default" : healthy === checked ? "success" : healthy === 0 ? "danger" : "warning";

	return (
		<Card id={anchor} className={cn("scroll-mt-20 gap-4 p-4 transition-shadow sm:p-5", highlighted && "ring-accent ring-2")}>
			<Card.Header className='flex flex-row items-start justify-between gap-3'>
				<span aria-hidden='true' className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl", problem ? (receiving ? "bg-warning-soft text-warning" : "bg-danger-soft text-danger") : "bg-surface-secondary text-muted")}>
					<IconTarget size={18} />
				</span>
				<div className='flex min-w-0 flex-1 flex-col gap-1.5'>
					<div className='flex min-w-0 flex-wrap items-center gap-2'>
						<h2 className='min-w-0 truncate text-lg font-semibold'>{destination.name}</h2>
						{total > 0 && (
							<Chip size='sm' variant='soft' color={chipColor} className='shrink-0'>
								<span aria-hidden='true' className='size-1.5 rounded-full bg-current' />
								<Chip.Label>
									{active === 0 ? "All targets off" : checked === 0 ? "Checking…" : `${healthy} of ${pluralize(active, "active target")} healthy`}
									{active > 0 && total > active && ` · ${total - active} off`}
								</Chip.Label>
							</Chip>
						)}
					</div>
					<div className='text-muted flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm'>
						<Chip size='sm' variant='soft'>
							{strategy.chip}
						</Chip>
						<span>Gives up after {formatDuration(destination.maxWaitSeconds)}</span>
						{routes.length > 0 ? (
							<span className='min-w-0'>
								{"Used by "}
								{routes.map((route, index) => (
									<span key={route.id}>
										{index > 0 && ", "}
										<Link href={routeHref(route)} className='text-accent hover:underline'>
											{route.name}
										</Link>
									</span>
								))}
							</span>
						) : (
							<span className='flex flex-wrap items-center gap-x-1'>
								Not used by a route
								{total > 0 && (
									<>
										{" · "}
										<Link href={newRouteHref(projectId, destination.id)} className='text-accent hover:underline'>
											Create a route to it
										</Link>
									</>
								)}
							</span>
						)}
					</div>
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
									description: "Name, strategy and give up after",
									icon: <IconPencil />,
									onAction: onEdit,
								},
								{
									id: "routing",
									label: "Routing rules",
									icon: <IconRoute />,
									onAction: () => onRouting(false),
									isDisabled: total === 0,
									description: total === 0 ? "Add a target first" : undefined,
								},
								...routes.map((route) => ({
									id: "move-" + route.id,
									label: `Point ${route.name} elsewhere`,
									description: "Choose another destination for this route",
									icon: <IconRoute />,
									href: routeHref(route) + "?change=destination",
								})),
								{
									id: "delete",
									label: "Delete destination…",
									icon: <IconTrash />,
									danger: true,
									onAction: onDelete,
									isDisabled: routes.length > 0,
									description: routes.length > 0 ? `Used by ${routes.map((route) => route.name).join(", ")}. Point ${routes.length === 1 ? "it" : "them"} elsewhere first.` : undefined,
								},
							]}
						/>
					</div>
				)}
			</Card.Header>

			{problem && <DestinationProblem projectId={projectId} destination={destination} problem={problem} receiving={receiving} canEdit={canEdit} onEditTarget={onEditTarget} onCrane={onCrane} />}

			<Card.Content className='min-w-0'>
				{total > 0 ? (
					<TargetList destination={destination} receiving={receiving} canEdit={canEdit} onEdit={onEditTarget} onCrane={onCrane} onRemove={onRemoveTarget} onToggle={onToggleTarget} onTest={onTestTarget} onCheck={onCheckTarget} onReorder={onReorder} />
				) : (
					<p className='text-muted flex flex-wrap items-center gap-x-2 gap-y-1 text-sm'>
						<span>No targets, so events to it wait.</span>
						{canEdit && (
							<Button size='sm' variant='secondary' onPress={onAddTarget}>
								<IconPlus size={16} aria-hidden='true' />
								Add target
							</Button>
						)}
					</p>
				)}
			</Card.Content>

			<Card.Footer className='border-separator flex flex-col items-stretch gap-3 border-t pt-4'>
				<RoutingOverview destination={destination} canEdit={canEdit} onEdit={onRouting} scriptRoutes={scriptRoutes} />
			</Card.Footer>
		</Card>
	);
}

type DestinationProblemProps = {
	projectId: string;
	destination: Destination;
	problem: Target;
	receiving: Target | undefined;
	canEdit: boolean;
	onEditTarget: (target: Target) => void;
	onCrane: (target: Target) => void;
};

/** One compact alert: which target fails, what that means for events, the last answer, and the fix. */
function DestinationProblem({ projectId, destination, problem, receiving, canEdit, onEditTarget, onCrane }: DestinationProblemProps) {
	const lastAnswer = problem.kind === "http" ? (problem.health.lastStatus ? `Last check: HTTP ${problem.health.lastStatus}.` : problem.health.lastError ? "Last check: no answer." : undefined) : undefined;
	const fix = !canEdit ? undefined : problem.kind === "crane" ? { label: "Reconnect", onPress: () => onCrane(problem) } : { label: "Edit target", onPress: () => onEditTarget(problem) };

	return <ProblemAlert status={receiving || destination.mode === "broadcast" ? "warning" : "danger"} title={problemSentence(destination, problem, receiving)} cause={lastAnswer} action={fix} secondary={{ label: "Failed events", href: "/projects/" + projectId + "/events?tab=attention&range=24h" }} />;
}

function problemSentence(destination: Destination, problem: Target, receiving: Target | undefined) {
	const state = resolveStatus(targetHealth(problem).domain, targetHealth(problem).status).label.toLowerCase();
	const wait = formatDuration(destination.maxWaitSeconds);

	if (destination.mode === "broadcast") return `${problem.name} is ${state}. Its copies are retried for up to ${wait}.`;
	if (receiving) return `${problem.name} is ${state}, so events go to ${receiving.name} until it ${problem.kind === "crane" ? "reconnects" : "recovers"}.`;

	return `${problem.name} is ${state} and no other target is healthy. New events wait up to ${wait}.`;
}

type TargetListProps = {
	destination: Destination;
	receiving: Target | undefined;
	canEdit: boolean;
	onEdit: (target: Target) => void;
	onCrane: (target: Target) => void;
	onRemove: (target: Target) => void;
	onToggle: (target: Target) => void;
	onTest: (target: Target) => void;
	onCheck: (target: Target) => void;
	onReorder: (ordered: Target[]) => void;
};

/** The targets in priority order: a reorderable table on wide screens, cards on phones (reorder from the menu). */
function TargetList({ destination, receiving, canEdit, onEdit, onCrane, onRemove, onToggle, onTest, onCheck, onReorder }: TargetListProps) {
	const targets = destination.targets;
	const canReorder = canEdit && targets.length > 1;

	const ordering = useTableReorder(targets, onReorder, destination.id, !canReorder);
	const craneNames = useContext(CraneNames);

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
		if (target.kind === "http") {
			items.push({
				id: "test",
				label: "Send test event",
				description: "Posts a sample event to this target only",
				icon: <IconSend />,
				onAction: () => onTest(target),
			});
			items.push({
				id: "check",
				label: "Check health now",
				icon: <IconHeartbeat />,
				onAction: () => onCheck(target),
			});
		}

		if (target.kind === "crane")
			items.push({
				id: "crane",
				label: target.crane?.credentialId ? "Open Crane" : "Connect to a Crane",
				description: target.crane?.credentialId ? (craneNames.get(target.crane.credentialId) ?? "Its token and start commands") : "Add it to one of your Cranes or start a new one",
				icon: <IconPlugConnected />,
				onAction: () => onCrane(target),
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
						label: "Turn off",
						description: "Stops receiving events",
						icon: <IconPlayerPause />,
						onAction: () => onToggle(target),
					}
				: {
						id: "resume",
						label: "Turn on",
						description: "Receives events again",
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

	/** The next step for a Crane target that isn't connected: Connect before the first connection, Reconnect after it dropped. */
	function reconnect(target: Target) {
		if (!canEdit || target.kind !== "crane" || !target.enabled) return null;
		const neverConnected = !target.crane?.credentialId || target.crane.state === "never_connected";
		if (!neverConnected && !hasProblem(target)) return null;

		return (
			<Button size='sm' variant='secondary' onPress={() => onCrane(target)} className='shrink-0'>
				{neverConnected ? "Connect" : "Reconnect"}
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
	const craneNames = useContext(CraneNames);

	const craneName = target.crane?.credentialId ? craneNames.get(target.crane.credentialId) : undefined;

	return (
		<span className='flex min-w-0 flex-col gap-0.5'>
			<span className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1'>
				<span className='max-w-full min-w-0 truncate font-medium'>{target.name}</span>
				<TestReceiverChip target={target} />
				{receiving && (
					<Chip size='sm' variant='soft' color='accent' className='shrink-0'>
						Receiving events
					</Chip>
				)}
			</span>
			<span className='text-muted flex min-w-0 items-center gap-1.5 text-xs'>
				{target.kind === "crane" ? <IconPlugConnected size={14} aria-hidden='true' className='shrink-0' /> : <IconWorld size={14} aria-hidden='true' className='shrink-0' />}
				{target.kind === "crane" ? (
					target.deliveryUrl ? (
						<>
							<span className='max-w-40 shrink-0 truncate'>{craneName ?? "Crane"} ·</span>
							<CopyableValue value={target.deliveryUrl} label='Local URL' tail={16} className='flex-1' />
						</>
					) : (
						<span className='truncate'>{craneName ?? "Crane"} · local URL set on its machine</span>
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
	const seen = target.crane ? target.crane.lastSeenAt : target.health.lastCheckedAt;

	return (
		<span className={inline ? "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" : "flex min-w-0 flex-col items-start gap-1"}>
			<StatusChip domain={health.domain} status={health.status} dot />
			{seen && (
				<span className='text-muted truncate text-xs'>
					{target.crane ? "Last seen " : "Last check "}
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

	// A target that is off answers nothing, so the cell stays empty.
	if (!target.enabled) return null;
	if (target.kind === "crane")
		return (
			<Tooltip>
				<Tooltip.Trigger className='text-muted text-sm'>n/a</Tooltip.Trigger>
				<Tooltip.Content>A Crane target reports health by its connection.</Tooltip.Content>
			</Tooltip>
		);

	return <span className='text-muted text-sm'>{target.health.lastError ? "No answer" : "None yet"}</span>;
}

function stateLabel(target: Target) {
	const health = targetHealth(target);

	return resolveStatus(health.domain, health.status).label.toLowerCase();
}
