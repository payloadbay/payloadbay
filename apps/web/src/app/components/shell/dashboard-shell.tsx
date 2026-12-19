"use client";

import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { useState, useEffect, useMemo, useCallback, type ReactNode } from "react";
import { RouterProvider } from "react-aria-components";
import { IconCopy, IconLogout, IconPlus } from "@tabler/icons-react";
import { DashboardLayout } from "@components/ui/dashboard-layout";
import { CommandSearch, type CommandItem } from "@components/ui/command-search";
import { useNavigationSearch } from "@components/ui/use-navigation-search";
import { useSingleKeyShortcut } from "@components/ui/use-shortcuts";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { NotFoundState } from "@components/ui/page-state";
import { OrganizationScopeContext, useDashboard } from "./dashboard-context";
import { buildNavigationModel, routeIdFromPath, scopeIcons } from "./navigation-model";
import { ShellNavigation } from "./sidebar-nav";
import { ScopeCaption } from "./shell-breadcrumbs";
import { ShellHeader } from "./shell-header";
import { ShellActionsProvider } from "./shell-actions";
import { useSignOut } from "./account-menu";
import { OPEN_SHORTCUTS_EVENT, ShortcutHelp } from "./shortcut-help";

const ORGANIZATION_KEY = "payloadbay:organization";
const RECENT_PROJECTS_KEY = "payloadbay:recent-projects";
const RECENT_SEARCH_KEY = "payloadbay:recent-search";

/** A small per-browser list (recent places, last organization). Storage failures only lose the memory. */
function storedList(key: string): string[] {
	try {
		const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");

		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
	} catch {
		return [];
	}
}

/** The workspace of the most recently opened project, among the given ones. */
export function rememberedWorkspaceId(projects: { id: string; workspace_id: string }[]): string | undefined {
	if (typeof window === "undefined") return undefined;
	const recent = storedList(RECENT_PROJECTS_KEY)
		.map((id) => projects.find((project) => project.id === id))
		.find(Boolean);

	return recent?.workspace_id;
}

function useStoredList(key: string) {
	const [value, setValue] = useState<string[]>(() => {
		try {
			const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");

			return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
		} catch {
			return [];
		}
	});

	const push = useCallback(
		(id: string, limit = 8) =>
			setValue((current) => {
				if (current[0] === id) return current;
				const next = [id, ...current.filter((item) => item !== id)].slice(0, limit);
				try {
					window.localStorage.setItem(key, JSON.stringify(next));
				} catch {
					// Private mode or a full quota: keep the list for this session only.
				}

				return next;
			}),
		[key],
	);

	return [value, push] as const;
}

/** Keeps the visual viewport size available to CSS so mobile browser chrome cannot hide controls. */
function useVisualViewportVariables() {
	useEffect(() => {
		const viewport = window.visualViewport;
		if (!viewport) return;

		const update = () => {
			document.documentElement.style.setProperty("--dashboard-viewport-height", viewport.height + "px");
			document.documentElement.style.setProperty("--dashboard-viewport-top", viewport.offsetTop + "px");
		};

		update();
		viewport.addEventListener("resize", update);
		viewport.addEventListener("scroll", update);

		return () => {
			viewport.removeEventListener("resize", update);
			viewport.removeEventListener("scroll", update);
			document.documentElement.style.removeProperty("--dashboard-viewport-height");
			document.documentElement.style.removeProperty("--dashboard-viewport-top");
		};
	}, []);
}

/** The name of the ingress route in the URL, for the scope bar and the sidebar's scope card. */
function useRouteName(routeId: string | undefined, fail: (cause: unknown) => void) {
	const [metadata, setMetadata] = useState<{ id: string; name: string } | null>(null);

	useEffect(() => {
		if (!routeId) return;
		let active = true;
		api<{ id: string; name: string }>("/endpoints/" + routeId)
			.then((value) => {
				if (active) setMetadata(value);
			})
			.catch(fail);

		return () => {
			active = false;
		};
	}, [routeId, fail]);

	return metadata;
}

/** Routes of the project in view, for Ctrl K. Loaded when search opens. */
function useProjectRoutes(projectId: string | undefined, enabled: boolean) {
	const [routes, setRoutes] = useState<{ projectId: string; items: Array<{ id: string; name: string }> } | null>(null);

	useEffect(() => {
		if (!enabled || !projectId || routes?.projectId === projectId) return;
		let active = true;
		api<Array<{ id: string; name: string }>>("/projects/" + projectId + "/endpoints").then(
			(items) => {
				if (active) setRoutes({ projectId, items });
			},
			() => {
				if (active) setRoutes({ projectId, items: [] });
			},
		);

		return () => {
			active = false;
		};
	}, [projectId, enabled, routes?.projectId]);

	return routes && routes.projectId === projectId ? routes.items : [];
}

/**
 * The single signed-in frame: scope bar, scope sidebar, command search and the page column. Every page
 * under the dashboard route group renders inside it.
 */
export function DashboardShell({ children, preview = false }: { children: ReactNode; preview?: boolean }) {
	const router = useRouter();

	const pathname = usePathname();
	const search = useSearchParams();

	const state = useDashboard();
	const { searchOpen, navigationOpen, onSearchOpenChange: setSearchOpen, onNavigationOpenChange, onNavigationClosed } = useNavigationSearch();

	const [organizationMemory, rememberOrganization] = useStoredList(ORGANIZATION_KEY);
	const [recentProjectIds, rememberProject] = useStoredList(RECENT_PROJECTS_KEY);
	const [recentSearch, rememberSearch] = useStoredList(RECENT_SEARCH_KEY);

	const [widened, setWidened] = useState(false);

	const [helpOpen, setHelpOpen] = useState(false);

	const signOut = useSignOut();

	const rawRouteId = routeIdFromPath(pathname);

	const routeMetadata = useRouteName(rawRouteId, state.fail);

	useVisualViewportVariables();

	useEffect(() => {
		const openSearch = () => setSearchOpen(true);

		document.addEventListener("payloadbay:open-search", openSearch);

		return () => document.removeEventListener("payloadbay:open-search", openSearch);
	}, [setSearchOpen]);

	useEffect(() => {
		const openHelp = () => setHelpOpen(true);

		document.addEventListener(OPEN_SHORTCUTS_EVENT, openHelp);

		return () => document.removeEventListener(OPEN_SHORTCUTS_EVENT, openHelp);
	}, []);

	useSingleKeyShortcut(["?"], (_key, event) => {
		event.preventDefault();
		setHelpOpen(true);
	});

	const model = buildNavigationModel({
		data: state,
		pathname,
		search,
		routeName: routeMetadata && routeMetadata.id === rawRouteId ? routeMetadata.name : undefined,
		preferredOrganizationId: organizationMemory[0],
	});

	const organizationId = model.organizationScope?.id;
	const projectId = model.currentProject?.id;

	useEffect(() => {
		if (organizationId) rememberOrganization(organizationId, 1);
	}, [organizationId, rememberOrganization]);

	useEffect(() => {
		if (projectId) rememberProject(projectId);
	}, [projectId, rememberProject]);

	const routes = useProjectRoutes(projectId, searchOpen);

	// The search tag is the project, workspace or organization in view; Backspace widens to everything.
	const tag = model.currentProject ? { kind: "project" as const, id: model.currentProject.id, label: model.currentProject.name } : model.currentWorkspace ? { kind: "workspace" as const, id: model.currentWorkspace.id, label: model.currentWorkspace.name } : model.currentOrganization && model.kind === "organization" ? { kind: "organization" as const, id: model.currentOrganization.id, label: model.currentOrganization.name } : null;
	const scope = widened ? null : tag;
	const ScopeIcon = tag ? scopeIcons[tag.kind] : null;

	const commandItems = useMemo<CommandItem[]>(() => {
		const RouteIcon = scopeIcons.route;

		const inScope = (scopeIds: string[]) => (scope ? scopeIds.includes(scope.id) : true) || (scopeIds[0] === model.kind && (model.kind === "instance" || model.kind === "account"));

		const organizationId = model.currentOrganization?.id;

		const inWideScope = (scopeIds: string[]) => !organizationId || scopeIds.includes(organizationId) || scopeIds[0] === "instance" || scopeIds[0] === "account";

		return [
			...routes.map((route) => ({
				id: "r-" + route.id,
				label: route.name,
				icon: <RouteIcon />,
				context: "Route · " + (model.currentProject?.name ?? "Project"),
				kind: "place" as const,
				inScope: true,
			})),
			...model.searchLinks.map((link) => {
				const here = inScope(link.scopeIds);

				// Pages of other places lead with the place ("Shop webhooks › Destinations"), so equal page names stay apart.
				return {
					id: link.id,
					label: link.kind === "page" && !here ? link.context + " › " + link.label : link.label,
					icon: <link.icon />,
					context: link.kind === "page" ? (here ? "Page · " + link.context : "Page") : link.context,
					kind: link.kind,
					inScope: here,
					inWideScope: inWideScope(link.scopeIds),
				};
			}),
			{
				id: "action-copy-link",
				label: "Copy link to this page",
				icon: <IconCopy />,
				kind: "action" as const,
				keywords: ["share", "url"],
				inScope: true,
			},
			// Create actions of the project in view open the same dialogs as its buttons.
			...(model.currentProject?.permissions.includes("endpoints.configure")
				? [
						{
							id: "action-new-route",
							label: "New route",
							icon: <IconPlus />,
							kind: "action" as const,
							keywords: ["create", "add", "endpoint"],
							inScope: true,
						},
					]
				: []),
			...(model.currentProject?.permissions.includes("destinations.configure")
				? [
						{
							id: "action-new-destination",
							label: "New destination",
							icon: <IconPlus />,
							kind: "action" as const,
							keywords: ["create", "add", "target"],
							inScope: true,
						},
					]
				: []),
			// Sign out is no scope action: it is found by typing, never one keystroke away in the empty palette.
			{
				id: "action-sign-out",
				label: "Sign out",
				icon: <IconLogout />,
				kind: "action" as const,
				keywords: ["log out", "logout"],
				inScope: false,
			},
		];
	}, [routes, model.searchLinks, model.currentProject?.name, model.currentProject?.permissions, model.currentOrganization?.id, model.kind, scope]);

	function navigate(href: string) {
		setSearchOpen(false);
		if (!window.dispatchEvent(new CustomEvent("payloadbay:before-navigate", { detail: { href }, cancelable: true }))) return;
		onNavigationOpenChange(false);
		router.push(href);
	}

	function runCommand(id: string) {
		rememberSearch(id, 5);
		if (id === "action-copy-link") {
			navigator.clipboard.writeText(window.location.href).then(
				() => notify.done("Link copied"),
				() => notify.failed("Couldn't copy the link"),
			);

			return;
		}

		if ((id === "action-new-route" || id === "action-new-destination") && model.currentProject) {
			navigate("/projects/" + model.currentProject.id + (id === "action-new-route" ? "?new=route" : "?new=destination"));

			return;
		}

		if (id === "action-sign-out") {
			void signOut();

			return;
		}

		const route = id.startsWith("r-") && projectId ? "/projects/" + projectId + "/routes/" + id.slice(2) + "?section=overview" : undefined;
		const link = model.searchLinks.find((entry) => entry.id === id);
		const href = route ?? link?.href;
		if (href) navigate(href);
	}

	// With no results, Ctrl K offers the event log of the project in view (or of every project) with the query.
	const projectEvents = model.currentProject?.permissions.includes("metadata.read") ? model.currentProject : undefined;
	const eventSearch =
		model.kind === "instance" || model.kind === "account"
			? undefined
			: {
					context: "Opens Events" + (projectEvents ? " in " + projectEvents.name : ""),
					onSearch: (query: string) => navigate((projectEvents ? "/projects/" + projectEvents.id + "/events" : "/events") + "?q=" + encodeURIComponent(query)),
				};

	// The flow editor fills the window below the header and moves its own canvas; every other page scrolls.
	const fullPage = model.kind === "route" && model.routeSection === "flow";

	const scopeBar = {
		// In the flow editor the route is the last crumb: its actions sit in the same bar, so "Flow" would only repeat the sidebar.
		model: fullPage ? { ...model, pageLabel: undefined, pageParent: undefined } : model,
		data: state,
		recentProjectIds,
		onNavigate: navigate,
	};

	return (
		<RouterProvider navigate={navigate}>
			<ShellActionsProvider>
				<DashboardLayout
					pageScroll
					className={fullPage ? "h-[var(--dashboard-viewport-height,100dvh)] min-h-0 overflow-hidden" : undefined}
					brand='Payload Bay'
					navigationLabel='Dashboard navigation'
					width={248}
					mobileWidth='min(320px, 86vw)'
					background='var(--background)'
					open={navigationOpen}
					onOpenChange={onNavigationOpenChange}
					onClosed={onNavigationClosed}
					navigation={(collapsed, placement) => <ShellNavigation model={model} data={state} collapsed={collapsed} placement={placement} recentProjectIds={recentProjectIds} onNavigate={navigate} />}
					header={(toggleNavigation, navigationExpanded) => (
						<ShellHeader
							{...scopeBar}
							me={state.me}
							preview={preview}
							navigationExpanded={navigationExpanded}
							onToggleNavigation={toggleNavigation}
							onSearch={() => {
								setWidened(false);
								setSearchOpen(true);
							}}
						/>
					)}
				>
					<main className={fullPage ? "h-full min-h-0 min-w-0" : "mx-auto w-full max-w-6xl min-w-0 px-4 py-5 sm:px-6 lg:px-8 lg:py-7"}>
						{!fullPage && <ScopeCaption model={model} onNavigate={navigate} />}
						<OrganizationScopeContext.Provider value={model.organizationScope ?? null}>{model.organizationUnavailable ? <NotFoundState title='Organization not found' description='It may have been archived, or you no longer have access.' backHref='/' backLabel='Go to overview' /> : children}</OrganizationScopeContext.Provider>
					</main>
				</DashboardLayout>
			</ShellActionsProvider>
			<CommandSearch
				open={searchOpen}
				onOpenChange={(open) => {
					if (open) setWidened(false);
					setSearchOpen(open);
				}}
				hideLauncher
				items={commandItems}
				scope={scope && ScopeIcon ? { label: scope.label, icon: <ScopeIcon size={14} aria-hidden='true' /> } : null}
				onClearScope={() => setWidened(true)}
				wideLabel={tag && tag.kind !== "organization" ? model.currentOrganization?.name : undefined}
				recentIds={recentSearch}
				eventSearch={eventSearch}
				onAction={runCommand}
			/>
			<ShortcutHelp open={helpOpen} onOpenChange={setHelpOpen} />
		</RouterProvider>
	);
}
