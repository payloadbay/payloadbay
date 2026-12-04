import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { targetInput } from "@contracts/forwarding";
import { addTarget } from "@domain/forwarding";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ groupId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => addTarget(pool, actor, config.encryptionKey, uuid((await params).groupId), await readJson(request, targetInput)));
}
