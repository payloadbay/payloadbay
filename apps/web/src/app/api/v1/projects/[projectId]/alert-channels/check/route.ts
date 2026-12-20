import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { alertChannelCheckInput } from "@contracts/flow-test";
import { checkConnectionUrl } from "@domain/flow-connections";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => checkConnectionUrl(pool, actor, uuid((await params).projectId), await readJson(request, alertChannelCheckInput)));
}
