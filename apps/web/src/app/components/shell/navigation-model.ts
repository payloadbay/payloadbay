import { IconHome, IconFolder, IconUsers, IconCode, IconSettings, IconInbox, IconBell, IconKey, IconFlask, IconHistory, IconRoute, IconBuilding, IconBuildingCommunity, IconChartBar, IconActivity, IconClipboardList, IconServer, IconTarget } from "@tabler/icons-react";
import type { MeProfile, OrganizationSummary, WorkspaceSummary, ProjectSummary } from "@types";

export type NavigationIcon = typeof IconHome;

export type NavigationLink = {
	id: string;
	href: string;
	label: string;
	icon: NavigationIcon;
	visible?: boolean;
};

export type BrowseTarget = { type: "instance" | "organization" | "workspace" | "project"; id?: string } | null;

export type DashboardData = {
	me: MeProfile;
	organizations: OrganizationSummary[];
	workspaces: WorkspaceSummary[];
	projects: ProjectSummary[];
};

export type RouteLink = {
	id: string;
	label: string;
	icon: NavigationIcon;
	visible: boolean;
};

type SearchParamsReader = { get(name: string): string | null };

export type NavigationInput = {
	data: DashboardData;
	pathname: string;
	search: SearchParamsReader;
	browse: BrowseTarget;
	routeName?: string;
};

/** Everything the sidebar, search and breadcrumbs derive from the current URL and the signed-in data. */
export type NavigationModel = ReturnType<typeof buildNavigationModel>;

/** Route-scoped identifiers are parsed once so the shell and the route-name lookup agree. */
export function routeIdFromPath(pathname: string) {
	return pathname.match(/^\/projects\/[^/]+\/routes\/([^/]+)/)?.[1] ?? pathname.match(/^\/code\/endpoint\/([^/]+)/)?.[1];
}

const settingsIds = ["organization-security", "scoped-protection", "overview", "protection", "code", "helpers", "secrets", "middleware", "project-overview", "project-targets", "project-code", "project-members", "workspace", "workspace-members", "workspace-code", "organization", "organization-members", "organization-code", "organization-api-keys", "workspace-api-keys", "project-api-keys"];
const observeIds = ["events", "project-events", "playground", "test", "organization-usage", "scoped-audit"];

export function buildNavigationModel({ data, pathname, search, browse, routeName }: NavigationInput) {
	const admin = data.me.permissions.includes("members.manage");

	const projectId = pathname.match(/^\/projects\/([^/]+)/)?.[1] ?? pathname.match(/^\/code\/project\/([^/]+)/)?.[1] ?? (pathname.startsWith("/code/endpoint/") ? search.get("projectId") : undefined);
	const currentProject = data.projects.find((item) => item.id === projectId);
	const project = browse ? data.projects.find((item) => browse.type === "project" && item.id === browse.id) : currentProject;
	const workspaceId = pathname.match(/^\/workspaces\/([^/]+)/)?.[1] ?? pathname.match(/^\/code\/workspace\/([^/]+)/)?.[1] ?? currentProject?.workspace_id;
	const currentWorkspace = data.workspaces.find((item) => item.id === workspaceId);
	const workspace = browse ? data.workspaces.find((item) => item.id === (project?.workspace_id ?? (browse.type === "workspace" ? browse.id : undefined))) : currentWorkspace;
	const organizationId = pathname.match(/^\/organizations\/([^/]+)/)?.[1] ?? pathname.match(/^\/code\/organization\/([^/]+)/)?.[1] ?? currentWorkspace?.organization_id ?? currentProject?.organization_id;
	const currentOrganization = data.organizations.find((item) => item.id === organizationId);
	const organization = browse ? data.organizations.find((item) => item.id === (workspace?.organization_id ?? (browse.type === "organization" ? browse.id : undefined))) : currentOrganization;

	const organizationLinks: NavigationLink[] = organization
		? [
				{
					id: "organization",
					label: "Workspaces",
					href: "/organizations/" + organization.id,
					icon: IconBuilding,
					visible: true,
				},
				{
					id: "organization-usage",
					label: "Usage and limits",
					href: "/organizations/" + organization.id + "/usage",
					icon: IconChartBar,
					visible: organization.permissions.includes("metadata.read"),
				},
				{
					id: "organization-members",
					label: "Organization members",
					href: "/organizations/" + organization.id + "/members",
					icon: IconUsers,
					visible: organization.permissions.includes("members.manage"),
				},
				{
					id: "organization-security",
					label: "Security",
					href: "/organizations/" + organization.id + "/security",
					icon: IconKey,
					visible: organization.permissions.includes("members.manage"),
				},
				{
					id: "organization-code",
					label: "Code and middleware",
					href: "/code/organization/" + organization.id,
					icon: IconCode,
					visible: organization.permissions.includes("code.read"),
				},
				{
					id: "organization-api-keys",
					label: "API keys",
					href: "/organizations/" + organization.id + "/api-keys",
					icon: IconKey,
					visible: organization.permissions.includes("tokens.manage"),
				},
			]
		: [];

	const projectLinks: NavigationLink[] = project
		? [
				{
					id: "project-overview",
					label: "Routes and destinations",
					href: "/projects/" + project.id,
					icon: IconFolder,
					visible: true,
				},
				{
					id: "project-targets",
					label: "Delivery targets",
					href: "/projects/" + project.id + "/targets",
					icon: IconTarget,
					visible: project.permissions.includes("metadata.read"),
				},
				{
					id: "project-events",
					label: "Events",
					href: "/projects/" + project.id + "/events",
					icon: IconInbox,
					visible: project.permissions.includes("metadata.read"),
				},
				{
					id: "project-members",
					label: "Project members",
					href: "/projects/" + project.id + "/members",
					icon: IconUsers,
					visible: project.permissions.includes("members.manage"),
				},
				{
					id: "project-code",
					label: "Code and middleware",
					href: "/code/project/" + project.id,
					icon: IconCode,
					visible: project.permissions.includes("code.read"),
				},
				{
					id: "project-notifications",
					label: "Notification rules",
					href: "/projects/" + project.id + "/notifications",
					icon: IconBell,
					visible: project.permissions.includes("notifications.rules.manage"),
				},
				{
					id: "project-api-keys",
					label: "API keys",
					href: "/projects/" + project.id + "/api-keys",
					icon: IconKey,
					visible: project.permissions.includes("tokens.manage"),
				},
			]
		: [];

	const workspaceLinks: NavigationLink[] = workspace
		? [
				{
					id: "workspace",
					label: "Workspace overview",
					href: "/workspaces/" + workspace.id,
					icon: IconBuilding,
					visible: true,
				},
				{
					id: "workspace-members",
					label: "Workspace members",
					href: "/workspaces/" + workspace.id + "/members",
					icon: IconUsers,
					visible: workspace.permissions.includes("members.manage"),
				},
				{
					id: "workspace-code",
					label: "Code and middleware",
					href: "/code/workspace/" + workspace.id,
					icon: IconCode,
					visible: workspace.permissions.includes("code.read"),
				},
				{
					id: "workspace-rules",
					label: "Notification rules",
					href: "/workspaces/" + workspace.id + "/notifications",
					icon: IconBell,
					visible: workspace.permissions.includes("notifications.rules.manage"),
				},
				{
					id: "workspace-api-keys",
					label: "API keys",
					href: "/workspaces/" + workspace.id + "/api-keys",
					icon: IconKey,
					visible: workspace.permissions.includes("tokens.manage"),
				},
			]
		: [];

	const routeId = routeIdFromPath(pathname);
	const routeSection = pathname.endsWith("/protection") ? "protection" : pathname.startsWith("/code/endpoint/") ? "middleware" : (search.get("section") ?? "overview");
	const routeAddress = routeId && currentProject ? "/projects/" + currentProject.id + "/routes/" + routeId : "";
	const routeLinks: RouteLink[] =
		!browse && routeId && project
			? [
					{
						id: "overview",
						label: "Overview",
						icon: IconRoute,
						visible: true,
					},
					{
						id: "playground",
						label: "Playground",
						icon: IconFlask,
						visible: true,
					},
					{
						id: "code",
						label: "Scripts",
						icon: IconCode,
						visible: project.permissions.includes("code.read"),
					},
					{
						id: "protection",
						label: "Request protection",
						icon: IconSettings,
						visible: project.permissions.includes("endpoints.configure"),
					},
					{
						id: "secrets",
						label: "Secrets",
						icon: IconKey,
						visible: project.permissions.includes("secrets.use") || project.permissions.includes("secrets.manage"),
					},
					{
						id: "test",
						label: "Script test",
						icon: IconFlask,
						visible: project.permissions.includes("code.test"),
					},
					{
						id: "events",
						label: "Route events",
						icon: IconInbox,
						visible: true,
					},
					{
						id: "history",
						label: "Publications",
						icon: IconHistory,
						visible: project.permissions.includes("code.read"),
					},
				]
			: [];

	const globalLinks: NavigationLink[] = [
		{
			id: "home",
			label: "Overview",
			href: "/",
			icon: IconHome,
			visible: true,
		},
		{
			id: "organizations",
			label: "Organizations",
			href: "/organizations",
			icon: IconBuildingCommunity,
			visible: true,
		},
		{
			id: "workspaces",
			label: "Workspaces",
			href: "/workspaces",
			icon: IconBuilding,
			visible: true,
		},
		{
			id: "projects",
			label: "Projects",
			href: "/projects",
			icon: IconFolder,
			visible: true,
		},
		{
			id: "events",
			label: "Event log",
			href: "/events",
			icon: IconInbox,
			visible: true,
		},
		{
			id: "instance-members",
			label: "Instance members",
			href: "/admin/members",
			icon: IconUsers,
			visible: admin,
		},
	];

	const middlewareLink: NavigationLink | null =
		routeId && project
			? {
					id: "middleware",
					label: "Middleware",
					href: "/code/endpoint/" + routeId + "?projectId=" + project.id,
					icon: IconCode,
					visible: project.permissions.includes("code.read"),
				}
			: null;
	const primaryContextualLinks: NavigationLink[] = !browse && routeId ? [...routeLinks.map((item) => ({ ...item, href: item.id === "protection" ? routeAddress + "/protection" : routeAddress + "?section=" + item.id })), ...(middlewareLink ? [middlewareLink] : [])] : project ? projectLinks : workspace ? workspaceLinks : organization ? organizationLinks : [];
	const auditResource = project ?? workspace ?? organization;
	const auditType = project ? "project" : workspace ? "workspace" : "organization";
	const auditBase = "/" + (auditType === "project" ? "projects" : auditType === "workspace" ? "workspaces" : "organizations");
	const contextualLinks: NavigationLink[] = [
		...primaryContextualLinks,
		...(!routeId && auditResource?.permissions.includes("endpoints.configure")
			? [
					{
						id: "scoped-protection",
						label: "Request protection",
						href: auditBase + "/" + auditResource.id + "/protection",
						icon: IconSettings,
						visible: true,
					},
				]
			: []),
		...(!routeId && auditResource?.permissions.includes("audit.read")
			? [
					{
						id: "scoped-audit",
						label: "Audit log",
						href: auditBase + "/" + auditResource.id + "/audit",
						icon: IconClipboardList,
						visible: true,
					},
				]
			: []),
	];

	const groups = [
		{ label: "Settings", items: contextualLinks.filter((item) => settingsIds.includes(item.id)) },
		{ label: "Observe and troubleshoot", items: contextualLinks.filter((item) => observeIds.includes(item.id)) },
		{ label: "Publish and history", items: contextualLinks.filter((item) => item.id === "history") },
		{ label: "Automation", items: contextualLinks.filter((item) => ["project-notifications", "workspace-rules"].includes(item.id)) },
	];

	const searchItems: NavigationLink[] = [
		...globalLinks.filter((item) => item.visible),
		...(data.me.permissions.includes("audit.read")
			? [
					{
						id: "instance-audit",
						label: "Audit log",
						href: "/admin/audit",
						icon: IconClipboardList,
					},
				]
			: []),
		...(data.me.permissions.includes("jobs.read")
			? [
					{
						id: "instance-jobs",
						label: "Jobs and queues",
						href: "/admin/jobs",
						icon: IconActivity,
					},
				]
			: []),
		...(data.me.permissions.includes("settings.manage")
			? [
					{
						id: "installation",
						label: "Installation",
						href: "/admin/installation",
						icon: IconServer,
					},
					{
						id: "notification-modules",
						label: "Notification modules",
						href: "/admin/notification-channels",
						icon: IconBell,
					},
				]
			: []),
		{
			id: "account",
			label: "Account settings",
			href: "/account",
			icon: IconSettings,
		},
		{
			id: "personal-api-keys",
			label: "Personal API keys",
			href: "/account/api-keys",
			icon: IconKey,
		},
		{
			id: "personal-notifications",
			label: "Notification settings",
			href: "/account/notifications",
			icon: IconBell,
		},
		...data.organizations.map((item) => ({
			id: "o-" + item.id,
			label: item.name + " / Organization",
			href: "/organizations/" + item.id,
			icon: IconBuildingCommunity,
		})),
		...data.workspaces.flatMap((item) => [
			{
				id: "w-" + item.id,
				label: item.name + " / Workspace",
				href: "/workspaces/" + item.id,
				icon: IconBuilding,
			},
			...(item.permissions.includes("members.manage")
				? [
						{
							id: "wm-" + item.id,
							label: item.name + " / Workspace members",
							href: "/workspaces/" + item.id + "/members",
							icon: IconUsers,
						},
					]
				: []),
		]),
		...data.projects.flatMap((item) => [
			{
				id: item.id,
				label: item.name + " / Project",
				href: "/projects/" + item.id,
				icon: IconFolder,
			},
			...(item.permissions.includes("members.manage")
				? [
						{
							id: "pm-" + item.id,
							label: item.name + " / Project members",
							href: "/projects/" + item.id + "/members",
							icon: IconUsers,
						},
					]
				: []),
		]),
		...contextualLinks.filter((item) => item.visible).map((item) => ({ ...item, id: "context-" + item.id })),
	];

	const routeScope = !browse && Boolean(routeId);
	const scoped = routeScope || Boolean(project || workspace || organization);
	const scopeTitle = routeScope ? (routeName ?? "Ingress route") : (project?.name ?? workspace?.name ?? organization?.name ?? "Payload Bay");
	const parentScope: NonNullable<BrowseTarget> = routeScope && project ? { type: "project", id: project.id } : project && data.workspaces.some((item) => item.id === project.workspace_id) ? { type: "workspace", id: project.workspace_id } : workspace && data.organizations.some((item) => item.id === workspace.organization_id) ? { type: "organization", id: workspace.organization_id } : { type: "instance" };

	return {
		admin,
		currentOrganization,
		currentWorkspace,
		currentProject,
		routeId,
		routeSection,
		routeAddress,
		routeLinks,
		globalLinks,
		groups,
		searchItems,
		scoped,
		scopeTitle,
		parentScope,
	};
}
