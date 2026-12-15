import type { RoutingAction, RoutingRule } from "@lib/routing";
import type { StatusDomain } from "@lib/status";

/**
 * The destination model shared by the project overview and the Destinations page.
 * A destination (API: target group) holds ordered targets and a strategy; a route forwards to one destination.
 */

export type Strategy = "single" | "broadcast";

export type CraneState = "never_connected" | "connected" | "disconnected" | "delivery_failed";

export type Target = {
	id: string;
	groupId: string;
	name: string;
	kind: "http" | "crane";
	position: number;
	enabled: boolean;
	deliveryUrl: string | null;
	healthUrl: string | null;
	hasDeliveryHeaders: boolean;
	hasHealthHeaders: boolean;
	healthIntervalSeconds: number;
	healthTimeoutMs: number;
	deliveryTimeoutMs: number;
	crane?: {
		hasCredential: boolean;
		/** The token's credential; targets sharing one Crane share it. */
		credentialId: string | null;
		state: CraneState;
		lastSeenAt: string | null;
	};
	health: {
		healthy: boolean;
		lastCheckedAt: string | null;
		lastStatus: number | null;
		lastError: string | null;
	};
};

export type Destination = {
	id: string;
	name: string;
	maxWaitSeconds: number;
	mode: Strategy;
	routingRules: RoutingRule[];
	defaultAction: RoutingAction | null;
	version: number;
	targets: Target[];
};

export const strategyLabels: Record<
	Strategy,
	{
		chip: string;
		title: string;
		sentence: string;
	}
> = {
	single: {
		chip: "Failover",
		title: "Failover",
		sentence: "First healthy target by priority",
	},
	broadcast: {
		chip: "Send to all",
		title: "Send to all",
		sentence: "Every target, each retried on its own",
	},
};

/** The status chip for a target's health: the Crane connection for Crane targets, the last check for HTTP targets. */
export function targetHealth(target: Target): { domain: StatusDomain; status: string } {
	if (!target.enabled) return { domain: "target", status: "disabled" };
	if (target.crane) return { domain: "crane", status: target.crane.state };
	if (!target.health.lastCheckedAt) return { domain: "target", status: "unknown" };

	return { domain: "target", status: target.health.healthy ? "healthy" : "unhealthy" };
}

/** A target that takes events right now. */
export function isHealthy(target: Target) {
	if (!target.enabled) return false;

	return target.crane ? target.crane.state === "connected" : target.health.healthy;
}

/** A target that should take events but can't: a dropped Crane or a failing health check. Off and never-checked targets aren't problems. */
export function hasProblem(target: Target) {
	if (!target.enabled) return false;
	if (target.crane) return target.crane.state === "disconnected" || target.crane.state === "delivery_failed";

	return Boolean(target.health.lastCheckedAt) && !target.health.healthy;
}

/** The target that receives events under Failover: the first healthy one by priority. */
export function receivingTarget(destination: Destination) {
	return destination.mode === "single" ? destination.targets.find(isHealthy) : undefined;
}

export function healthyCount(destination: Destination) {
	return destination.targets.filter(isHealthy).length;
}

/** The id of a destination's card on the Destinations page. */
export function destinationAnchor(destinationId: string) {
	return "destination-" + destinationId;
}

/** A link straight to one destination's card, which scrolls to it and highlights it. */
export function destinationHref(projectId: string, destinationId: string) {
	return "/projects/" + projectId + "/targets#" + destinationAnchor(destinationId);
}

/** A destination that can deliver: it has at least one target that is turned on. */
export function canDeliver(destination: Destination) {
	return destination.targets.some((target) => target.enabled);
}
