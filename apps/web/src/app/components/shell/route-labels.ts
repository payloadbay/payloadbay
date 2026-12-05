export type BreadcrumbItem = { label: string; href?: string };

type Named = { id: string; name: string };

export type BreadcrumbInput = {
	pathname: string;
	organization?: Named;
	workspace?: Named;
	project?: Named;
	routeId?: string;
	routeName?: string;
	routeAddress: string;
	routeSection: string;
	routeSectionLabel?: string;
};

/** Page label for instance-level administration routes. */
export function administrationLabel(pathname: string) {
	if (pathname === "/admin/installation") return "Installation";
	if (pathname === "/admin/audit") return "Audit log";
	if (pathname === "/admin/jobs") return "Jobs and queues";
	if (pathname.startsWith("/admin/notification-channels/")) return "Notification module";
	if (pathname === "/admin/notification-channels") return "Notification modules";
	if (pathname === "/admin/email") return "Instance customization";

	return "Administration";
}

/** Label for a top-level page that is not inside an organization, workspace or project. */
function instancePageLabel(pathname: string) {
	if (pathname === "/organizations") return "Organizations";
	if (pathname === "/workspaces") return "Workspaces";
	if (pathname === "/projects") return "Projects";
	if (pathname === "/events") return "Events";
	if (pathname.startsWith("/account")) return "Account settings";

	return administrationLabel(pathname);
}

/**
 * The route-label ladder: ancestors come from the resolved scope, the final label from the
 * first matching path rule. Order matters; earlier rules win over later ones.
 */
export function buildBreadcrumbs({ pathname, organization, workspace, project, routeId, routeName, routeAddress, routeSection, routeSectionLabel }: BreadcrumbInput): BreadcrumbItem[] {
	const items: BreadcrumbItem[] = [{ label: "Overview", href: pathname === "/" ? undefined : "/" }];
	const scoped = Boolean(project || workspace || organization);

	if (organization) items.push({ label: organization.name, href: "/organizations/" + organization.id });
	if (workspace) items.push({ label: workspace.name, href: "/workspaces/" + workspace.id });
	if (project) items.push({ label: project.name, href: "/projects/" + project.id });

	if (routeId) {
		items.push({ label: routeName ?? "Ingress route", href: routeAddress });
		items.push({ label: routeSection === "middleware" ? "Middleware" : (routeSectionLabel ?? "Scripts") });
	} else if (pathname.endsWith("/members")) items.push({ label: project ? "Project members" : workspace ? "Workspace members" : organization ? "Organization members" : "Instance members" });
	else if (project && pathname.endsWith("/targets")) items.push({ label: "Delivery targets" });
	else if (pathname.endsWith("/audit")) items.push({ label: "Audit log" });
	else if (pathname.endsWith("/usage")) items.push({ label: "Usage and limits" });
	else if (organization && pathname.endsWith("/security")) items.push({ label: "Security" });
	else if (pathname.endsWith("/api-keys")) items.push({ label: organization ? "API keys" : "Personal API keys" });
	else if (pathname.startsWith("/code/")) items.push({ label: scoped ? "Code and middleware" : "Shared code" });
	else if (pathname.endsWith("/protection")) items.push({ label: "Request protection" });
	else if (pathname.endsWith("/notifications")) items.push({ label: scoped ? "Notification rules" : "Notification settings" });
	else if (pathname.startsWith("/admin/notification-channels/")) {
		items.push({ label: "Notification modules", href: "/admin/notification-channels" });
		items.push({ label: administrationLabel(pathname) });
	} else if (!scoped && pathname !== "/") items.push({ label: instancePageLabel(pathname) });

	if (items.length > 1) items[items.length - 1].href = undefined;

	return items;
}
