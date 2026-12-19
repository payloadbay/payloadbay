import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { flowMessageTestInput } from "@contracts/flow-test";
import { testFlowMessage } from "@domain/flow-connections";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ endpointId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => testFlowMessage(pool, actor, uuid((await params).endpointId), await readJson(request, flowMessageTestInput), config.encryptionKey));
}
