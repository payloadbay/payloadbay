import { protectedRoute } from "@api/protected";
import { uuid } from "@api/parameters";
import { createTargetRunnerCredential, revokeTargetRunnerCredential } from "@domain/runner";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ targetId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => createTargetRunnerCredential(pool, actor, uuid((await params).targetId)));
}

export async function DELETE(request: Request, { params }: { params: Promise<{ targetId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => revokeTargetRunnerCredential(pool, actor, uuid((await params).targetId)));
}
