import { secretSwitchInput } from "@contracts/http-inputs";
import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { switchSecretRoutes } from "@domain/secret-rotation";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ secretId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => switchSecretRoutes(pool, actor, { ...(await readJson(request, secretSwitchInput)), secretId: uuid((await params).secretId) }));
}
