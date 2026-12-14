import type { Permission } from "@contracts/permissions";
import type { CompilationDiagnostic } from "@contracts/compilation";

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
	version_number: number;
	active: boolean;
	archived: boolean;
};

/** Source of one published version, as returned by `GET /publications?id=`. */
export type PublishedSource = {
	id: string;
	ingress_body: string;
	processing_body: string;
	shared_versions: Partial<Record<Stage, { secrets?: Record<string, string> }>>;
};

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
	can: (permission: Permission) => boolean;
	setDrafts: (update: (previous: Drafts) => Drafts) => void;
	save: (allStages?: boolean, stage?: Stage) => Promise<void>;
	publish: () => Promise<void>;
	reload: () => Promise<void>;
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
