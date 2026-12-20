import type { Page } from "@playwright/test";
import { database } from "../../packages/domain/src/db.ts";

type Stage = "ingress" | "processing";

type LegacyDraft = { body: string; sharedBindings?: Record<string, string>; secretBindings?: Record<string, string> };

/**
 * Gives a route the scripts a release before flows left it. The API takes no code any more, so the drafts are written
 * as the old releases stored them; the route then opens as the flow its scripts convert to.
 */
export async function writeLegacyScripts(endpointId: string, drafts: Partial<Record<Stage, LegacyDraft>>) {
	const pool = database(process.env.DATABASE_URL!);
	try {
		await pool.query("DELETE FROM payloadbay.flow_draft WHERE endpoint_id=$1", [endpointId]);
		for (const [stage, draft] of Object.entries(drafts) as [Stage, LegacyDraft][]) await pool.query("UPDATE payloadbay.draft SET body=$1,shared_bindings=COALESCE($2::jsonb,shared_bindings),secret_bindings=COALESCE($3::jsonb,secret_bindings),version=version+1 WHERE endpoint_id=$4 AND stage=$5", [draft.body, draft.sharedBindings ? JSON.stringify(draft.sharedBindings) : null, draft.secretBindings ? JSON.stringify(draft.secretBindings) : null, endpointId, stage]);
	} finally {
		await pool.end();
	}
}

/** Saves the flow a route opens with and publishes it, the way a route from before flows is published again. */
export async function publishOpenedFlow(page: Page, headers: Record<string, string>, endpointId: string, expectedVersion: number, note?: string) {
	const flow = (await (await page.request.get("/api/v1/endpoints/" + endpointId + "/flow")).json()) as { definition: unknown; version: number };
	const saved = await page.request.put("/api/v1/endpoints/" + endpointId + "/flow", { headers: { ...headers, "if-match": JSON.stringify(String(flow.version)) }, data: { definition: flow.definition } });
	if (saved.status() !== 200) throw new Error("Saving the flow failed: " + (await saved.text()));
	const drafts = ((await saved.json()) as { drafts: Record<Stage, { version: number }> }).drafts;

	return page.request.post("/api/v1/endpoints/" + endpointId + "/publications", { headers, data: { expectedVersion, draftVersions: { ingress: drafts.ingress.version, processing: drafts.processing.version }, note } });
}
