import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { craneCredentialCreateInput } from "@contracts/crane";
import { createProjectCraneCredential, listProjectCraneCredentials } from "@domain/crane";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => listProjectCraneCredentials(pool, actor, uuid((await params).projectId)));
}

export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => {
		const input = await readJson(request, craneCredentialCreateInput);

		return createProjectCraneCredential(pool, actor, uuid((await params).projectId), input.targetIds, { name: input.name, move: input.move });
	});
}
