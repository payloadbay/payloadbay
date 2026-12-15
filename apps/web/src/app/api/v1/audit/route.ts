import { protectedRoute } from "@api/protected";
import { listAudit } from "@domain/audit";
import { apiQuerySchemas } from "@contracts/api-query-schemas";
import { scopeSchema } from "@contracts/resources";
import { AppError } from "@contracts/errors";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	return protectedRoute(request, async ({ pool }, actor) => {
		const query = new URL(request.url).searchParams;
		const page = {
			limit: query.get("limit") ?? undefined,
			cursor: query.get("cursor") ?? undefined,
			scopeType: query.get("scopeType") ?? undefined,
			scopeId: query.get("scopeId") ?? undefined,
		};
		const filters = {
			q: query.get("q") || undefined,
			actor: query.get("actor") || undefined,
			operation: query.get("operation") || undefined,
			scope: query.get("scope") || undefined,
			from: query.get("from") || undefined,
			to: query.get("to") || undefined,
			facets: query.get("facets") || undefined,
		};
		const parsed = apiQuerySchemas["/api/v1/audit"].safeParse({ ...page, ...filters });
		if (!parsed.success) {
			const filterIssue = parsed.error.issues.some((issue) => String(issue.path[0] ?? "") in filters);
			if (!filterIssue) throw new AppError("invalid_pagination", 400, "Choose a list limit from 1 to 200");
			throw new AppError("invalid_input", 400, "Check the audit filters", { fieldErrors: Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join(".") || "query", [issue.message]])) });
		}

		const installation = (await pool.query("SELECT id FROM payloadbay.installation WHERE singleton AND bootstrap_state='complete'")).rows[0];

		const scope = query.has("scopeType") ? scopeSchema.parse({ type: query.get("scopeType"), id: query.get("scopeId") }) : { type: "instance" as const, id: installation.id };

		// listAudit validates the filters again, so the raw strings can go through.
		return listAudit(pool, actor, scope, { limit: page.limit, cursor: page.cursor, ...filters } as Parameters<typeof listAudit>[3]);
	});
}
