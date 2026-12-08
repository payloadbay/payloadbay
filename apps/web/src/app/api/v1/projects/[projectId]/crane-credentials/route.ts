import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { craneCredentialTargetsInput } from "@contracts/crane";
import { createProjectCraneCredential, listProjectCraneCredentials } from "@domain/crane";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => listProjectCraneCredentials(pool, actor, uuid((await params).projectId)));
}

export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => createProjectCraneCredential(pool, actor, uuid((await params).projectId), (await readJson(request, craneCredentialTargetsInput)).targetIds));
}
