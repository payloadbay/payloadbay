import { protectedRoute } from "@api/protected";
import { uuid } from "@api/parameters";
import { createTargetCraneCredential, revokeTargetCraneCredential } from "@domain/crane";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ targetId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => createTargetCraneCredential(pool, actor, uuid((await params).targetId)));
}

export async function DELETE(request: Request, { params }: { params: Promise<{ targetId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => revokeTargetCraneCredential(pool, actor, uuid((await params).targetId)));
}
