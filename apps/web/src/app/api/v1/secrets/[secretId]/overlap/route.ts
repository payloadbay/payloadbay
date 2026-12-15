import { protectedRoute } from "@api/protected";
import { uuid } from "@api/parameters";
import { endSecretOverlap } from "@domain/secret-rotation";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request, { params }: { params: Promise<{ secretId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => endSecretOverlap(pool, actor, uuid((await params).secretId)));
}
