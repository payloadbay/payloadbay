import { protectedRoute } from "@api/protected";
import { uuid } from "@api/parameters";
import { createCraneCredential, revokeCraneCredential } from "@domain/crane";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ destinationId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => createCraneCredential(pool, actor, uuid((await params).destinationId)));
}

export async function DELETE(request: Request, { params }: { params: Promise<{ destinationId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => revokeCraneCredential(pool, actor, uuid((await params).destinationId)));
}
