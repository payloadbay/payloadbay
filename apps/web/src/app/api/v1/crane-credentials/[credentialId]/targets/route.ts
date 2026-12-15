import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { craneCredentialTargetsInput } from "@contracts/crane";
import { addCraneCredentialTargets } from "@domain/crane";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ credentialId: string }> }) {
	return protectedRoute(request, async ({ pool }, actor) => {
		const input = await readJson(request, craneCredentialTargetsInput);

		return addCraneCredentialTargets(pool, actor, uuid((await params).credentialId), input.targetIds, { move: input.move });
	});
}
