import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { targetTestInput } from "@contracts/flow-test";
import { sendTestEvent } from "@domain/forwarding";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ targetId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => sendTestEvent(pool, actor, config.encryptionKey, uuid((await params).targetId), request.headers.has("content-type") ? await readJson(request, targetTestInput) : undefined));
}
