import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { notificationRuleTestInput } from "@contracts/notifications";
import { sendRuleTest } from "@domain/alert-testing";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ workspaceId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => sendRuleTest(pool, actor, { type: "workspace", id: uuid((await params).workspaceId) }, await readJson(request, notificationRuleTestInput), config));
}
