import { protectedRoute } from "@api/protected";
import { uuid } from "@api/parameters";
import { sendChannelTest } from "@domain/alert-testing";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ alertChannelId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => sendChannelTest(pool, actor, uuid((await params).alertChannelId), config));
}
