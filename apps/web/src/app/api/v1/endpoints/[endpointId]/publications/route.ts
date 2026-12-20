import { publicationInput, activationInput } from "@contracts/http-inputs";
import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { endpointFor } from "@domain/endpoints";
import { isFlowManaged } from "@domain/flow";
import { publish, activatePublication, archivePublication } from "@domain/publication";
import { replacedSecrets } from "@domain/secret-rotation";
import { compileSource } from "@domain/executor-client";
import { recordedName } from "@contracts/account";
import { AppError } from "@contracts/errors";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ endpointId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => {
		const endpointId = uuid((await params).endpointId);
		const input = await readJson(request, publicationInput);
		// A route is built as a flow; one that still runs scripts from before flows needs its flow saved once.
		await endpointFor(pool, actor, endpointId, "metadata.read");
		if (!(await isFlowManaged(pool, endpointId))) throw new AppError("flow_required", 422, "Save the route's flow before publishing");

		return publish(pool, actor, { ...input, endpointId, compile: (source) => compileSource(config, source, request.signal) });
	});
}

export async function PATCH(request: Request, { params }: { params: Promise<{ endpointId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => {
		const input = { ...(await readJson(request, activationInput)), endpointId: uuid((await params).endpointId) };

		return input.archived === undefined ? activatePublication(pool, actor, input) : archivePublication(pool, actor, { ...input, archived: input.archived });
	});
}

export async function GET(request: Request, { params }: { params: Promise<{ endpointId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => {
		const endpointId = uuid((await params).endpointId);
		const id = new URL(request.url).searchParams.get("id");
		await endpointFor(pool, actor, endpointId, id ? "code.read" : "metadata.read");
		if (!id)
			return (
				await pool.query(
					'SELECT p.id,p.created_at,p.dependency_digest,p.created_by,u.name AS created_by_name,p.note,row_number() OVER (ORDER BY p.created_at,p.id)::int AS version_number,p.id=ep.active_publication_id AS active,a.publication_id IS NOT NULL AS archived FROM payloadbay.publication p JOIN payloadbay.endpoint ep ON ep.id=p.endpoint_id LEFT JOIN payloadbay.publication_archive a ON a.publication_id=p.id LEFT JOIN auth."user" u ON u.id=p.created_by WHERE p.endpoint_id=$1 ORDER BY p.created_at DESC,p.id DESC LIMIT 200',
					[endpointId],
				)
			).rows.map((row) => ({ ...row, created_by_name: recordedName(row.created_by, row.created_by_name) }));
		const rows = (
			await pool.query(
				"SELECT p.id,p.endpoint_id,p.shared_versions,p.effective_bindings,p.flow_definition,CASE WHEN i.sdk_version='native' THEN '' ELSE i.body END AS ingress_body,CASE WHEN i.sdk_version='native' THEN '' ELSE i.bundle END AS ingress_bundle,CASE WHEN s.sdk_version='native' THEN '' ELSE s.body END AS processing_body,CASE WHEN s.sdk_version='native' THEN '' ELSE s.bundle END AS processing_bundle FROM payloadbay.publication p JOIN payloadbay.stage_revision i ON i.id=p.ingress_revision_id JOIN payloadbay.stage_revision s ON s.id=p.processing_revision_id WHERE p.id=$1 AND p.endpoint_id=$2",
				[uuid(id), endpointId],
			)
		).rows;
		if (!rows.length) throw new AppError("not_found", 404, "Publication unavailable");

		const { endpoint_id, effective_bindings, ...publication } = rows[0];
		const { used } = await replacedSecrets(pool, { ...publication, endpoint_id, effective_bindings });

		// Secrets rotated since: making this version current uses their newer version, so its pins can't be read as they are.
		return { ...publication, replaced_secrets: [...used].map(([from, next]) => ({ from, ...next })) };
	});
}
