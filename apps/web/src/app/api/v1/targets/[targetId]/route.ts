import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { targetUpdateInput } from "@contracts/forwarding";
import { removeTarget, updateTarget } from "@domain/forwarding";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, { params }: { params: Promise<{ targetId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => updateTarget(pool, actor, config.encryptionKey, uuid((await params).targetId), await readJson(request, targetUpdateInput)));
}

export async function DELETE(request: Request, { params }: { params: Promise<{ targetId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => {
		await removeTarget(pool, actor, uuid((await params).targetId));

		return { deleted: true };
	});
}
