import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { alertChannelInput } from "@contracts/alert-channels";
import { createAlertChannel, listAlertChannels } from "@domain/alert-channels";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ workspaceId: string }> };

export async function GET(request: Request, { params }: Context) {
	return protectedRoute(request, async ({ pool }, actor) => listAlertChannels(pool, actor, { type: "workspace", id: uuid((await params).workspaceId) }));
}

export async function POST(request: Request, { params }: Context) {
	return protectedRoute(request, async ({ pool, config }, actor) => createAlertChannel(pool, actor, { type: "workspace", id: uuid((await params).workspaceId) }, await readJson(request, alertChannelInput), config.encryptionKey));
}
