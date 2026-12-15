import { protectedRoute } from "@api/protected";
import { currentSignIn } from "@api/session";
import { accountDeletionCheck } from "@domain/account-deletion";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	return protectedRoute(request, async ({ pool, identity }, actor) => accountDeletionCheck(pool, actor, await currentSignIn(identity, request)));
}
