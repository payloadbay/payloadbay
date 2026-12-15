import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { resourceRenameInput } from "@contracts/resources";
import { archiveResource, renameResource } from "@domain/resources";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, { params }: { params: Promise<{ workspaceId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => {
		const id = uuid((await params).workspaceId);
		const body = await readJson(request, resourceRenameInput);

		return renameResource(pool, actor, { type: "workspace", id, name: body.name });
	});
}

export async function DELETE(request: Request, { params }: { params: Promise<{ workspaceId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => archiveResource(pool, actor, { type: "workspace", id: uuid((await params).workspaceId) }));
}
