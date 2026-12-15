import { protectedRoute } from "@api/protected";
import { uuid } from "@api/parameters";
import { resendInvitation } from "@domain/invitations";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	return protectedRoute(request, async ({ pool, config }, actor) => resendInvitation(pool, actor, uuid((await params).id), config.encryptionKey, config.publicUrl));
}
