import { test, expect } from "bun:test";
import { buildNavigationModel, routeIdFromPath, type DashboardData } from "../../apps/web/src/app/components/shell/navigation-model.ts";
import { administrationLabel, extraPageLabel } from "../../apps/web/src/app/components/shell/route-labels.ts";

const all = ["members.manage", "metadata.read", "code.read", "tokens.manage", "endpoints.configure", "audit.read", "notifications.rules.manage", "secrets.manage", "code.test", "jobs.read", "settings.manage"] as never[];

const data: DashboardData = {
	me: {
		user: { id: "u", name: "Ada Owner", email: "ada@example.test" },
		instanceId: "i",
		permissions: all,
		roles: {},
		edition: "enterprise",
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

function model(pathname: string, extra: { section?: string; projectId?: string; routeName?: string } = {}) {
	return buildNavigationModel({
		data,
		pathname,
		search: {
			get: (name: string) => (name === "section" ? (extra.section ?? null) : name === "projectId" ? (extra.projectId ?? null) : null),
		},
		routeName: extra.routeName,
	});
}

const groupItems = (result: ReturnType<typeof model>) => result.groups.map((group) => group.items.map((item) => item.id));

test("pages outside the hierarchy sit in the organization and can go up to the instance", () => {
	const projects = model("/projects");
	expect(projects.kind).toBe("organization");
	expect(projects.scopeName).toBe("Org");
	expect(projects.activeId).toBe("projects");
	expect(projects.pageLabel).toBe("Projects");
	expect(projects.up).toEqual({ label: "Up to Instance", href: "/organizations" });
	expect(projects.groups.map((group) => group.label)).toEqual(["", "Configure", "Access"]);
	expect(groupItems(projects)[0]).toEqual(["organization-overview", "projects", "organization", "events", "organization-usage"]);
});

test("instance pages list administration and lead back to the organization", () => {
	const instance = model("/organizations");
	expect(instance.kind).toBe("instance");
	expect(instance.trail.map((segment) => segment.label)).toEqual(["Instance"]);
	expect(instance.up).toEqual({ label: "Back to Org", href: "/" });
	expect(groupItems(instance)[1]).toEqual(["instance-members", "instance-audit", "instance-jobs", "notification-channels", "installation"]);

	const channel = model("/admin/notification-channels/c1");
	expect(channel.activeId).toBe("notification-channels");
	expect(channel.pageLabel).toBe("Notification channel");
	expect(channel.pageParent).toEqual({ label: "Notification channels", href: "/admin/notification-channels" });
});

test("a project page resolves its ancestry, its groups and the way up", () => {
	const project = model("/projects/p1/targets");
	expect(project.kind).toBe("project");
	expect(project.currentOrganization?.id).toBe("o1");
	expect(project.currentWorkspace?.id).toBe("w1");
	expect(project.trail.map((segment) => segment.href)).toEqual(["/organizations/o1", "/workspaces/w1", "/projects/p1"]);
	expect(project.activeId).toBe("project-targets");
	expect(project.pageLabel).toBe("Destinations");
	expect(project.up).toEqual({ label: "Up to Space", href: "/workspaces/w1" });
	expect(groupItems(project)).toEqual([
		["project-overview", "project-routes", "project-targets", "project-events"],
		["project-code", "project-secrets", "project-protection", "project-notifications"],
		["project-members", "project-api-keys", "project-audit"],
	]);
	expect(model("/projects/p1").pageLabel).toBeUndefined();
});

test("a route page lists route sections under the route's name", () => {
	const route = model("/projects/p1/routes/r1", { section: "scripts", routeName: "Orders" });
	expect(routeIdFromPath("/projects/p1/routes/r1")).toBe("r1");
	expect(route.kind).toBe("route");
	expect(route.scopeName).toBe("Orders");
	expect(route.routeSection).toBe("scripts");
	expect(route.routeAddress).toBe("/projects/p1/routes/r1");
	expect(route.trail.at(-1)).toMatchObject({ kind: "route", label: "Orders", href: "/projects/p1/routes/r1?section=overview" });
	expect(route.up).toEqual({ label: "Up to Proj", href: "/projects/p1" });
	expect(groupItems(route)).toEqual([
		["overview", "events", "playground"],
		["flow", "middleware"],
		["secrets", "protection"],
	]);
	expect(model("/projects/p1/routes/r1", { section: "history" }).routeSection).toBe("flow");
	expect(model("/projects/p1/routes/r1", { section: "versions" }).routeSection).toBe("flow");
	expect(model("/projects/p1/routes/r1", { section: "test" }).routeSection).toBe("flow");
	expect(model("/projects/p1/routes/r1", { section: "code" }).routeSection).toBe("flow");
	expect(model("/projects/p1/routes/r1").scopeName).toBe("Route");
	expect(model("/projects/p1/routes/r1/protection").routeSection).toBe("protection");
	expect(model("/code/endpoint/r1", { projectId: "p1" })).toMatchObject({ kind: "route", routeSection: "middleware" });
});

test("account pages show the account and lead back to the organization", () => {
	const account = model("/account/notifications");
	expect(account.kind).toBe("account");
	expect(account.scopeName).toBe("Ada Owner");
	expect(account.pageLabel).toBe("Notification settings");
	expect(account.up).toEqual({ label: "Back to Org", href: "/" });
	expect(groupItems(account)).toEqual([["account", "personal-notifications", "personal-api-keys"]]);
});

test("viewers without permissions only see unrestricted links", () => {
	const limited: DashboardData = {
		...data,
		me: { ...data.me, permissions: [] },
		organizations: [{ ...data.organizations[0], permissions: [] }],
		projects: [{ ...data.projects[0], permissions: [] }],
	};
	const result = buildNavigationModel({ data: limited, pathname: "/projects/p1", search: { get: () => null } });
	expect(result.instanceAccess).toBe(false);
	expect(groupItems(result)).toEqual([["project-overview"]]);
	expect(result.searchLinks.map((item) => item.id)).not.toContain("instance-audit");
	expect(result.searchLinks.map((item) => item.id)).not.toContain("project-targets-p1");
});

test("search lists every place and page the viewer can open", () => {
	const ids = model("/").searchLinks.map((item) => item.id);
	expect(ids).toEqual(expect.arrayContaining(["o-o1", "w-w1", "p1", "project-targets-p1", "instance-audit", "installation", "personal-api-keys"]));
});

test("administration pages without a sidebar item are still labeled", () => {
	expect(administrationLabel("/admin/jobs")).toBe("Jobs and queues");
	expect(administrationLabel("/admin/email")).toBe("Instance customization");
	expect(administrationLabel("/admin/other")).toBe("Administration");
	expect(extraPageLabel("/projects")).toBeUndefined();
	expect(extraPageLabel("/admin/notification-channels/c1")?.parent?.href).toBe("/admin/notification-channels");
});

test("notification channel crumbs name the built-in email channel and a new one", () => {
	expect(administrationLabel("/admin/notification-channels/smtp")).toBe("Email");
	expect(administrationLabel("/admin/notification-channels/new")).toBe("New channel");
	expect(administrationLabel("/admin/notification-channels/c1")).toBe("Notification channel");
});

const other = { ...data.organizations[0], id: "o2", name: "Busy" };

const twoOrganizations: DashboardData = {
	...data,
	organizations: [{ ...data.organizations[0], name: "Aardvark" }, other],
	workspaces: [
		...data.workspaces,
		{
			...data.workspaces[0],
			id: "w2",
			organization_id: "o2",
			name: "Other space",
		},
	],
	projects: [
		...data.projects,
		{
			...data.projects[0],
			id: "p2",
			organization_id: "o2",
			workspace_id: "w2",
		},
		{
			...data.projects[0],
			id: "p3",
			organization_id: "o2",
			workspace_id: "w2",
		},
	],
};

function scoped(input: DashboardData, pathname: string, query = "", preferredOrganizationId?: string) {
	return buildNavigationModel({
		data: input,
		pathname,
		search: new URLSearchParams(query),
		preferredOrganizationId,
	});
}

test("collection pages show the linked, then the last visited, then the busiest organization", () => {
	expect(scoped(twoOrganizations, "/projects").organizationScope).toMatchObject({ id: "o2", projects: [{ id: "p2" }, { id: "p3" }], workspaces: [{ id: "w2" }] });
	expect(scoped(twoOrganizations, "/projects", "", "o1").organizationScope?.id).toBe("o1");
	expect(scoped(twoOrganizations, "/projects", "", "left").organizationScope?.id).toBe("o2");
	expect(scoped(twoOrganizations, "/", "organization=o2", "o1").organizationScope?.id).toBe("o2");
	expect(scoped(twoOrganizations, "/projects", "workspace=w2", "o1").organizationScope?.id).toBe("o2");
	expect(scoped(twoOrganizations, "/projects/p1", "", "o2").organizationScope?.id).toBe("o1");
	expect(scoped(twoOrganizations, "/events", "workspace=w2", "o1").organizationScope?.id).toBe("o2");
	expect(scoped(twoOrganizations, "/events", "project=p1", "o2").organizationScope?.id).toBe("o1");
	expect(scoped(twoOrganizations, "/events", "", "o1").organizationHref(scoped(twoOrganizations, "/events", "organization=o2").organizationScope!)).toBe("/events?organization=o2");
	expect(scoped(twoOrganizations, "/account", "", "o2").up).toEqual({ label: "Back to Busy", href: "/" });
	// Equal project counts: the organization with more workspaces, then the API's order.
	expect(scoped({ ...twoOrganizations, projects: [] }, "/").organizationScope?.id).toBe("o1");
	expect(scoped({ ...twoOrganizations, projects: [], workspaces: [twoOrganizations.workspaces[1]] }, "/").organizationScope?.id).toBe("o2");
});

test("a link to an unknown organization is reported instead of showing another one", () => {
	const unknown = scoped(twoOrganizations, "/workspaces", "organization=gone", "o1");
	expect(unknown.organizationUnavailable).toBe(true);
	expect(unknown.organizationScope).toBeUndefined();
	expect(scoped(twoOrganizations, "/workspaces").organizationUnavailable).toBe(false);
	expect(scoped(twoOrganizations, "/organizations/gone").organizationScope).toBeUndefined();
});

test("switching stays on pages every organization has and opens the organization elsewhere", () => {
	const projects = scoped(twoOrganizations, "/projects");
	expect(projects.organizationHref(projects.scopes[0])).toBe("/projects?organization=o1");
	const project = scoped(twoOrganizations, "/projects/p1");
	expect(project.organizationHref(project.scopes[1])).toBe("/organizations/o2");
});

test("places in an organization the person can't open form their own scope", () => {
	const me = { ...data.me, permissions: [] };
	const guest: DashboardData = {
		...twoOrganizations,
		me,
		organizations: [twoOrganizations.organizations[0]],
		workspaces: [data.workspaces[0]],
	};
	const shared = scoped(guest, "/", "", "o2");
	expect(shared.kind).toBe("shared");
	expect(shared.scopeName).toBe("Shared with you");
	expect(shared.organizationScope?.projects.map((item) => item.id)).toEqual(["p2", "p3"]);
	expect(shared.trail).toEqual([
		{
			kind: "shared",
			id: "o2",
			label: "Shared with you",
			href: "/?organization=o2",
		},
	]);
	expect(groupItems(shared)).toEqual([["personal-overview", "projects", "events"]]);
	expect(scoped(guest, "/account").organizationHref(shared.organizationScope!)).toBe("/?organization=o2");

	// With nothing but shared places there is no organization to name or switch, unless they are in several.
	const single = scoped(
		{
			...guest,
			organizations: [],
			workspaces: [],
			projects: [twoOrganizations.projects[1]],
		},
		"/",
	);
	expect(single.kind).toBe("instance");
	expect(single.scopeName).toBe("Payload Bay");
	expect(single.organizationScope?.projects).toHaveLength(1);
	const several = scoped({ ...guest, organizations: [], workspaces: [twoOrganizations.workspaces[1]] }, "/");
	expect(several.scopes.map((item) => item.name)).toEqual(["Shared with you: Other space", "Shared with you: Proj"]);
	expect(groupItems(several)).toEqual([["personal-overview", "projects", "organization", "events"]]);

	expect(
		scoped(
			{
				...guest,
				organizations: [],
				workspaces: [],
				projects: [],
			},
			"/",
		).organizationScope,
	).toBeUndefined();
});
