import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { runnerCredentialTargetsInput } from "@contracts/runner";
import { addRunnerCredentialTargets } from "@domain/runner";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ credentialId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => addRunnerCredentialTargets(pool, actor, uuid((await params).credentialId), (await readJson(request, runnerCredentialTargetsInput)).targetIds));
}
