/** Plain-language descriptions of routing rules and decisions, shared by the Targets page and the event inspector. */

export type RoutingCondition = {
	source: "header" | "route" | "body";
	field?: string;
	operator: "equals" | "not_equals" | "contains" | "exists";
	value?: string;
};

export type RoutingAction = { type: "first_healthy"; preferKind?: "crane" | "http" } | { type: "target"; target: string } | { type: "all" } | { type: "random_healthy"; targets?: string[] } | { type: "primary_copy"; primary: string; copies: string[] };

export type RoutingRule = { name?: string; when: RoutingCondition; then: RoutingAction };

const operatorText = {
	equals: "is",
	not_equals: "is not",
	contains: "contains",
	exists: "is present",
} as const;

export function describeCondition(condition: RoutingCondition) {
	const subject = condition.source === "route" ? "The route" : condition.source === "header" ? "The header " + (condition.field ?? "") : "The body field " + (condition.field ?? "");
	const value = condition.operator === "exists" ? "" : ' "' + (condition.value ?? "") + '"';

	return subject + " " + operatorText[condition.operator] + value;
}

export function describeAction(action: RoutingAction, nameOf: (id: string) => string) {
	switch (action.type) {
		case "first_healthy":
			return action.preferKind === "crane" ? "Send to the first healthy target, Crane targets first" : action.preferKind === "http" ? "Send to the first healthy target, web address targets first" : "Send to the first healthy target";
		case "target":
			return "Send to " + nameOf(action.target);
		case "all":
			return "Send to every target";
		case "random_healthy":
			return action.targets?.length ? "Send to one healthy target at random among " + action.targets.map(nameOf).join(", ") : "Send to one healthy target at random";
		case "primary_copy":
			return "Send to " + nameOf(action.primary) + " and a copy to " + action.copies.map(nameOf).join(", ");
	}
}

type Decision = {
	source: "rule" | "default" | "mode" | "script" | "connection";
	connection?: { id: string; name: string };
	ruleIndex: number | null;
	ruleName: string | null;
	action: string;
	targets: { name: string }[] | null;
	copies: { name: string }[];
	unresolved?: true;
	names?: string[];
};

/** What the routing decision stored with an event says, as one sentence. */
/** One sentence on why the event goes where it goes. `sent` false reads "Will be sent to" while nothing has been sent yet. */
export function routingSummary(decision: Decision, sent = true) {
	const verb = sent ? "Sent to " : "Will be sent to ";

	if (decision.connection) return "The flow sends a message through " + decision.connection.name;
	if (decision.source === "script") {
		if (decision.unresolved) return "The ingress script chose " + (decision.names ?? []).join(", ") + ". It is delivered once one of these targets exists.";

		return "The ingress script chose the target. " + verb + (decision.targets ?? []).map((target) => target.name).join(", ") + ".";
	}

	const why = decision.source === "rule" ? "Rule " + ((decision.ruleIndex ?? 0) + 1) + (decision.ruleName ? ' "' + decision.ruleName + '"' : "") + " matched" : decision.source === "default" ? "No rule matched, so the default action applied" : "No rule matched, so the destination's strategy applied";
	if (decision.unresolved) return why + ". A target will be picked at random once one is healthy.";
	const targets = decision.targets === null ? (decision.action === "first_healthy" ? "the first healthy target" : "every target") : decision.targets.map((target) => target.name).join(", ") || "no target";
	const copies = decision.copies.length ? ", with a copy to " + decision.copies.map((copy) => copy.name).join(", ") : "";

	return why + ". " + verb + targets + copies + ".";
}

/** Lowercase only the first letter, so a sentence can continue after "If" or "Otherwise:" without altering names or values. */
export function lowerFirst(text: string) {
	return text.charAt(0).toLowerCase() + text.slice(1);
}
