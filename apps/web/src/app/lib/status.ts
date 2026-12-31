/**
 * The one status vocabulary. Every status label and color in the UI comes from
 * here, so a state has one name everywhere (see docs/contributing/ui-ux-rules.md,
 * "Status, numbers and time").
 *
 * Colors: success = done, warning = needs a look or is retrying, danger = failed,
 * accent = in progress, default = waiting or off.
 */
export type StatusColor = "default" | "accent" | "success" | "warning" | "danger";

export type StatusEntry = { label: string; color: StatusColor; description?: string };

const entry = (label: string, color: StatusColor, description?: string): StatusEntry => ({ label, color, description });

/** An event shows the furthest stage it reached. */
export const eventStatus = {
	queued: entry("Queued", "default"),
	held: entry("Held", "warning", "The route is paused. It's sent when delivery resumes."),
	waiting: entry("Waiting for a target", "warning", "No target can take it yet. It's sent as soon as one can."),
	running: entry("Processing", "accent"),
	delivering: entry("Delivering", "accent"),
	pending: entry("Delivering", "accent"),
	retry_wait: entry("Retrying", "warning", "Delivery failed and is tried again automatically."),
	retry_wait_target: entry("Retrying", "warning", "Delivery to this target failed and is tried again automatically."),
	delivered: entry("Delivered", "success"),
	succeeded: entry("Completed", "success", "The handler finished with nothing to deliver."),
	partial: entry("Partially delivered", "warning", "At least one target didn't receive it."),
	failed: entry("Failed", "danger"),
	delivery_failed: entry("Failed", "danger"),
	failed_terminal: entry("Failed", "danger"),
	interrupted: entry("Failed", "danger", "Processing stopped before it finished."),
	reject: entry("Rejected", "warning", "Request protection rejected it."),
	respondOnly: entry("Response only", "default", "The route answered without processing."),
	error: entry("Ingress failed", "danger"),
	accept: entry("Accepted", "default"),
} satisfies Record<string, StatusEntry>;

/** A script run (execution) or a delivery attempt. */
export const runStatus = {
	queued: entry("Queued", "default"),
	running: entry("Processing", "accent"),
	delivering: entry("Delivering", "accent"),
	retry_wait: entry("Retrying", "warning"),
	passed: entry("Passed through", "default", "Nothing in the flow changes the request, so it is delivered as received."),
	succeeded: entry("Completed", "success"),
	delivered: entry("Delivered", "success"),
	failed: entry("Failed", "danger"),
	failed_terminal: entry("Failed", "danger"),
	interrupted: entry("Failed", "danger"),
} satisfies Record<string, StatusEntry>;

/** What an organization pays for on a hosted instance. */
export const subscriptionStatus = {
	active: entry("Active", "success"),
	trialing: entry("Trial", "accent"),
	past_due: entry("Payment failed", "danger", "The payment is tried again. The plan stays until then."),
	scheduled_cancel: entry("Canceled", "warning", "The plan stays until the end of the paid period."),
} satisfies Record<string, StatusEntry>;

/** A background job in instance administration. */
export const jobStatus = {
	queued: entry("Queued", "default"),
	running: entry("Processing", "accent"),
	succeeded: entry("Completed", "success"),
	failed: entry("Failed", "danger"),
	expired: entry("Expired", "warning"),
} satisfies Record<string, StatusEntry>;

/** A Crane target's connection. */
export const craneStatus = {
	never_connected: entry("Not connected yet", "default"),
	connected: entry("Connected", "success"),
	disconnected: entry("Disconnected", "danger"),
	delivery_failed: entry("Paused", "warning", "Paused after a failed delivery."),
} satisfies Record<string, StatusEntry>;

/** An HTTP target's last health check. */
export const targetHealth = {
	healthy: entry("Healthy", "success"),
	unhealthy: entry("Failing", "danger"),
	unknown: entry("Not checked yet", "default"),
	disabled: entry("Off", "default"),
} satisfies Record<string, StatusEntry>;

/** An instance service (executor, database, mail). */
export const serviceStatus = {
	ready: entry("Healthy", "success"),
	degraded: entry("Degraded", "warning"),
	not_ready: entry("Down", "danger"),
	disabled: entry("Off", "default"),
	unavailable: entry("Unavailable", "danger"),
} satisfies Record<string, StatusEntry>;

/** Real-time updates. "Live" means only this. */
export const liveStatus = {
	connecting: entry("Connecting…", "default"),
	connected: entry("Live", "success"),
	reconnecting: entry("Reconnecting…", "warning"),
	offline: entry("Not live", "default"),
	paused: entry("Paused", "default"),
} satisfies Record<string, StatusEntry>;

/** A route's published version. */
export const publicationStatus = {
	current: entry("Current", "success"),
	published: entry("Current", "success"),
	draft: entry("Draft", "default"),
	archived: entry("Archived", "default"),
	paused: entry("Paused", "warning"),
} satisfies Record<string, StatusEntry>;

/** Members, invitations and API keys. */
export const accessStatus = {
	active: entry("Active", "success"),
	pending: entry("Invited", "accent"),
	expired: entry("Expired", "warning"),
	revoked: entry("Revoked", "default"),
	cancelled: entry("Cancelled", "default"),
} satisfies Record<string, StatusEntry>;

/** Things that can be switched off without being deleted (notification modules, rules). */
export const toggleStatus = {
	active: entry("Active", "success"),
	paused: entry("Paused", "warning"),
} satisfies Record<string, StatusEntry>;

/** What happened to a test alert in one channel. */
export const alertTestStatus = {
	sent: entry("Sent", "success"),
	failed: entry("Failed", "danger"),
} satisfies Record<string, StatusEntry>;

/** Alert and notification severity. */
export const severityStatus = {
	info: entry("Info", "default"),
	warning: entry("Warning", "warning"),
	critical: entry("Error", "danger"),
	error: entry("Error", "danger"),
} satisfies Record<string, StatusEntry>;

/**
 * HTTP status codes and delivery errors, one color scale everywhere: 2xx success, 3xx default, 4xx warning, 5xx and
 * connection errors danger. Look up a code with `httpStatus()`.
 */
export const httpStatus = {
	success: entry("Success", "success"),
	redirect: entry("Redirect", "default"),
	client: entry("Client error", "warning"),
	server: entry("Server error", "danger"),
	network: entry("No response", "danger"),
	pending: entry("Pending", "default"),
} satisfies Record<string, StatusEntry>;

export const statusDictionary = {
	event: eventStatus,
	run: runStatus,
	job: jobStatus,
	crane: craneStatus,
	target: targetHealth,
	service: serviceStatus,
	live: liveStatus,
	subscription: subscriptionStatus,
	publication: publicationStatus,
	access: accessStatus,
	toggle: toggleStatus,
	alertTest: alertTestStatus,
	severity: severityStatus,
	http: httpStatus,
} as const;

export type StatusDomain = keyof typeof statusDictionary;

/** Looks up a status; unknown values fall back to a neutral chip with a readable label. */
export function resolveStatus(domain: StatusDomain, status: string | null | undefined): StatusEntry {
	const table = statusDictionary[domain] as Record<string, StatusEntry>;
	const found = status ? table[status] : undefined;

	if (found) return found;

	const label = (status ?? "Unknown").replace(/[_-]+/g, " ");

	return entry(label.charAt(0).toUpperCase() + label.slice(1), "default");
}

/** Statuses that need attention (used for "Needs attention" quick tabs). */
export const needsAttention = new Set(["failed", "delivery_failed", "failed_terminal", "interrupted", "partial", "retry_wait", "retry_wait_target", "waiting", "error"]);

/** The `http` status key and label of a response code or connection error. */
export function httpStatusOf(code: number | null | undefined, error?: string | null): { key: keyof typeof httpStatus; label: string } {
	if (code) {
		const key = code >= 200 && code < 300 ? "success" : code < 400 && code >= 300 ? "redirect" : code < 500 && code >= 400 ? "client" : "server";

		return { key, label: `HTTP ${code}` };
	}

	return error ? { key: "network", label: "No response" } : { key: "pending", label: "Pending" };
}
