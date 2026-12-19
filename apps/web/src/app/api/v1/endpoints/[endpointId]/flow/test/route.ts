import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { flowTestInput } from "@contracts/flow-test";
import { compileSource, executeSource } from "@domain/executor-client";
import { testFlowRun } from "@domain/flow-testing";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ endpointId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => testFlowRun(pool, actor, uuid((await params).endpointId), await readJson(request, flowTestInput), config.encryptionKey, { compile: (input) => compileSource(config, input, request.signal), run: (options) => executeSource(config, { ...options, signal: request.signal }) }));
}
