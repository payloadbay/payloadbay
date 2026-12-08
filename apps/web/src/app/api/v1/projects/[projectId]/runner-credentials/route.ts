import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { runnerCredentialTargetsInput } from "@contracts/runner";
import { createProjectRunnerCredential, listProjectRunnerCredentials } from "@domain/runner";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => listProjectRunnerCredentials(pool, actor, uuid((await params).projectId)));
}

export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => createProjectRunnerCredential(pool, actor, uuid((await params).projectId), (await readJson(request, runnerCredentialTargetsInput)).targetIds));
}
