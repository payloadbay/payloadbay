import { test, expect } from "bun:test";
import { buildNavigationModel, routeIdFromPath, type DashboardData } from "../../apps/web/src/app/components/shell/navigation-model.ts";
import { administrationLabel, buildBreadcrumbs } from "../../apps/web/src/app/components/shell/route-labels.ts";

const all = ["members.manage", "metadata.read", "code.read", "tokens.manage", "endpoints.configure", "audit.read", "notifications.rules.manage", "secrets.manage", "code.test", "jobs.read", "settings.manage"] as never[];

const data: DashboardData = {
	me: {
		user: { id: "u", name: "Ada Owner", email: "ada@example.test" },
		instanceId: "i",
		permissions: all,
		roles: {},
	},
	organizations: [
		{
			id: "o1",
			name: "Org",
			slug: "org",
			installation_id: "i",
			permissions: all,
		},
	],
	workspaces: [
		{
			id: "w1",
			organization_id: "o1",
			name: "Space",
			slug: "space",
			installation_id: "i",
			permissions: all,
		},
	],
	projects: [
		{
			id: "p1",
			workspace_id: "w1",
			organization_id: "o1",
			name: "Proj",
			slug: "proj",
			permissions: all,
		},
	],
};

const none = { get: () => null };

function model(pathname: string, extra: { browse?: Parameters<typeof buildNavigationModel>[0]["browse"]; section?: string; routeName?: string } = {}) {
	return buildNavigationModel({
		data,
		pathname,
		search: { get: (name: string) => (name === "section" ? (extra.section ?? null) : null) },
		browse: extra.browse ?? null,
		routeName: extra.routeName,
	});
}

test("instance pages show the global navigation and administration search items", () => {
	const instance = model("/projects");
	expect(instance.scoped).toBe(false);
	expect(instance.globalLinks.map((link) => link.id)).toContain("instance-members");
	expect(instance.searchItems.map((item) => item.id)).toEqual(expect.arrayContaining(["instance-audit", "instance-jobs", "installation", "o-o1", "w-w1", "p1", "pm-p1"]));
	expect(instance.parentScope).toEqual({ type: "instance" });
});

test("a project page resolves its ancestry and contextual groups", () => {
	const project = model("/projects/p1/events");
	expect(project.scoped).toBe(true);
	expect(project.currentOrganization?.id).toBe("o1");
	expect(project.currentWorkspace?.id).toBe("w1");
	expect(project.scopeTitle).toBe("Proj");
	expect(project.parentScope).toEqual({ type: "workspace", id: "w1" });
	expect(project.groups.map((group) => group.label)).toEqual(["Settings", "Observe and troubleshoot", "Publish and history", "Automation"]);
	expect(project.groups[3].items.map((item) => item.id)).toEqual(["project-notifications"]);
	expect(project.groups[1].items.map((item) => item.id)).toEqual(expect.arrayContaining(["project-events", "scoped-audit"]));
	expect(project.groups[0].items.map((item) => item.id)).toContain("project-targets");
});

test("a route page lists route sections and the middleware link with the route title", () => {
	const route = model("/projects/p1/routes/r1", { section: "events", routeName: "Orders" });
	expect(routeIdFromPath("/projects/p1/routes/r1")).toBe("r1");
	expect(route.routeSection).toBe("events");
	expect(route.scopeTitle).toBe("Orders");
	expect(route.parentScope).toEqual({ type: "project", id: "p1" });
	expect(route.routeAddress).toBe("/projects/p1/routes/r1");

	const ids = route.groups.flatMap((group) => group.items.map((item) => item.id));
	expect(ids).toEqual(expect.arrayContaining(["overview", "protection", "middleware", "history"]));
	expect(model("/code/endpoint/r1").routeSection).toBe("middleware");
	expect(model("/projects/p1/routes/r1").scopeTitle).toBe("Ingress route");
});

test("browsing to a parent scope replaces the current scope without route links", () => {
	const browsed = model("/projects/p1/routes/r1", { browse: { type: "project", id: "p1" } });
	expect(browsed.routeLinks).toEqual([]);
	expect(browsed.scopeTitle).toBe("Proj");
	expect(model("/projects", { browse: { type: "workspace", id: "w1" } }).scopeTitle).toBe("Space");
	expect(model("/projects", { browse: { type: "organization", id: "o1" } }).parentScope).toEqual({ type: "instance" });
	expect(model("/workspaces/w1").parentScope).toEqual({ type: "organization", id: "o1" });
});

test("viewers without permissions only see unrestricted links", () => {
	const limited: DashboardData = { ...data, me: { ...data.me, permissions: [] }, projects: [{ ...data.projects[0], permissions: [] }] };
	const result = buildNavigationModel({
		data: limited,
		pathname: "/projects/p1",
		search: none,
		browse: null,
	});
	expect(result.admin).toBe(false);
	expect(result.groups.flatMap((group) => group.items.filter((item) => item.visible).map((item) => item.id))).toEqual(["project-overview"]);
	expect(result.searchItems.map((item) => item.id)).not.toContain("instance-audit");
});

test("breadcrumb ladder labels every kind of page", () => {
	const crumbs = (pathname: string, extra: Partial<Parameters<typeof buildBreadcrumbs>[0]> = {}) =>
		buildBreadcrumbs({
			pathname,
			routeAddress: "",
			routeSection: "overview",
			...extra,
		}).map((item) => item.label);

	const organization = { id: "o1", name: "Org" };
	const workspace = { id: "w1", name: "Space" };
	const project = { id: "p1", name: "Proj" };

	expect(crumbs("/")).toEqual(["Overview"]);
	expect(buildBreadcrumbs({ pathname: "/", routeAddress: "", routeSection: "" })[0].href).toBeUndefined();
	expect(buildBreadcrumbs({ pathname: "/projects", routeAddress: "", routeSection: "" })[0].href).toBe("/");
	expect(crumbs("/projects")).toEqual(["Overview", "Projects"]);
	expect(crumbs("/workspaces")).toEqual(["Overview", "Workspaces"]);
	expect(crumbs("/organizations")).toEqual(["Overview", "Organizations"]);
	expect(crumbs("/events")).toEqual(["Overview", "Events"]);
	expect(crumbs("/account/notifications")).toEqual(["Overview", "Notification settings"]);
	expect(crumbs("/account/api-keys")).toEqual(["Overview", "Personal API keys"]);
	expect(crumbs("/account")).toEqual(["Overview", "Account settings"]);
	expect(crumbs("/admin/members")).toEqual(["Overview", "Instance members"]);
	expect(crumbs("/admin/audit")).toEqual(["Overview", "Audit log"]);
	expect(crumbs("/admin/jobs")).toEqual(["Overview", "Jobs and queues"]);
	expect(crumbs("/admin/installation")).toEqual(["Overview", "Installation"]);
	expect(crumbs("/admin/email")).toEqual(["Overview", "Instance customization"]);
	expect(crumbs("/admin/other")).toEqual(["Overview", "Administration"]);
	expect(crumbs("/admin/notification-channels")).toEqual(["Overview", "Notification modules"]);
	expect(crumbs("/admin/notification-channels/c1")).toEqual(["Overview", "Notification modules", "Notification module"]);
	expect(crumbs("/code/shared")).toEqual(["Overview", "Shared code"]);
	expect(crumbs("/organizations/o1/usage", { organization })).toEqual(["Overview", "Org", "Usage and limits"]);
	expect(crumbs("/organizations/o1/security", { organization })).toEqual(["Overview", "Org", "Security"]);
	expect(crumbs("/organizations/o1/api-keys", { organization })).toEqual(["Overview", "Org", "API keys"]);
	expect(crumbs("/organizations/o1/members", { organization })).toEqual(["Overview", "Org", "Organization members"]);
	expect(crumbs("/workspaces/w1/members", { organization, workspace })).toEqual(["Overview", "Org", "Space", "Workspace members"]);
	expect(crumbs("/workspaces/w1/audit", { organization, workspace })).toEqual(["Overview", "Org", "Space", "Audit log"]);
	expect(crumbs("/workspaces/w1/notifications", { organization, workspace })).toEqual(["Overview", "Org", "Space", "Notification rules"]);
	expect(crumbs("/projects/p1/protection", { organization, workspace, project })).toEqual(["Overview", "Org", "Space", "Proj", "Request protection"]);
	expect(crumbs("/projects/p1/members", { organization, workspace, project })).toEqual(["Overview", "Org", "Space", "Proj", "Project members"]);
	expect(crumbs("/projects/p1/targets", { organization, workspace, project })).toEqual(["Overview", "Org", "Space", "Proj", "Delivery targets"]);
	expect(crumbs("/code/project/p1", { organization, workspace, project })).toEqual(["Overview", "Org", "Space", "Proj", "Code and middleware"]);
	expect(crumbs("/projects/p1", { organization, workspace, project })).toEqual(["Overview", "Org", "Space", "Proj"]);

	const route = buildBreadcrumbs({
		pathname: "/projects/p1/routes/r1",
		project,
		routeId: "r1",
		routeName: "Orders",
		routeAddress: "/projects/p1/routes/r1",
		routeSection: "events",
		routeSectionLabel: "Route events",
	});
	expect(route.map((item) => item.label)).toEqual(["Overview", "Proj", "Orders", "Route events"]);
	expect(route.at(-1)?.href).toBeUndefined();
	expect(route[2].href).toBe("/projects/p1/routes/r1");
	expect(
		buildBreadcrumbs({
			pathname: "/code/endpoint/r1",
			project,
			routeId: "r1",
			routeAddress: "",
			routeSection: "middleware",
		}).map((item) => item.label),
	).toEqual(["Overview", "Proj", "Ingress route", "Middleware"]);
	expect(
		buildBreadcrumbs({
			pathname: "/projects/p1/routes/r1",
			project,
			routeId: "r1",
			routeAddress: "",
			routeSection: "gone",
		}).at(-1)?.label,
	).toBe("Scripts");
	expect(administrationLabel("/admin/jobs")).toBe("Jobs and queues");
});
