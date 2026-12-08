"use client";

import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Card, Chip } from "@heroui/react";
import { IconDeviceFloppy, IconFileImport, IconPlus, IconRocket } from "@tabler/icons-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { CompilationDiagnostic } from "@contracts/compilation";
import type { Permission } from "@contracts/permissions";
import type { ProjectSummary } from "@types";
import { EventBrowser } from "@components/event-browser";
import { SecretBindings, type SecretBindingsHandle } from "@components/secret-bindings";
import { useUnsavedChanges } from "@components/unsaved-changes";
import { Page } from "@components/ui/page-header";
import { ErrorState, LoadingState, NoAccessState, NotFoundState } from "@components/ui/page-state";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { pluralize } from "@lib/format";
import { formatScript, formatScriptForDisplay, scriptDocument } from "@lib/script-document";
import { RestrictedSection } from "./_sections/restricted-section";
import { RouteOverview } from "./_sections/route-overview";
import { RoutePlayground } from "./_sections/route-playground";
import { RoutePublications } from "./_sections/route-publications";
import { RouteScripts } from "./_sections/route-scripts";
import { RouteScriptTest, defaultSampleRequest, type SampleRequest } from "./_sections/route-script-test";
import { draftChanges, stages, type Draft, type Drafts, type Publication, type PublishedSource, type Route, type RouteWorkspace, type Stage } from "./_sections/route-types";

const sections = ["overview", "events", "playground", "code", "middleware", "test", "secrets", "history"] as const;

type Section = (typeof sections)[number];

type Loaded = {
	route: Route;
	projectName: string | null;
	code: {
		display: Drafts;
		source: Drafts;
		history: Publication[];
		current: PublishedSource | null;
	} | null;
};

function isConflict(cause: unknown) {
	return cause instanceof ApiFailure && cause.code === "version_conflict";
}

function message(cause: unknown, fallback: string) {
	return cause instanceof Error ? cause.message : fallback;
}

export default function RoutePage({ params }: { params: Promise<{ projectId: string; endpointId: string }> }) {
	const { projectId, endpointId } = use(params);

	const requested = useSearchParams().get("section") ?? "overview";
	const section = (sections as readonly string[]).includes(requested) ? (requested as Section) : null;

	const [route, setRouteState] = useState<Route | null>(null);
	const [projectName, setProjectName] = useState<string | null>(null);
	const [drafts, setDraftsValue] = useState<Drafts | null>(null);
	const [savedDrafts, setSavedDrafts] = useState<Drafts | null>(null);
	const [savedSource, setSavedSource] = useState<Drafts | null>(null);
	const [history, setHistory] = useState<Publication[]>([]);
	const [current, setCurrent] = useState<PublishedSource | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<{ message: string; status?: number } | null>(null);
	const [busy, setBusy] = useState(false);
	const [diagnostics, setDiagnostics] = useState<CompilationDiagnostic[]>([]);
	const [testDirty, setTestDirty] = useState(false);
	const [request, setRequest] = useState<SampleRequest>(defaultSampleRequest);

	const routeRef = useRef<Route | null>(null);
	const draftsRef = useRef<Drafts | null>(null);

	/** Every draft change goes through here so the ref always holds what the editor shows. */
	const setDraftsState = useCallback((update: Drafts | null | ((previous: Drafts | null) => Drafts | null)) => {
		const next = typeof update === "function" ? update(draftsRef.current) : update;
		draftsRef.current = next;
		setDraftsValue(next);
	}, []);

	useEffect(() => {
		routeRef.current = route;
	}, [route]);

	const draftsDirty = Boolean(drafts && savedDrafts && JSON.stringify(drafts) !== JSON.stringify(savedDrafts));

	const { dialog: unsavedDialog, confirmDiscard } = useUnsavedChanges(testDirty || draftsDirty);

	const fetchData = useCallback(async (): Promise<Loaded> => {
		const [next, project] = await Promise.all([api<Route>("/endpoints/" + endpointId), api<ProjectSummary>("/projects/" + projectId).catch(() => null)]);
		if (next.projectId !== projectId) throw new ApiFailure("not_found", 404, "This route belongs to another project.");
		if (!next.permissions.includes("code.read") || next.forwardGroupId) return { route: next, projectName: project?.name ?? null, code: null };

		const [ingress, processing, publications] = await Promise.all([api<Draft>("/endpoints/" + endpointId + "/drafts/ingress"), api<Draft>("/endpoints/" + endpointId + "/drafts/processing"), api<Publication[]>("/endpoints/" + endpointId + "/publications")]);
		const active = next.activePublicationId ? await api<PublishedSource>("/endpoints/" + endpointId + "/publications?id=" + next.activePublicationId).catch(() => null) : null;

		const display: Drafts = {
			ingress: { ...ingress, body: await formatScriptForDisplay(ingress.body) },
			processing: { ...processing, body: await formatScriptForDisplay(scriptDocument(processing.body, "processing", processing.shared_bindings)) },
		};

		return {
			route: next,
			projectName: project?.name ?? null,
			code: {
				display,
				source: { ingress, processing },
				history: publications,
				current: active,
			},
		};
	}, [endpointId, projectId]);

	const receive = useCallback(
		(data: Loaded) => {
			setRouteState(data.route);
			setProjectName(data.projectName);
			setDraftsState(data.code?.display ?? null);
			setSavedDrafts(data.code?.display ?? null);
			setSavedSource(data.code?.source ?? null);
			setHistory(data.code?.history ?? []);
			setCurrent(data.code?.current ?? null);
			setLoadError(null);
			setLoading(false);
		},
		[setDraftsState],
	);

	const loadFailed = useCallback((cause: unknown) => {
		setLoadError({ message: message(cause, "Route unavailable"), status: cause instanceof ApiFailure ? cause.status : undefined });
		setLoading(false);
	}, []);

	const reload = useCallback(async () => {
		try {
			receive(await fetchData());
		} catch (cause) {
			loadFailed(cause);
		}
	}, [fetchData, receive, loadFailed]);

	useEffect(() => {
		let active = true;

		fetchData().then(
			(data) => {
				if (active) receive(data);
			},
			(cause) => {
				if (active) loadFailed(cause);
			},
		);

		return () => {
			active = false;
		};
	}, [fetchData, receive, loadFailed]);

	const changes = useMemo(() => (savedSource && route && !route.forwardGroupId ? draftChanges(savedSource, current) : null), [savedSource, current, route]);

	const setDrafts = useCallback((update: (previous: Drafts) => Drafts) => setDraftsState((previous) => (previous ? update(previous) : previous)), [setDraftsState]);

	const setRoute = useCallback((update: (previous: Route) => Route) => setRouteState((previous) => (previous ? update(previous) : previous)), []);

	const updateRequest = useCallback((update: Partial<SampleRequest>) => setRequest((previous) => ({ ...previous, ...update })), []);

	function failed(title: string, cause: unknown, retry?: () => void) {
		setDiagnostics(cause instanceof ApiFailure ? (cause.diagnostics ?? []) : []);
		notify.failed(title, { description: message(cause, "Try again in a moment."), retry });
	}

	async function saveStages(slots: Stage[]) {
		if (!drafts) return null;
		let saved: Drafts = { ...drafts };

		for (const slot of slots) {
			const sent = draftsRef.current?.[slot] ?? drafts[slot];
			const formatted = await formatScript(sent.body, slot === "ingress" ? undefined : slot, sent.shared_bindings);
			const value = await api<Draft>("/endpoints/" + endpointId + "/drafts/" + slot, { method: "PATCH", version: sent.version, json: { body: formatted, sharedBindings: sent.shared_bindings, secretBindings: sent.secret_bindings } });
			saved = { ...saved, [slot]: value };
			// Keystrokes typed while the save was in flight stay; only the stored version moves on.
			setDraftsState((previous) => {
				if (!previous) return previous;
				const live = previous[slot];
				const edited = live.body !== sent.body || JSON.stringify(live.shared_bindings) !== JSON.stringify(sent.shared_bindings) || JSON.stringify(live.secret_bindings) !== JSON.stringify(sent.secret_bindings);

				return { ...previous, [slot]: edited ? { ...live, version: value.version } : value };
			});
			setSavedDrafts((previous) => (previous ? { ...previous, [slot]: value } : previous));
			setSavedSource((previous) => (previous ? { ...previous, [slot]: value } : previous));
		}

		return saved;
	}

	/** After a version conflict: take the latest stored versions but keep what the editor shows, so the next save is the user's choice. */
	async function rebase() {
		try {
			const latest = await Promise.all(stages.map((slot) => api<Draft>("/endpoints/" + endpointId + "/drafts/" + slot)));
			stages.forEach((slot, index) => {
				const version = latest[index].version;

				const move = (previous: Drafts | null) => (previous ? { ...previous, [slot]: { ...previous[slot], version } } : previous);

				setDraftsState(move);
				setSavedDrafts(move);
				setSavedSource(move);
			});
		} catch {
			// The failure toast already tells the user to reload.
		}
	}

	async function save(allStages = false, stage: Stage = "ingress") {
		if (!drafts) return;
		setBusy(true);
		setDiagnostics([]);
		try {
			await saveStages(allStages ? stages : [stage]);
		} catch (cause) {
			if (isConflict(cause)) {
				await rebase();
				failed("Couldn't save the draft", cause);
			} else failed("Couldn't save the draft", cause, () => void save(allStages, stage));
		} finally {
			setBusy(false);
		}
	}

	async function publish() {
		if (!drafts || !route) return;
		setBusy(true);
		setDiagnostics([]);
		try {
			const saved = await saveStages(stages);
			if (!saved) return;
			const result = await api<{ id: string; version: number }>("/endpoints/" + endpointId + "/publications", { method: "POST", json: { expectedVersion: route.version, draftVersions: { ingress: saved.ingress.version, processing: saved.processing.version } } });
			setRouteState((previous) => (previous ? { ...previous, version: result.version, activePublicationId: result.id } : previous));
			let published: Publication | undefined;
			try {
				const [publications, active] = await Promise.all([api<Publication[]>("/endpoints/" + endpointId + "/publications"), api<PublishedSource>("/endpoints/" + endpointId + "/publications?id=" + result.id).catch(() => null)]);
				setHistory(publications);
				setCurrent(active);
				published = publications.find((publication) => publication.id === result.id);
			} catch {
				// The publication is live; the history refreshes on the next load.
			}

			notify.done(published ? `Published v${published.version_number}` : "Published", { description: "New events use this version. Events already received keep theirs." });
		} catch (cause) {
			if (isConflict(cause)) await rebase();
			failed("Couldn't publish", cause);
		} finally {
			setBusy(false);
		}
	}

	async function toggleDelivery() {
		const latest = routeRef.current;
		if (!latest) return;
		setBusy(true);
		try {
			const result = await api<{ paused: boolean; version: number }>("/endpoints/" + endpointId + (latest.paused ? "/resume" : "/pause"), { method: "POST", version: latest.version, json: {} });
			setRouteState((previous) => (previous ? { ...previous, ...result } : previous));
			notify.done(result.paused ? "Delivery paused" : "Delivery resumed", {
				description: result.paused ? "Requests are still received and delivered once you resume." : "Waiting events are delivered again.",
				undo: () => void toggleDelivery(),
			});
		} catch (cause) {
			failed(latest.paused ? "Couldn't resume delivery" : "Couldn't pause delivery", cause, () => void toggleDelivery());
		} finally {
			setBusy(false);
		}
	}

	if (loading) return <LoadingState label='Loading route…' size='page' />;

	if (!route) {
		if (loadError?.status === 404) return <NotFoundState title='Route not found' backHref={"/projects/" + projectId} backLabel='Back to project' />;
		if (loadError?.status === 403) return <NoAccessState title="You don't have access to this route" description='Ask a project owner or admin to add you to this project.' />;

		return <ErrorState size='page' title="Couldn't load this route" description={loadError?.message} onRetry={() => void reload()} />;
	}

	const can = (permission: Permission) => route.permissions.includes(permission);

	const workspace: RouteWorkspace = {
		projectId,
		endpointId,
		projectName,
		route,
		drafts,
		savedDrafts,
		savedSource,
		history,
		current,
		changes,
		dirty: draftsDirty,
		busy,
		diagnostics,
		can,
		setDrafts,
		save,
		publish,
		reload,
		setRoute,
		setHistory,
	};

	if (!section)
		return (
			<Page title={route.name}>
				<NotFoundState title='This page of the route doesn’t exist' backHref={"/projects/" + projectId + "/routes/" + endpointId} backLabel='Open route overview' />
			</Page>
		);

	if (section === "events")
		return (
			<>
				{unsavedDialog}
				<EventBrowser projectId={projectId} endpointId={endpointId} embedded />
			</>
		);

	return (
		<>
			{unsavedDialog}
			{section === "overview" && <RouteOverview workspace={workspace} onToggleDelivery={() => void toggleDelivery()} />}
			{(section === "code" || section === "middleware") && <RouteScripts workspace={workspace} initialTab={section === "middleware" ? "middleware" : "ingress"} />}
			{section === "playground" && <RoutePlayground workspace={workspace} request={request} onRequestChange={updateRequest} />}
			{section === "test" && <RouteScriptTest workspace={workspace} request={request} onRequestChange={updateRequest} onDirtyChange={setTestDirty} confirmDiscard={confirmDiscard} />}
			{section === "history" && <RoutePublications workspace={workspace} />}
			{section === "secrets" && <RouteSecrets workspace={workspace} />}
		</>
	);
}

function RouteSecrets({ workspace }: { workspace: RouteWorkspace }) {
	const { route, drafts, can, changes, dirty, busy } = workspace;

	const secrets = useRef<SecretBindingsHandle>(null);

	const description = (
		<>
			Values this route&apos;s scripts read as <code className='font-mono text-xs'>ctx.secrets.NAME</code>. A value can&apos;t be shown again after it&apos;s saved.
		</>
	);

	if (route.forwardGroupId)
		return (
			<Page title='Secrets' description={description}>
				<Card>
					<Card.Content className='flex flex-col items-start gap-2 py-6'>
						<p className='font-medium'>This route has no scripts to read secrets</p>
						<p className='text-muted text-sm'>It forwards every request as received to {route.forwardGroupName ?? "its target group"}.</p>
					</Card.Content>
				</Card>
			</Page>
		);

	if (!drafts || !(can("secrets.use") || can("secrets.manage")))
		return (
			<Page title='Secrets' description={description}>
				<RestrictedSection title="You can't see this route's secrets" permission={drafts ? "Use secrets" : "Read code"} scopeName={workspace.projectName} />
			</Page>
		);

	const editable = can("code.edit");
	const unpublished = changes?.secrets.length ?? 0;
	const boundCount = new Set([...Object.keys(drafts.ingress.secret_bindings), ...Object.keys(drafts.processing.secret_bindings)]).size;
	const locked = !editable || busy;

	return (
		<Page
			title='Secrets'
			description={description}
			meta={
				dirty ? (
					<Chip size='sm' variant='soft' color='warning'>
						Unsaved changes
					</Chip>
				) : route.activePublicationId && unpublished > 0 ? (
					<Chip size='sm' variant='soft' color='warning'>
						Draft · {pluralize(unpublished, "change")}
					</Chip>
				) : undefined
			}
			actions={
				can("secrets.manage") &&
				boundCount > 0 && (
					<>
						<Button variant='secondary' isDisabled={locked} onPress={() => secrets.current?.openImport()}>
							<IconFileImport size={18} aria-hidden='true' />
							Import .env
						</Button>
						<Button isDisabled={locked} onPress={() => secrets.current?.openCreate()}>
							<IconPlus size={18} aria-hidden='true' />
							New secret
						</Button>
					</>
				)
			}
		>
			<SecretBindings
				ref={secrets}
				draftKeys={route.activePublicationId ? changes?.secrets : undefined}
				projectId={workspace.projectId}
				bindings={drafts.ingress.secret_bindings}
				onChange={(bindings) => workspace.setDrafts((previous) => ({ ...previous, ingress: { ...previous.ingress, secret_bindings: bindings } }))}
				availability={{
					bindings: { ingress: drafts.ingress.secret_bindings, processing: drafts.processing.secret_bindings },
					onChange: (bindings) => workspace.setDrafts((previous) => ({ ingress: { ...previous.ingress, secret_bindings: bindings.ingress }, processing: { ...previous.processing, secret_bindings: bindings.processing } })),
				}}
				canUse={can("secrets.use")}
				canManage={can("secrets.manage")}
				disabled={!editable || busy}
				footer={
					editable && (
						<div className='border-border flex min-w-0 flex-wrap items-center justify-between gap-3 border-t pt-3'>
							<span className='text-muted min-w-0 flex-1 truncate text-sm'>{dirty ? "Unsaved changes" : unpublished > 0 && route.activePublicationId ? `${pluralize(unpublished, "unpublished change")} · ${changes?.secrets.join(", ")}` : "Draft saved"}</span>
							{dirty ? (
								<Button size='sm' variant='secondary' isPending={busy} isDisabled={busy} onPress={() => void workspace.save(true)}>
									<IconDeviceFloppy size={16} aria-hidden='true' />
									Save draft
								</Button>
							) : (
								unpublished > 0 &&
								can("code.publish") && (
									<Link href='?section=history' className='button button--sm button--secondary'>
										<IconRocket size={16} aria-hidden='true' />
										Review and publish
									</Link>
								)
							)}
						</div>
					)
				}
			/>
		</Page>
	);
}
