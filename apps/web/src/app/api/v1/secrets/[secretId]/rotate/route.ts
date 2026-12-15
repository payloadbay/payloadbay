import { secretRotateInput } from "@contracts/http-inputs";
import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { rotateSecret } from "@domain/secret-rotation";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ secretId: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => rotateSecret(pool, actor, { ...(await readJson(request, secretRotateInput)), secretId: uuid((await params).secretId) }, config.encryptionKey));
}
