import { protectedRoute } from "@api/protected";
import { uuid } from "@api/parameters";
import { revokeProjectRunnerCredential } from "@domain/runner";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request, { params }: { params: Promise<{ credentialId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => revokeProjectRunnerCredential(pool, actor, uuid((await params).credentialId)));
}
