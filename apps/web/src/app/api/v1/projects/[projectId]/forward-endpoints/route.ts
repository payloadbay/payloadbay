import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { forwardEndpointInput } from "@contracts/forwarding";
import { createForwardEndpoint } from "@domain/forwarding";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => createForwardEndpoint(pool, actor, { projectId: uuid((await params).projectId), ...(await readJson(request, forwardEndpointInput)) }));
}
