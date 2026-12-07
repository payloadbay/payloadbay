export type ScopeType = "instance" | "organization" | "workspace" | "project" | "endpoint";

export type Scope = { type: ScopeType; id: string };

export type Module = {
	id: string;
	name: string;
	scope: Scope;
	originRevisionId: string | null;
	createdAt: string;
	source?: string;
};

export type Binding = {
	id: string;
	name: string;
	scope: Scope;
	stage: "ingress" | "processing";
	position: number;
	failurePolicy: "required" | "optional";
	overridePolicy: "allowed" | "forbidden";
	requiredAction: "retry" | "fail";
	enabled: boolean;
	version: number;
	editable: boolean;
	originBindingId: string | null;
	sharedBindings?: Record<string, string>;
	secretBindings?: Record<string, string>;
	body?: string;
};

export type HelperFile = {
	kind: "helper";
	key: string;
	name: string;
	scope: Scope;
	local: boolean;
	/** Newest revision; the list is newest first. */
	latest: Module;
	versions: number;
};

export type MiddlewareFile = {
	kind: "middleware";
	key: string;
	name: string;
	scope: Scope;
	local: boolean;
	binding: Binding;
	/** 1-based run position within its stage, inherited entries included. */
	order: number;
};

export type CodeFile = HelperFile | MiddlewareFile;

export const scopeTypeLabels: Record<ScopeType, string> = {
	instance: "Instance",
	organization: "Organization",
	workspace: "Workspace",
	project: "Project",
	endpoint: "Route",
};

export function sameScope(left: Scope, right: Scope) {
	return left.type === right.type && left.id === right.id;
}

/** One entry per helper name and scope, newest revision first, with its revision count. */
export function helperFiles(modules: Module[], scope: Scope): HelperFile[] {
	const files = new Map<string, HelperFile>();

	for (const revision of modules) {
		const key = "helper:" + revision.scope.type + ":" + revision.scope.id + ":" + revision.name;
		const existing = files.get(key);

		if (existing) existing.versions += 1;
		else
			files.set(key, {
				kind: "helper",
				key,
				name: revision.name,
				scope: revision.scope,
				local: sameScope(revision.scope, scope),
				latest: revision,
				versions: 1,
			});
	}

	return [...files.values()];
}

export function middlewareFiles(bindings: Binding[], stage: Binding["stage"]): MiddlewareFile[] {
	return bindings
		.filter((binding) => binding.stage === stage)
		.map((binding, index) => ({
			kind: "middleware",
			key: "middleware:" + binding.id,
			name: binding.name,
			scope: binding.scope,
			local: binding.editable,
			binding,
			order: index + 1,
		}));
}

export type FailureChoice = "required-retry" | "required-fail" | "optional";

export function failureChoice(failure: Binding["failurePolicy"], action: Binding["requiredAction"]): FailureChoice {
	return failure === "optional" ? "optional" : action === "fail" ? "required-fail" : "required-retry";
}

/** Plain-language failure behaviour, as shown in the middleware settings. */
export function failureLabel(stage: Binding["stage"], choice: FailureChoice) {
	if (choice === "optional") return "Skip and continue";
	if (stage === "ingress") return "Stop the request";

	return choice === "required-fail" ? "Stop and fail" : "Stop and retry";
}

export function ordinal(value: number) {
	const tens = value % 100;
	const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][value % 10] ?? "th");

	return value + suffix;
}
