import type { RoutingAction, RoutingRule } from "@lib/routing";
import type { StatusDomain } from "@lib/status";

/**
 * The destination model shared by the project overview and the Destinations page.
 * A destination (API: target group) holds ordered targets and a strategy; a route forwards to one destination.
 */

export type Strategy = "single" | "broadcast";

export type RunnerState = "never_connected" | "connected" | "disconnected" | "delivery_failed";

export type Target = {
	id: string;
	groupId: string;
	name: string;
	kind: "http" | "runner";
	position: number;
	enabled: boolean;
	deliveryUrl: string | null;
	healthUrl: string | null;
	hasDeliveryHeaders: boolean;
	hasHealthHeaders: boolean;
	healthIntervalSeconds: number;
	healthTimeoutMs: number;
	deliveryTimeoutMs: number;
	runner?: {
		/** How a Runner serving several targets tells this one apart; null until set. */
		key: string | null;
		hasCredential: boolean;
		/** The token's credential; targets sharing one Runner share it. */
		credentialId: string | null;
		state: RunnerState;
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
		description: string;
	}
> = {
	single: {
		chip: "Failover",
		title: "Failover",
		sentence: "First healthy target by priority",
		description: "Each event goes to the first healthy target, in priority order.",
	},
	broadcast: {
		chip: "Send to all",
		title: "Send to all",
		sentence: "Every target, each retried on its own",
		description: "Each event goes to every target, and each one is retried on its own.",
	},
};

/** The status chip for a target's health: the Runner connection for Runner targets, the last check for HTTP targets. */
export function targetHealth(target: Target): { domain: StatusDomain; status: string } {
	if (!target.enabled) return { domain: "target", status: "disabled" };
	if (target.runner) return { domain: "runner", status: target.runner.state };
	if (!target.health.lastCheckedAt) return { domain: "target", status: "unknown" };

	return { domain: "target", status: target.health.healthy ? "healthy" : "unhealthy" };
}

/** A target that takes events right now. */
export function isHealthy(target: Target) {
	if (!target.enabled) return false;

	return target.runner ? target.runner.state === "connected" : target.health.healthy;
}

/** A target that should take events but can't: a dropped Runner or a failing health check. Off and never-checked targets aren't problems. */
export function hasProblem(target: Target) {
	if (!target.enabled) return false;
	if (target.runner) return target.runner.state === "disconnected" || target.runner.state === "delivery_failed";

	return Boolean(target.health.lastCheckedAt) && !target.health.healthy;
}

/** The target that receives events under Failover: the first healthy one by priority. */
export function receivingTarget(destination: Destination) {
	return destination.mode === "single" ? destination.targets.find(isHealthy) : undefined;
}

export function healthyCount(destination: Destination) {
	return destination.targets.filter(isHealthy).length;
}
