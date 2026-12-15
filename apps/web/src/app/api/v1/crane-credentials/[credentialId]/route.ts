import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { craneCredentialUpdateInput } from "@contracts/crane";
import { getProjectCraneCredential, renameProjectCraneCredential, revokeProjectCraneCredential } from "@domain/crane";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ credentialId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => getProjectCraneCredential(pool, actor, uuid((await params).credentialId)));
}

export async function PATCH(request: Request, { params }: { params: Promise<{ credentialId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => renameProjectCraneCredential(pool, actor, uuid((await params).credentialId), (await readJson(request, craneCredentialUpdateInput)).name));
}

export async function DELETE(request: Request, { params }: { params: Promise<{ credentialId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => revokeProjectCraneCredential(pool, actor, uuid((await params).credentialId)));
}
