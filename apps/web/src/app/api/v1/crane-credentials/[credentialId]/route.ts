import { protectedRoute } from "@api/protected";
import { uuid } from "@api/parameters";
import { revokeProjectCraneCredential } from "@domain/crane";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request, { params }: { params: Promise<{ credentialId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => revokeProjectCraneCredential(pool, actor, uuid((await params).credentialId)));
}
