import { protectedRoute } from "@api/protected";
import { overviewQuery } from "@contracts/api-query-schemas";
import { AppError } from "@contracts/errors";
import { dashboardOverview } from "@domain/overview";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	return protectedRoute(request, async ({ pool }, actor) => {
		const query = new URL(request.url).searchParams;
		const parsed = overviewQuery.safeParse({ endpointId: query.get("endpointId") ?? undefined, organizationId: query.get("organizationId") ?? undefined, workspaceId: query.get("workspaceId") ?? undefined });
		if (!parsed.success) throw new AppError("invalid_input", 400, "Choose one valid route, workspace or organization");

		return dashboardOverview(pool, actor, parsed.data);
	});
}
