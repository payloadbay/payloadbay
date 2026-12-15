import { protectedRoute } from "@api/protected";
import { readJson } from "@api/handler";
import { grantInput, memberRemovalInput, scopeSchema } from "@contracts/resources";
import { setGrant, listMembers, removeMember } from "@domain/membership";
import { AppError } from "@contracts/errors";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	return protectedRoute(request, async ({ pool }, actor) => {
		const q = new URL(request.url).searchParams;
		const parsed = scopeSchema.safeParse({ type: q.get("scopeType"), id: q.get("scopeId") });
		if (!parsed.success) throw new AppError("invalid_input", 400, "Choose a valid member scope");

		return listMembers(pool, actor, parsed.data);
	});
}

function expectedVersion(request: Request) {
	const match = request.headers.get("if-match");
	if (match && !/^"[1-9][0-9]*"$/.test(match)) throw new AppError("invalid_version", 400, "Use the current membership version");

	return match ? Number(match.slice(1, -1)) : null;
}

export async function PUT(request: Request) {
	return protectedRoute(request, async ({ pool }, actor) => {
		const body = await readJson(request, grantInput);

		return setGrant(pool, actor, { ...body, expectedVersion: expectedVersion(request) });
	});
}

export async function DELETE(request: Request) {
	return protectedRoute(request, async ({ pool }, actor) => {
		const body = await readJson(request, memberRemovalInput);

		return removeMember(pool, actor, { ...body, expectedVersion: expectedVersion(request) });
	});
}
