import { protectedRoute } from "@api/protected";
import { uuid, version } from "@api/parameters";
import { readJson } from "@api/handler";
import { endpointDeliveryInput } from "@contracts/http-inputs";
import { endpointFor, endpointHasHistory, deleteEndpoint, updateEndpointDelivery } from "@domain/endpoints";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ endpointId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => {
		const { endpoint: e, permissions } = await endpointFor(pool, actor, uuid((await params).endpointId));
		const configurable = permissions.includes("endpoints.configure");

		return {
			id: e.id,
			projectId: e.project_id,
			name: e.name,
			slug: e.slug,
			paused: e.paused,
			priority: e.priority,
			deliveryTtlSeconds: e.delivery_ttl_seconds ?? null,
			forwardGroupId: e.forward_group_id ?? null,
			forwardGroupName: e.forward_group_name ?? null,
			version: e.config_version,
			activePublicationId: e.active_publication_id,
			permissions,
			...(configurable ? { ingressUrl: new URL("/ingress/" + e.ingress_key, config.publicUrl).href, deletable: !(await endpointHasHistory(pool, e.id)) } : {}),
		};
	});
}

export async function PATCH(request: Request, { params }: { params: Promise<{ endpointId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => updateEndpointDelivery(pool, actor, { id: uuid((await params).endpointId), ...(await readJson(request, endpointDeliveryInput)), expectedVersion: version(request) }));
}

export async function DELETE(request: Request, { params }: { params: Promise<{ endpointId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => deleteEndpoint(pool, actor, uuid((await params).endpointId), version(request)));
}
