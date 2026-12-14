import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { targetGroupInput } from "@contracts/forwarding";
import { createTargetGroup, listTargetGroups } from "@domain/forwarding";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => listTargetGroups(pool, actor, uuid((await params).projectId)));
}

export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => createTargetGroup(pool, actor, { projectId: uuid((await params).projectId), ...(await readJson(request, targetGroupInput)) }, config.encryptionKey));
}
