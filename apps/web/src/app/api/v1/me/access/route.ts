import { protectedRoute } from "@api/protected";
import { listOwnAccess } from "@domain/membership";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	return protectedRoute(request, async ({ pool }, actor) => listOwnAccess(pool, actor));
}
