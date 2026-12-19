import { flowInput } from "@contracts/http-inputs";
import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid, version } from "@api/parameters";
import { getFlow, saveFlow } from "@domain/flow";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ endpointId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => getFlow(pool, actor, uuid((await params).endpointId)));
}

// A route without a saved flow reports version 0, and its first save sends that.
export async function PUT(request: Request, { params }: { params: Promise<{ endpointId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => saveFlow(pool, actor, { endpointId: uuid((await params).endpointId), ...(await readJson(request, flowInput)), expectedVersion: version(request, 0) }));
}
