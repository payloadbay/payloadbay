import { protectedRoute } from "@api/protected";
import { uuid } from "@api/parameters";
import { listSecretRoutes } from "@domain/secret-rotation";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ secretId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => listSecretRoutes(pool, actor, uuid((await params).secretId)));
}
