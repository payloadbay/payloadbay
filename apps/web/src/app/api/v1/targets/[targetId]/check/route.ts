import { protectedRoute } from "@api/protected";
import { uuid } from "@api/parameters";
import { checkTargetNow } from "@domain/forwarding";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ targetId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => checkTargetNow(pool, actor, config.encryptionKey, uuid((await params).targetId)));
}
