import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { targetGroupUpdateInput } from "@contracts/forwarding";
import { deleteTargetGroup, getTargetGroup, updateTargetGroup } from "@domain/forwarding";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ groupId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => getTargetGroup(pool, actor, uuid((await params).groupId)));
}

export async function PATCH(request: Request, { params }: { params: Promise<{ groupId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => updateTargetGroup(pool, actor, { id: uuid((await params).groupId), ...(await readJson(request, targetGroupUpdateInput)) }));
}

export async function DELETE(request: Request, { params }: { params: Promise<{ groupId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => {
		await deleteTargetGroup(pool, actor, uuid((await params).groupId));

		return { deleted: true };
	});
}
