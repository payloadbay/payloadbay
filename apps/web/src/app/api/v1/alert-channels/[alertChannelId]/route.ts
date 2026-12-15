import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { alertChannelUpdateInput } from "@contracts/alert-channels";
import { removeAlertChannel, updateAlertChannel } from "@domain/alert-channels";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ alertChannelId: string }> };

export async function PATCH(request: Request, { params }: Context) {
	return protectedRoute(request, async ({ pool, config }, actor) => updateAlertChannel(pool, actor, uuid((await params).alertChannelId), await readJson(request, alertChannelUpdateInput), config.encryptionKey));
}

export async function DELETE(request: Request, { params }: Context) {
	return protectedRoute(request, async ({ pool }, actor) => removeAlertChannel(pool, actor, uuid((await params).alertChannelId)));
}
