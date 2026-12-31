import { IconActivity, IconArrowsExchange, IconBellBolt, IconBellCog, IconBuildingCommunity, IconClipboardList, IconClockCog, IconCode, IconCreditCard, IconFingerprint, IconFolder, IconFolderShare, IconFolders, IconGauge, IconKey, IconLayoutDashboard, IconLockPassword, IconPlayerPlay, IconPlugConnected, IconRoute, IconServer2, IconServerCog, IconShieldCheck, IconSitemap, IconStack2, IconUserCircle, IconUsers } from "@tabler/icons-react";
import type { Permission } from "@contracts/permissions";
import type { MeProfile, OrganizationSummary, WorkspaceSummary, ProjectSummary } from "@types";
import { extraPageLabel } from "./route-labels";

export type NavigationIcon = typeof IconLayoutDashboard;

/** The levels of the hierarchy, plus the two places outside it (instance administration and the account). */
export type ScopeKind = "instance" | "organization" | "shared" | "workspace" | "project" | "route" | "account";

/** One icon per scope kind, reused by the scope bar, the scope header card, the switcher and search. */
export const scopeIcons: Record<ScopeKind, NavigationIcon> = {
	instance: IconServer2,
	organization: IconBuildingCommunity,
	shared: IconFolderShare,
	workspace: IconStack2,
	project: IconFolder,
	route: IconRoute,
	account: IconUserCircle,
};

export const scopeNames: Record<ScopeKind, string> = {
	instance: "Instance",
	organization: "Organization",
	shared: "Access",
	workspace: "Workspace",
	project: "Project",
	route: "Route",
	account: "Account",
};

export type NavigationLink = {
	id: string;
	href: string;
	label: string;
	icon: NavigationIcon;
	visible: boolean;
	/** Extra paths that also mark this item as the current page. */
	matches?: string[];
	/** Also current for every path below `href`. */
	prefix?: boolean;
};

export type NavigationGroup = { id: "primary" | "build" | "configure" | "access" | "administration" | "account"; label: string; items: NavigationLink[] };

/** One segment of the scope bar: the name navigates to the scope, the selector opens the switcher. */
export type ScopeSegment = {
	kind: ScopeKind;
	id?: string;
	label: string;
	href: string;
};

export type DashboardData = {
	me: MeProfile;
	organizations: OrganizationSummary[];
	workspaces: WorkspaceSummary[];
	projects: ProjectSummary[];
};

/**
 * What Overview, Projects, Workspaces and Events show: one organization and the workspaces and projects in it. Someone invited
 * to single workspaces or projects can't see their organization itself; those places form a scope without `organization`.
 */
export type OrganizationScope = {
	id: string;
	name: string;
	organization?: OrganizationSummary;
	workspaces: WorkspaceSummary[];
	projects: ProjectSummary[];
};

/** Every organization the person can work in: the ones they can open, then the ones they only reach in part. */
export function organizationScopes({ organizations, workspaces, projects }: Pick<DashboardData, "organizations" | "workspaces" | "projects">): OrganizationScope[] {
	const contents = (id: string) => ({ workspaces: workspaces.filter((item) => item.organization_id === id), projects: projects.filter((item) => item.organization_id === id) });

	const known = new Set(organizations.map((item) => item.id));
	const partial = [...new Set([...workspaces, ...projects].map((item) => item.organization_id))].filter((id) => !known.has(id)).map((id) => ({ id, ...contents(id) }));

	return [
		...organizations.map((organization) => ({
			id: organization.id,
			name: organization.name,
			organization,
			...contents(organization.id),
		})),
		// The organization's name isn't shared with these people, so several are told apart by what is inside.
		...partial.map((scope) => ({ ...scope, name: partial.length === 1 ? "Shared with you" : "Shared with you: " + (scope.workspaces[0] ?? scope.projects[0]).name })),
	];
}

/** Without a last visited organization, start where most projects are; the API's order settles a tie. */
function busiestScope(scopes: OrganizationScope[]) {
	return scopes.reduce<OrganizationScope | undefined>((best, scope) => (!best || scope.projects.length > best.projects.length || (scope.projects.length === best.projects.length && scope.workspaces.length > best.workspaces.length) ? scope : best), undefined);
}

/** Pages that show one organization without naming it in their path; `?organization=` links to a certain one. */
const organizationPages = ["/", "/projects", "/workspaces", "/events"];

type SearchParamsReader = { get(name: string): string | null };

export type NavigationInput = {
	data: DashboardData;
	pathname: string;
	search: SearchParamsReader;
	routeName?: string;
	/** The organization pages outside the hierarchy (Overview, Projects, Events) belong to; defaults to the one with most projects. */
	preferredOrganizationId?: string | null;
};

/** Everything the sidebar, scope bar and search derive from the current URL and the signed-in data. */
export type NavigationModel = ReturnType<typeof buildNavigationModel>;

/** A searchable destination: a place (organization, workspace, project, route) or a page inside one. */
export type SearchLink = {
	id: string;
	href: string;
	label: string;
	icon: NavigationIcon;
	kind: "place" | "page";
	context: string;
	scopeIds: string[];
};

/** Route-scoped identifiers are parsed once so the shell and the route-name lookup agree. */
export function routeIdFromPath(pathname: string) {
	return pathname.match(/^\/projects\/[^/]+\/routes\/([^/]+)/)?.[1] ?? pathname.match(/^\/code\/endpoint\/([^/]+)/)?.[1];
}

const instancePermissions: Permission[] = ["members.manage", "audit.read", "jobs.read", "settings.manage"];

function has(permissions: Permission[], ...needed: Permission[]) {
	return needed.some((permission) => permissions.includes(permission));
}

function link(id: string, label: string, href: string, icon: NavigationIcon, visible = true, extra: Pick<NavigationLink, "matches" | "prefix"> = {}): NavigationLink {
	return {
		id,
		label,
		href,
		icon,
		visible,
		...extra,
	};
}

/** The same skeleton at every scope: primary items, then Configure, then Access. Absent items are simply left out. */
function organizationGroups(organization: OrganizationSummary, billing = false): NavigationGroup[] {
	const base = "/organizations/" + organization.id;
	const can = organization.permissions;

	return [
		{
			id: "primary",
			label: "",
			items: [
				link("organization-overview", "Overview", base, IconLayoutDashboard, true, { matches: ["/"] }),
				link("projects", "Projects", "/projects", IconFolders),
				link("organization", "Workspaces", "/workspaces", IconStack2),
				link("events", "Events", "/events", IconActivity),
				link("organization-usage", "Usage and limits", base + "/usage", IconGauge, has(can, "metadata.read")),
				link("organization-billing", "Plan and billing", base + "/billing", IconCreditCard, billing && has(can, "ownership.transfer")),
			],
		},
		{
			id: "configure",
			label: "Configure",
			items: [link("organization-code", "Shared code", "/code/organization/" + organization.id, IconCode, has(can, "code.read")), link("organization-secrets", "Secrets", base + "/secrets", IconLockPassword, has(can, "secrets.use", "secrets.manage")), link("organization-protection", "Request protection", base + "/protection", IconShieldCheck, has(can, "endpoints.configure"))],
		},
		{
			id: "access",
			label: "Access",
			items: [link("organization-members", "Members", base + "/members", IconUsers, has(can, "members.manage", "metadata.read")), link("organization-api-keys", "API keys", base + "/api-keys", IconKey, has(can, "tokens.manage")), link("organization-security", "Security", base + "/security", IconFingerprint, has(can, "members.manage")), link("organization-audit", "Audit log", base + "/audit", IconClipboardList, has(can, "audit.read"))],
		},
	];
}

function workspaceGroups(workspace: WorkspaceSummary): NavigationGroup[] {
	const base = "/workspaces/" + workspace.id;
	const can = workspace.permissions;

	return [
		{ id: "primary", label: "", items: [link("workspace", "Overview", base, IconLayoutDashboard)] },
		{
			id: "configure",
			label: "Configure",
			items: [link("workspace-code", "Shared code", "/code/workspace/" + workspace.id, IconCode, has(can, "code.read")), link("workspace-secrets", "Secrets", base + "/secrets", IconLockPassword, has(can, "secrets.use", "secrets.manage")), link("workspace-protection", "Request protection", base + "/protection", IconShieldCheck, has(can, "endpoints.configure")), link("workspace-rules", "Notification rules", base + "/notifications", IconBellBolt, has(can, "notifications.rules.manage"))],
		},
		{
			id: "access",
			label: "Access",
			items: [link("workspace-members", "Members", base + "/members", IconUsers, has(can, "members.manage", "metadata.read")), link("workspace-api-keys", "API keys", base + "/api-keys", IconKey, has(can, "tokens.manage")), link("workspace-audit", "Audit log", base + "/audit", IconClipboardList, has(can, "audit.read"))],
		},
	];
}

function projectGroups(project: ProjectSummary): NavigationGroup[] {
	const base = "/projects/" + project.id;
	const can = project.permissions;

	return [
		{
			id: "primary",
			label: "",
			items: [link("project-overview", "Overview", base, IconLayoutDashboard), link("project-routes", "Routes", base + "#routes", IconRoute, has(can, "metadata.read")), link("project-targets", "Destinations", base + "/targets", IconArrowsExchange, has(can, "metadata.read"), { prefix: true }), link("project-events", "Events", base + "/events", IconActivity, has(can, "metadata.read"))],
		},
		{
			id: "configure",
			label: "Configure",
			items: [link("project-code", "Shared code", "/code/project/" + project.id, IconCode, has(can, "code.read")), link("project-secrets", "Secrets", base + "/secrets", IconLockPassword, has(can, "secrets.use", "secrets.manage")), link("project-protection", "Request protection", base + "/protection", IconShieldCheck, has(can, "endpoints.configure")), link("project-notifications", "Notification rules", base + "/notifications", IconBellBolt, has(can, "notifications.rules.manage"))],
		},
		{
			id: "access",
			label: "Access",
			items: [link("project-members", "Members", base + "/members", IconUsers, has(can, "members.manage", "metadata.read")), link("project-api-keys", "API keys", base + "/api-keys", IconKey, has(can, "tokens.manage")), link("project-audit", "Audit log", base + "/audit", IconClipboardList, has(can, "audit.read"))],
		},
	];
}

function routeGroups(project: ProjectSummary, routeId: string): NavigationGroup[] {
	const address = "/projects/" + project.id + "/routes/" + routeId;

	const section = (id: string) => address + "?section=" + id;

	const can = project.permissions;

	return [
		{ id: "primary", label: "", items: [link("overview", "Overview", section("overview"), IconLayoutDashboard), link("events", "Events", section("events"), IconActivity), link("playground", "Playground", section("playground"), IconPlayerPlay)] },
		{
			id: "build",
			label: "Build",
			items: [link("flow", "Flow", section("flow"), IconSitemap, has(can, "code.read")), link("middleware", "Middleware", "/code/endpoint/" + routeId + "?projectId=" + project.id, IconCode, has(can, "code.read"))],
		},
		// Secrets and Request protection both decide who may call the route and with what credentials.
		{ id: "configure", label: "Configure", items: [link("secrets", "Secrets", section("secrets"), IconLockPassword, has(can, "secrets.use", "secrets.manage")), link("protection", "Request protection", address + "/protection", IconShieldCheck, has(can, "endpoints.configure"))] },
	];
}

/** For people who only have access to single projects or workspaces: no organization and no instance rights. */
function personalGroups(hasWorkspaces: boolean): NavigationGroup[] {
	return [{ id: "primary", label: "", items: [link("personal-overview", "Overview", "/", IconLayoutDashboard), link("projects", "Projects", "/projects", IconFolders), link("organization", "Workspaces", "/workspaces", IconStack2, hasWorkspaces), link("events", "Events", "/events", IconActivity)] }];
}

function instanceGroups(me: MeProfile): NavigationGroup[] {
	const can = me.permissions;

	return [
		{ id: "primary", label: "", items: [link("organizations", "Organizations", "/organizations", IconBuildingCommunity)] },
		{
			id: "administration",
			label: "Administration",
			items: [
				link("instance-members", "Members", "/admin/members", IconUsers, has(can, "members.manage")),
				link("instance-audit", "Audit log", "/admin/audit", IconClipboardList, has(can, "audit.read")),
				link("instance-jobs", "Jobs and queues", "/admin/jobs", IconClockCog, has(can, "jobs.read")),
				link("notification-channels", "Notification channels", "/admin/notification-channels", IconPlugConnected, has(can, "settings.manage"), { prefix: true }),
				link("installation", "Installation", "/admin/installation", IconServerCog, has(can, "settings.manage")),
			],
		},
	];
}

export const accountLinks: NavigationLink[] = [link("account", "Account settings", "/account", IconUserCircle), link("personal-notifications", "Notification settings", "/account/notifications", IconBellCog), link("personal-api-keys", "Personal API keys", "/account/api-keys", IconKey)];

function accountGroups(): NavigationGroup[] {
	return [{ id: "account", label: "Your account", items: accountLinks }];
}

/** Whether `item` is the page at `pathname` (and, for route sections, the `?section=` value). */
export function isCurrent(item: NavigationLink, pathname: string, section: string) {
	const [path, query] = item.href.split("?");
	if (query?.startsWith("section=")) return pathname === path && query.slice("section=".length) === section;
	if (pathname === path || item.matches?.includes(pathname)) return true;

	return Boolean(item.prefix && pathname.startsWith(path + "/"));
}

export function buildNavigationModel({ data, pathname, search, routeName, preferredOrganizationId }: NavigationInput) {
	const instanceAccess = has(data.me.permissions, ...instancePermissions) || data.organizations.length > 1;
	// Without an organization or instance rights, "Instance" and "Organizations" mean nothing: show the user's own places instead.
	const personal = !has(data.me.permissions, ...instancePermissions) && data.organizations.length === 0;

	const routeId = routeIdFromPath(pathname);
	const projectId = pathname.match(/^\/projects\/([^/]+)/)?.[1] ?? pathname.match(/^\/code\/project\/([^/]+)/)?.[1] ?? (pathname.startsWith("/code/endpoint/") ? search.get("projectId") : undefined);
	const currentProject = data.projects.find((item) => item.id === projectId);
	const workspaceId = pathname.match(/^\/workspaces\/([^/]+)/)?.[1] ?? pathname.match(/^\/code\/workspace\/([^/]+)/)?.[1] ?? currentProject?.workspace_id;
	const currentWorkspace = data.workspaces.find((item) => item.id === workspaceId);
	const scopes = organizationScopes(data);
	// A link can ask for a certain organization, directly or through the workspace or project it filters by.
	const organizationPage = organizationPages.includes(pathname);
	const linkedOrganizationId = organizationPage ? (search.get("organization") ?? (pathname === "/projects" || pathname === "/events" ? (data.workspaces.find((item) => item.id === search.get("workspace")) ?? data.projects.find((item) => pathname === "/events" && item.id === search.get("project")))?.organization_id : undefined)) : undefined;
	const explicitOrganizationId = linkedOrganizationId ?? pathname.match(/^\/organizations\/([^/]+)/)?.[1] ?? pathname.match(/^\/code\/organization\/([^/]+)/)?.[1] ?? currentWorkspace?.organization_id ?? currentProject?.organization_id;

	const instancePage = pathname === "/organizations" || pathname.startsWith("/admin");
	const accountPage = pathname === "/account" || pathname.startsWith("/account/");

	// Overview, Projects, Workspaces and Events show the organization the user last worked in. One they left meanwhile doesn't count.
	const fallbackScope = scopes.find((item) => item.id === preferredOrganizationId) ?? busiestScope(scopes);
	const organizationScope = scopes.find((item) => item.id === explicitOrganizationId) ?? (explicitOrganizationId ? undefined : fallbackScope);
	const currentOrganization = data.organizations.find((item) => item.id === explicitOrganizationId) ?? (explicitOrganizationId || instancePage ? undefined : fallbackScope?.organization);

	const requestedSection = search.get("section") ?? "overview";
	const routeSection = pathname.endsWith("/protection") && routeId ? "protection" : pathname.startsWith("/code/endpoint/") ? "middleware" : ["history", "versions", "code", "test"].includes(requestedSection) ? "flow" : requestedSection;
	const routeAddress = routeId && currentProject ? "/projects/" + currentProject.id + "/routes/" + routeId : "";

	const kind: ScopeKind = accountPage ? "account" : routeId && currentProject ? "route" : currentProject ? "project" : currentWorkspace ? "workspace" : currentOrganization && !instancePage ? "organization" : organizationScope && !instancePage && !(personal && scopes.length === 1) ? "shared" : "instance";

	const groups = (
		kind === "account"
			? accountGroups()
			: kind === "route" && currentProject && routeId
				? routeGroups(currentProject, routeId)
				: kind === "project" && currentProject
					? projectGroups(currentProject)
					: kind === "workspace" && currentWorkspace
						? workspaceGroups(currentWorkspace)
						: kind === "organization" && currentOrganization
							? organizationGroups(currentOrganization, data.me.billing)
							: kind === "shared" || (personal && !instancePage)
								? personalGroups(Boolean(organizationScope?.workspaces.length))
								: instanceGroups(data.me)
	)
		.map((group) => ({ ...group, items: group.items.filter((item) => item.visible) }))
		.filter((group) => group.items.length > 0);

	const items = groups.flatMap((group) => group.items);
	const active = items.find((item) => isCurrent(item, pathname, routeSection));

	const scopeName = kind === "account" ? data.me.user.name : kind === "route" ? (routeName ?? "Route") : kind === "project" ? currentProject!.name : kind === "workspace" ? currentWorkspace!.name : kind === "organization" ? currentOrganization!.name : kind === "shared" ? organizationScope!.name : "Payload Bay";
	const landing = items[0];

	// Ancestors first; the deepest segment is the current scope. Workspaces a project-only member can't open are skipped.
	const trail: ScopeSegment[] = [];
	if (kind === "instance") trail.push(personal && !instancePage ? { kind: "instance", label: "Payload Bay", href: "/" } : { kind: "instance", label: "Instance", href: "/organizations" });
	if (kind === "shared")
		trail.push({
			kind,
			id: organizationScope!.id,
			label: organizationScope!.name,
			href: "/?organization=" + organizationScope!.id,
		});
	if (kind === "account") trail.push({ kind: "account", label: data.me.user.name, href: "/account" });
	if (currentOrganization && kind !== "instance" && kind !== "account")
		trail.push({
			kind: "organization",
			id: currentOrganization.id,
			label: currentOrganization.name,
			href: "/organizations/" + currentOrganization.id,
		});
	if (currentWorkspace && (kind === "workspace" || kind === "project" || kind === "route"))
		trail.push({
			kind: "workspace",
			id: currentWorkspace.id,
			label: currentWorkspace.name,
			href: "/workspaces/" + currentWorkspace.id,
		});
	if (currentProject && (kind === "project" || kind === "route"))
		trail.push({
			kind: "project",
			id: currentProject.id,
			label: currentProject.name,
			href: "/projects/" + currentProject.id,
		});
	if (kind === "route" && routeId)
		trail.push({
			kind: "route",
			id: routeId,
			label: scopeName,
			href: routeAddress + "?section=overview",
		});

	// The page name follows the scope as a plain crumb unless the page is the scope's landing page.
	// A detail page below a list item (a notification channel) names the list as a link, then itself.
	const extra = active && !active.prefix ? undefined : extraPageLabel(pathname);
	const detail = Boolean(active?.prefix && extra && active.href.split("?")[0] !== pathname);
	const pageLabel = detail ? extra?.label : active && active !== landing ? active.label : extra?.label;
	const pageParent = extra?.parent;

	const parent = trail.length > 1 ? trail[trail.length - 2] : undefined;
	const up: { label: string; href: string } | null = kind === "account" || kind === "instance" ? (fallbackScope && !personal ? { label: "Back to " + fallbackScope.name, href: "/" } : null) : parent ? { label: "Up to " + parent.label, href: parent.href } : (kind === "organization" || kind === "shared") && instanceAccess ? { label: "Up to Instance", href: "/organizations" } : null;

	return {
		instanceAccess,
		scopes,
		/** The organization Overview, Projects, Workspaces and Events show; undefined when there is none or the link names an unknown one. */
		organizationScope,
		organizationUnavailable: Boolean(linkedOrganizationId) && !organizationScope,
		/** Switching stays on the pages that exist for every organization and otherwise opens the organization. */
		organizationHref: (scope: OrganizationScope) => (organizationPage ? pathname + "?organization=" + scope.id : scope.organization ? "/organizations/" + scope.id : "/?organization=" + scope.id),
		kind,
		scopeName,
		scopeId: trail.at(-1)?.id,
		currentOrganization,
		currentWorkspace,
		currentProject,
		routeId,
		routeSection,
		routeAddress,
		groups,
		activeId: active?.id,
		trail,
		pageLabel,
		pageParent,
		up,
		searchLinks: buildSearchLinks(data, currentOrganization),
	};
}

/**
 * Places and the pages inside them, for Ctrl K. `scopeIds` lists the place and its ancestors so the palette
 * can rank results in the current scope first. Permission-gated pages are simply absent.
 */
function buildSearchLinks(data: DashboardData, organization: OrganizationSummary | undefined): SearchLink[] {
	const links: SearchLink[] = [];
	const workspaceName = new Map(data.workspaces.map((item) => [item.id, item.name]));
	const organizationName = new Map(data.organizations.map((item) => [item.id, item.name]));

	const pages = (groups: NavigationGroup[], name: string, scopeIds: string[], skip: string[] = []) => {
		for (const item of groups.flatMap((group) => group.items)) {
			if (!item.visible || skip.includes(item.id)) continue;
			links.push({
				id: scopeIds[0] === "instance" || scopeIds[0] === "account" ? item.id : item.id + "-" + scopeIds[0],
				href: item.href,
				label: item.label,
				icon: item.icon,
				kind: "page",
				context: name,
				scopeIds,
			});
		}
	};

	for (const item of data.organizations) {
		links.push({
			id: "o-" + item.id,
			href: "/organizations/" + item.id,
			label: item.name,
			icon: scopeIcons.organization,
			kind: "place",
			context: "Organization",
			scopeIds: [item.id],
		});
		// The organization's Overview is the place itself. Projects, Workspaces and Events have one address for every organization; list them once, for the organization in view.
		pages(organizationGroups(item, data.me.billing), item.name, [item.id], item.id === organization?.id ? ["organization-overview"] : ["organization", "organization-overview", "projects", "events"]);
	}

	for (const item of data.workspaces) {
		links.push({
			id: "w-" + item.id,
			href: "/workspaces/" + item.id,
			label: item.name,
			icon: scopeIcons.workspace,
			kind: "place",
			context: organizationName.has(item.organization_id) ? "Workspace · " + organizationName.get(item.organization_id) : "Workspace",
			scopeIds: [item.id, item.organization_id],
		});
		pages(workspaceGroups(item), item.name, [item.id, item.organization_id], ["workspace"]);
	}

	for (const item of data.projects) {
		links.push({
			id: item.id,
			href: "/projects/" + item.id,
			label: item.name,
			icon: scopeIcons.project,
			kind: "place",
			// A project-only member may not know the workspace name; a generic word would read like data.
			context: workspaceName.has(item.workspace_id) ? "Project · " + workspaceName.get(item.workspace_id) : "Project",
			scopeIds: [item.id, item.workspace_id, item.organization_id],
		});
		for (const page of projectGroups(item).flatMap((group) => group.items)) {
			if (!page.visible || page.id === "project-overview") continue;
			links.push({
				id: page.id === "project-members" ? "pm-" + item.id : page.id + "-" + item.id,
				href: page.href,
				label: page.label,
				icon: page.icon,
				kind: "page",
				context: item.name,
				scopeIds: [item.id, item.workspace_id, item.organization_id],
			});
		}
	}

	pages(instanceGroups(data.me), "Instance", ["instance"]);
	pages(accountGroups(), "Your account", ["account"]);

	return links;
}
