import type { Pool, PoolClient } from "pg";
import { transaction } from "./db.ts";
import { requirePermission } from "./membership.ts";
import type { Actor } from "./authorization.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { flowDefinition, flowProblems, nodeSecrets, parseFlow, upgradeFlow, type FlowDefinition, type FlowProblem } from "../../contracts/src/flow.ts";
import { compileFlow, flowFromScripts, type FlowCompilation } from "../../script-sdk/src/flow/compiler.ts";
import { missingResources, secretsByName } from "./flow-connections.ts";
import { ensureGroupDrafts } from "./publication.ts";
import { pinSourceImports } from "./shared-code.ts";

type Stage = "ingress" | "processing";

const stages: Stage[] = ["ingress", "processing"];

type DraftRow = {
	stage: Stage;
	body: string;
	version: number;
	shared_bindings: Record<string, string>;
	secret_bindings: Record<string, string>;
};

export type FlowDraftSummary = { version: number; sharedBindings: Record<string, string>; secretBindings: Record<string, string> };

export type FlowState = {
	definition: FlowDefinition;
	/** The saved flow's version for `If-Match`; 0 when the route has no saved flow yet and the definition was read from its scripts. */
	version: number;
	/** True when the definition was derived from the route's scripts because no flow was saved yet. */
	converted: boolean;
	problems: FlowProblem[];
	/** The stage scripts the flow compiles to, with the lines that belong to each step. Empty when the flow has problems. */
	compiled: FlowCompilation | null;
	drafts: Record<Stage, FlowDraftSummary>;
};

async function endpointRow(db: Pool | PoolClient, id: string) {
	const row = (await db.query("SELECT * FROM payloadbay.endpoint WHERE id=$1", [id])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Ingress route unavailable");

	return row;
}

/** A route's flow, read from the saved flow or, before one was saved, from its two stage drafts. */
async function readFlow(db: Pool | PoolClient, endpoint: { id: string; forward_group_id: string | null }) {
	await ensureGroupDrafts(db, endpoint);
	const drafts = (await db.query("SELECT stage,body,version,shared_bindings,secret_bindings FROM payloadbay.draft WHERE endpoint_id=$1 ORDER BY stage", [endpoint.id])).rows as DraftRow[];
	if (drafts.length !== 2) throw new AppError("not_found", 404, "Draft unavailable");
	const saved = (await db.query("SELECT definition,version FROM payloadbay.flow_draft WHERE endpoint_id=$1", [endpoint.id])).rows[0] as { definition: unknown; version: number } | undefined;
	const stored = saved ? flowDefinition.safeParse(saved.definition) : undefined;
	const definition = upgradeFlow(stored?.success ? stored.data : flowFromScripts({ ingress: drafts.find((draft) => draft.stage === "ingress")!.body, processing: drafts.find((draft) => draft.stage === "processing")!.body }));

	return {
		definition,
		version: saved?.version ?? 0,
		converted: !stored?.success,
		drafts,
	};
}

function summarize(drafts: DraftRow[]): Record<Stage, FlowDraftSummary> {
	return Object.fromEntries(
		stages.map((stage) => {
			const draft = drafts.find((row) => row.stage === stage)!;

			return [stage, { version: draft.version, sharedBindings: draft.shared_bindings, secretBindings: draft.secret_bindings }];
		}),
	) as Record<Stage, FlowDraftSummary>;
}

function sameBindings(left: Record<string, string>, right: Record<string, string>) {
	const names = Object.keys(left);

	return names.length === Object.keys(right).length && names.every((name) => left[name] === right[name]);
}

/** The secrets one stage reads: those of the code and signature nodes that were compiled into it. */
function stageSecrets(flow: FlowDefinition, regions: { nodeId: string }[], body: string) {
	const coded = new Set(regions.map((region) => region.nodeId));
	const nodes = flow.nodes.filter((node) => coded.has(node.id) || (node.type === "verify" && body.includes(`case ${JSON.stringify(node.id)}:`)));

	return [...new Set(nodes.flatMap(nodeSecrets))];
}

export async function getFlow(pool: Pool, actor: Actor, endpointId: string): Promise<FlowState> {
	const endpoint = await endpointRow(pool, endpointId);
	await requirePermission(pool, actor, { type: "project", id: endpoint.project_id }, "code.read");
	const { definition, version, converted, drafts } = await readFlow(pool, endpoint);
	const problems = flowProblems(definition);
	const complete = !problems.length;
	problems.push(...(await missingResources(pool, endpoint.project_id, definition)));

	return {
		definition,
		version,
		converted,
		problems,
		compiled: complete ? compileFlow(definition, { allowNative: Boolean(endpoint.forward_group_id) }) : null,
		drafts: summarize(drafts),
	};
}

/**
 * Saves a route's flow. A flow that still has problems is saved as work in progress and leaves the stage drafts alone;
 * a complete flow is compiled and written into both stage drafts together with the secrets its nodes name, so publishing
 * uses the code the flow describes. The flow's own version guards against lost updates.
 */
export async function saveFlow(pool: Pool, actor: Actor, input: { endpointId: string; definition: unknown; expectedVersion: number }) {
	const parsed = parseFlow(input.definition);
	if (!parsed.flow) throw new AppError("invalid_flow", 400, "The flow isn't valid", { problems: parsed.problems });

	return transaction(pool, async (db) => {
		const endpoint = await endpointRow(db, input.endpointId);
		await requirePermission(db, actor, { type: "project", id: endpoint.project_id }, "code.edit");
		await db.query("SELECT id FROM payloadbay.endpoint WHERE id=$1 FOR UPDATE", [endpoint.id]);
		const current = await readFlow(db, endpoint);
		if (current.version !== input.expectedVersion) throw new AppError("version_conflict", 409, "The flow changed; reload before saving");
		const { problems } = parsed;
		// Store first and compile what was stored: jsonb reorders object keys, and publishing compiles the stored flow, so
		// compiling the request's own key order could produce drafts that publishing then calls out of date.
		const saved = (await db.query("INSERT INTO payloadbay.flow_draft(endpoint_id,definition) VALUES($1,$2::jsonb) ON CONFLICT(endpoint_id) DO UPDATE SET definition=EXCLUDED.definition,version=payloadbay.flow_draft.version+1,updated_at=clock_timestamp() RETURNING definition,version", [endpoint.id, JSON.stringify(parsed.flow)])).rows[0] as { definition: unknown; version: number };
		const flow = parseFlow(saved.definition).flow ?? parsed.flow;
		let compiled: FlowCompilation | null = null;
		let drafts = current.drafts;
		if (!problems.length) {
			compiled = compileFlow(flow, { allowNative: Boolean(endpoint.forward_group_id) });
			const updated: DraftRow[] = [];
			const secrets = await secretsByName(db, endpoint.project_id, [...new Set(flow.nodes.flatMap(nodeSecrets))]);
			for (const stage of stages) {
				const draft = current.drafts.find((row) => row.stage === stage)!;
				const body = compiled[stage].body;
				const bindings = /^\s*(?:import|export)\s/m.test(body) ? await pinSourceImports(db, actor, { type: "project", id: endpoint.project_id }, body, draft.shared_bindings) : {};
				// The nodes name their secrets, so the stage gets exactly those, each in its newest version.
				const used = stageSecrets(flow, compiled[stage].regions, body);
				const secretBindings = Object.fromEntries(used.flatMap((name) => (secrets.has(name) ? [[name, secrets.get(name)!]] : [])));
				if (body === draft.body && sameBindings(bindings, draft.shared_bindings) && sameBindings(secretBindings, draft.secret_bindings)) {
					updated.push(draft);
					continue;
				}

				const row = (await db.query("UPDATE payloadbay.draft SET body=$1,shared_bindings=$2::jsonb,secret_bindings=$5::jsonb,version=version+1 WHERE endpoint_id=$3 AND stage=$4 RETURNING stage,body,version,shared_bindings,secret_bindings", [body, JSON.stringify(bindings), endpoint.id, stage, JSON.stringify(secretBindings)])).rows[0] as DraftRow;
				updated.push(row);
			}

			drafts = updated;
		}

		return {
			version: saved.version,
			problems: [...problems, ...(await missingResources(db, endpoint.project_id, flow))],
			compiled,
			drafts: summarize(drafts),
		};
	});
}

/** Whether a route is edited as a flow, so its scripts may only change through the flow. */
export async function isFlowManaged(db: Pool | PoolClient, endpointId: string) {
	return Boolean((await db.query("SELECT 1 FROM payloadbay.flow_draft WHERE endpoint_id=$1", [endpointId])).rowCount);
}

/**
 * The checks publishing runs on a flow-managed route: the saved flow must be complete and the drafts must be the
 * scripts it compiles to. Returns the flow to record on the publication, or null for a route without a saved flow.
 */
export async function flowForPublication(db: PoolClient, endpoint: { id: string; project_id: string; forward_group_id: string | null }, drafts: { stage: string; body: string }[]) {
	const saved = (await db.query("SELECT definition FROM payloadbay.flow_draft WHERE endpoint_id=$1 FOR UPDATE", [endpoint.id])).rows[0] as { definition: unknown } | undefined;
	if (!saved) return null;
	const parsed = parseFlow(saved.definition);
	if (!parsed.flow) throw new AppError("flow_invalid", 422, "The saved flow can't be read; save it again", { problems: parsed.problems });
	if (parsed.problems.length) throw new AppError("flow_invalid", 422, "Fix the flow before publishing", { problems: parsed.problems });
	const compiled = compileFlow(parsed.flow, { allowNative: Boolean(endpoint.forward_group_id) });
	const missing = await missingResources(db, endpoint.project_id, parsed.flow);
	if (missing.length) throw new AppError("flow_invalid", 422, "Fix the flow before publishing", { problems: missing });
	for (const stage of stages) if (drafts.find((draft) => draft.stage === stage)?.body !== compiled[stage].body) throw new AppError("flow_out_of_date", 409, "Save the flow again before publishing");

	return parsed.flow;
}
