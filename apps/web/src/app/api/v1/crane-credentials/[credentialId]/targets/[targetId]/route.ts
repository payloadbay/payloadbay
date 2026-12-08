import { protectedRoute } from "@api/protected";
import { uuid } from "@api/parameters";
import { removeCraneCredentialTarget } from "@domain/crane";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request, { params }: { params: Promise<{ credentialId: string; targetId: string }> }) {
	const { credentialId, targetId } = await params;

	return protectedRoute(request, async ({ pool }, actor) => removeCraneCredentialTarget(pool, actor, uuid(credentialId), uuid(targetId)));
}
