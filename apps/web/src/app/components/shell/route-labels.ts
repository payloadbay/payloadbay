/**
 * Page labels for the scope bar. Pages with a sidebar item take the item's label (see `navigation-model.ts`),
 * so the sidebar, the scope bar and search can't drift apart. These rules cover the few pages without one.
 */

/** Page label for instance-level administration routes. */
export function administrationLabel(pathname: string) {
	if (pathname === "/admin/members") return "Members";
	if (pathname === "/admin/installation") return "Installation";
	if (pathname === "/admin/audit") return "Audit log";
	if (pathname === "/admin/jobs") return "Jobs and queues";
	if (pathname === "/admin/notification-channels/smtp") return "Email";
	if (pathname === "/admin/notification-channels/new") return "New channel";
	if (pathname.startsWith("/admin/notification-channels/")) return "Notification channel";
	if (pathname === "/admin/notification-channels") return "Notification channels";
	if (pathname === "/admin/email") return "Instance customization";

	return "Administration";
}

/** The trailing crumb for a page that has no sidebar item, and the list it belongs to. */
export function extraPageLabel(pathname: string): { label: string; parent?: { label: string; href: string } } | undefined {
	const crane = pathname.match(/^\/projects\/([^/]+)\/targets\/cranes\/([^/]+)$/);
	if (crane) return { label: crane[2] === "new" ? "Connect a Crane" : "Crane", parent: { label: "Destinations", href: "/projects/" + crane[1] + "/targets" } };
	if (!pathname.startsWith("/admin")) return undefined;
	if (pathname.startsWith("/admin/notification-channels/")) return { label: administrationLabel(pathname), parent: { label: "Notification channels", href: "/admin/notification-channels" } };

	return { label: administrationLabel(pathname) };
}
