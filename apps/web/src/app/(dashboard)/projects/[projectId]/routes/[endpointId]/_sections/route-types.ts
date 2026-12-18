import type { Permission } from "@contracts/permissions";
import type { BodyFormat } from "@components/http-request-editor";
import type { CompilationDiagnostic } from "@contracts/compilation";
import { upgradeFlow, type FlowDefinition, type FlowProblem } from "@contracts/flow";
import { flowFromScripts, type FlowCompilation } from "@sdk/flow/compiler";

export type Stage = "ingress" | "processing";

export const stages: Stage[] = ["ingress", "processing"];

export const stageNames: Record<Stage, string> = { ingress: "Ingress", processing: "Processing" };

export type Draft = {
	body: string;
	version: number;
	shared_bindings: Record<string, string>;
	secret_bindings: Record<string, string>;
};

export type Drafts = Record<Stage, Draft>;

/** What a draft holds, without its stored version: enough to write it back. */
export type DraftSource = Record<Stage, Pick<Draft, "body" | "shared_bindings" | "secret_bindings">>;

/** What "Reset draft to vN" restores: the drafts and, when the version was published from a flow, that flow. */
export type DraftReset = DraftSource & { flow: FlowDefinition | null };

/** A route's saved flow as `GET /endpoints/{id}/flow` returns it. */
export type FlowState = {
	definition: FlowDefinition;
	/** For `If-Match`; 0 until a flow was saved (the definition then comes from the route's scripts). */
	version: number;
	converted: boolean;
	problems: FlowProblem[];
	compiled: FlowCompilation | null;
	drafts: Record<Stage, { version: number; sharedBindings: Record<string, string>; secretBindings: Record<string, string> }>;
};

/** What `PUT /endpoints/{id}/flow` answers. */
export type FlowSaveResult = Omit<FlowState, "definition" | "converted">;

/** The flow as the page holds it: what is saved, what is being edited, and the commands. */
export type FlowWorkspace = {
	state: FlowState;
	definition: FlowDefinition;
	dirty: boolean;
	setDefinition: (update: FlowDefinition | ((previous: FlowDefinition) => FlowDefinition)) => void;
	/**
	 * Saves the edited flow; resolves to the stored result, or null when it wasn't stored. `quiet` is for autosave:
	 * the failure is thrown instead of shown as a toast, so the editor can show it and retry.
	 */
	save: (options?: { quiet?: boolean }) => Promise<FlowSaveResult | null>;
	/** Whether the canvas holds edits that aren't stored yet, read at the moment of the call. */
	changed: () => boolean;
};

/** Why the last Publish failed, kept next to the button until the next try. */
export type PublishFailure = { code: string; message: string; diagnostics: CompilationDiagnostic[] };

export type Route = {
	paused: boolean;
	id: string;
	projectId: string;
	name: string;
	/** The route key that routing rules test. */
	slug?: string;
	version: number;
	activePublicationId: string | null;
	permissions: Permission[];
	ingressUrl?: string;
	/** False when the route has history or related settings, so it can only be paused. Only for people who may configure it. */
	deletable?: boolean;
	forwardGroupId?: string | null;
	forwardGroupName?: string | null;
	/** Time to live of the route's events in seconds; null when they never expire. */
	deliveryTtlSeconds?: number | null;
};

export type Publication = {
	id: string;
	created_at: string;
	created_by?: string;
	created_by_name?: string | null;
	note?: string | null;
	version_number: number;
	active: boolean;
	archived: boolean;
};

/** Source of one published version, as returned by `GET /publications?id=`. */
export type PublishedSource = {
	id: string;
	ingress_body: string;
	processing_body: string;
	shared_versions: Partial<Record<Stage, { secrets?: Record<string, string>; modules?: Record<string, string> }>>;
	/** Secrets rotated since this version was published; making it current uses these newer versions. */
	replaced_secrets?: {
		from: string;
		id: string;
		name: string;
		version: number;
	}[];
	/** The flow this version was published from; null for versions published from scripts alone. */
	flow_definition?: FlowDefinition | null;
};

/** The flow of a published version; a version published from scripts alone is converted, as its draft was. */
export const publishedFlowOf = (source: PublishedSource): FlowDefinition => upgradeFlow(source.flow_definition ?? flowFromScripts({ ingress: source.ingress_body, processing: source.processing_body }));

/** The drafts (and flow) a published version was made from, for resetting the draft to it. */
export function publishedDrafts(source: PublishedSource): DraftReset {
	return {
		ingress: { body: source.ingress_body, shared_bindings: source.shared_versions.ingress?.modules ?? {}, secret_bindings: source.shared_versions.ingress?.secrets ?? {} },
		processing: { body: source.processing_body, shared_bindings: source.shared_versions.processing?.modules ?? {}, secret_bindings: source.shared_versions.processing?.secrets ?? {} },
		flow: source.flow_definition ?? null,
	};
}

/** Pins after the stored draft changed elsewhere: the stored ones, except where the user edited a pin here. */
export function mergePins(local: Record<string, string>, saved: Record<string, string>, stored: Record<string, string>) {
	const next = { ...stored };
	for (const name of new Set([...Object.keys(local), ...Object.keys(saved)])) {
		if (local[name] === saved[name]) continue;
		if (name in local) next[name] = local[name];
		else delete next[name];
	}

	return next;
}

/** The stored draft with the edits the user hasn't saved yet. */
export function mergeDraft(local: Draft, saved: Draft, stored: Draft): Draft {
	return {
		...stored,
		body: local.body === saved.body ? stored.body : local.body,
		shared_bindings: JSON.stringify(local.shared_bindings) === JSON.stringify(saved.shared_bindings) ? stored.shared_bindings : local.shared_bindings,
		secret_bindings: mergePins(local.secret_bindings, saved.secret_bindings, stored.secret_bindings),
	};
}

/** Secret names a script reads as `ctx.secrets.NAME`, so a missing one can be named before publishing. */
export function secretsRead(body: string): string[] {
	const names = new Set<string>();
	for (const match of body.matchAll(/ctx\.secrets(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\s*\])/g)) names.add(match[1] ?? match[2]);

	return [...names].sort();
}

/** Secrets each stage reads but has no value for in the draft. */
export function missingSecrets(drafts: Pick<Record<Stage, Pick<Draft, "body" | "secret_bindings">>, Stage>): { stage: Stage; name: string }[] {
	return stages.flatMap((stage) =>
		secretsRead(drafts[stage].body)
			.filter((name) => !(name in drafts[stage].secret_bindings))
			.map((name) => ({ stage, name })),
	);
}

/** What differs between the saved draft and the current version. */
export type DraftChanges = {
	stages: Stage[];
	secrets: string[];
	count: number;
};

/** Everything the sections share: the loaded route, its drafts and the commands that change them. */
export type RouteWorkspace = {
	projectId: string;
	endpointId: string;
	projectName: string | null;
	route: Route;
	drafts: Drafts | null;
	savedDrafts: Drafts | null;
	/** The saved drafts exactly as stored, for comparing with published source. */
	savedSource: Drafts | null;
	history: Publication[];
	current: PublishedSource | null;
	changes: DraftChanges | null;
	dirty: boolean;
	busy: boolean;
	diagnostics: CompilationDiagnostic[];
	/** The last Publish failure, shown in the publish dialog. */
	publishError: PublishFailure | null;
	/** False when this installation can't run scripts; Run test and Publish say so instead of failing. */
	scriptsEnabled: boolean;
	can: (permission: Permission) => boolean;
	setDrafts: (update: (previous: Drafts) => Drafts) => void;
	/** Saves the draft; resolves to whether it was stored. */
	save: (allStages?: boolean, stage?: Stage) => Promise<boolean>;
	/** Saves both drafts and publishes them; resolves to whether a new version went live. */
	publish: (note?: string) => Promise<boolean>;
	/** Replaces both drafts (and the flow) and resolves to what they held before, for Undo. */
	writeDrafts: (next: DraftReset) => Promise<DraftReset | null>;
	/** The route's flow; null while it can't be read. */
	flow: FlowWorkspace | null;
	reload: () => Promise<void>;
	/** Like `reload`, but keeps script edits that aren't saved yet. */
	refresh: () => Promise<void>;
	setRoute: (update: (previous: Route) => Route) => void;
	setHistory: (history: Publication[]) => void;
};

/** Compares the saved draft with the current publication's source. */
export function draftChanges(saved: Drafts, current: PublishedSource | null): DraftChanges {
	if (!current) return { stages: [...stages], secrets: [], count: 2 };

	const changedStages = stages.filter((stage) => saved[stage].body !== current[`${stage}_body`]);
	const names = new Set<string>();

	for (const stage of stages) {
		const before = current.shared_versions[stage]?.secrets ?? {};
		const after = saved[stage].secret_bindings;

		for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[key] !== after[key]) names.add(key);
	}

	return { stages: changedStages, secrets: [...names].sort(), count: changedStages.length + names.size };
}

/** The request the Playground sends: its body, method and how the body is written. */
export type SampleRequest = { body: string; method: string; format: BodyFormat };

export const defaultSampleRequest: SampleRequest = {
	body: JSON.stringify({ type: "purchase.completed", data: { orderId: "demo-001", amount: 4900, currency: "EUR" } }, null, 2),
	method: "POST",
	format: "json",
};
