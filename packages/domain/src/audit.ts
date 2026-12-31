import type { Pool } from "pg";
import { z } from "zod";
import type { Actor, ScopeRef } from "./authorization.ts";
import { instanceCascades, requirePermission } from "./membership.ts";
import { transaction } from "./db.ts";
import { requireEdition } from "./ee/licensing.ts";
import { recordedName } from "../../contracts/src/account.ts";
import { registeredAuditDays } from "../../contracts/src/editions.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { auditPageSchema, auditQuery } from "../../contracts/src/audit.ts";

const cursorSchema = z.object({ at: z.iso.datetime(), id: z.uuid() }).strict();

/** Rows visible from the requested scope, given the placeholders of its id, its type and whether instance grants cascade. */
function visible(id: string, type: string, cascade: string) {
	return `(
 (${cascade}::boolean AND ${type}='instance')
 OR (a.scope_type=${type} AND a.scope_id=${id})
 OR (${type}='organization' AND a.scope_type='workspace' AND EXISTS(SELECT 1 FROM payloadbay.workspace w WHERE w.id=a.scope_id AND w.organization_id=${id}))
 OR (${type} IN ('organization','workspace') AND a.scope_type='project' AND EXISTS(SELECT 1 FROM payloadbay.project p JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE p.id=a.scope_id AND ((${type}='workspace' AND w.id=${id}) OR (${type}='organization' AND w.organization_id=${id}))))
 OR (${type} IN ('organization','workspace','project') AND a.scope_type='endpoint' AND EXISTS(SELECT 1 FROM payloadbay.endpoint ep JOIN payloadbay.project p ON p.id=ep.project_id JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE ep.id=a.scope_id AND ((${type}='project' AND p.id=${id}) OR (${type}='workspace' AND w.id=${id}) OR (${type}='organization' AND w.organization_id=${id}))))
 )`;
}

/** Filters on $7 to $13; a null parameter leaves its filter off. */
const filtered = `($7::text IS NULL OR a.operation ILIKE $7 OR replace(replace(a.operation,'.',' '),'_',' ') ILIKE $7 OR a.redacted_diff->>'resourceName' ILIKE $7 OR a.resource_id::text ILIKE $7
  OR EXISTS(SELECT 1 FROM auth."user" u WHERE u.id=a.actor AND (u.name ILIKE $7 OR u.email ILIKE $7)))
 AND ($8::text IS NULL OR a.actor=$8)
 AND ($9::text IS NULL OR a.operation=$9)
 AND ($10::text IS NULL OR (a.scope_type || ':' || a.scope_id::text)=$10)
 AND ($11::timestamptz IS NULL OR a.created_at>=$11::timestamptz)
 AND ($12::timestamptz IS NULL OR a.created_at<$12::timestamptz)
 AND ($13::timestamptz IS NULL OR a.created_at>=$13::timestamptz)`;

function likePattern(text: string) {
	return "%" + text.replace(/[\\%_]/g, (match) => "\\" + match) + "%";
}

export async function listAudit(pool: Pool, actor: Actor, target: string | ScopeRef, input: z.input<typeof auditQuery>) {
	return transaction(pool, async (db) => {
		const scope: ScopeRef = typeof target === "string" ? { type: "instance", id: target } : target;
		await requirePermission(db, actor, scope, "audit.read");
		const edition = await requireEdition(db, "registered", "Viewing the audit log", scope);
		const since = edition === "registered" ? new Date(Date.now() - registeredAuditDays * 86_400_000).toISOString() : null;
		const parsed = auditQuery.safeParse(input);
		if (!parsed.success) throw new AppError("invalid_input", 400, "Check the audit filters", { fieldErrors: Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join("."), [issue.message]])) });
		const page = parsed.data;
		const filters = [page.q ? likePattern(page.q) : null, page.actor || null, page.operation || null, page.scope || null, page.from ?? null, page.to ?? null, since];
		let cursor: z.infer<typeof cursorSchema> | null = null;
		if (page.cursor) {
			try {
				if (!/^[A-Za-z0-9_-]+$/.test(page.cursor)) throw Error();
				cursor = cursorSchema.parse(JSON.parse(Buffer.from(page.cursor, "base64url").toString("utf8")));
			} catch {
				throw new AppError("invalid_cursor", 400, "List cursor is invalid");
			}
		}

		const rows = (
			await db.query(
				`SELECT a.id,a.actor,a.operation,a.scope_type,a.scope_id,a.resource_id,a.redacted_diff->>'resourceName' AS recorded_resource_name,
 to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
 FROM payloadbay.audit a WHERE ${visible("$1", "$5", "$6")} AND ${filtered}
 AND ($2::timestamptz IS NULL OR (a.created_at,a.id)<($2::timestamptz,$3::uuid))
 ORDER BY a.created_at DESC,a.id DESC LIMIT $4`,
				[scope.id, cursor?.at ?? null, cursor?.id ?? null, page.limit + 1, scope.type, instanceCascades(), ...filters],
			)
		).rows;
		const users = (await db.query('SELECT id,name FROM auth."user" WHERE id=ANY($1::text[])', [[...new Set(rows.map((row) => row.actor))]])).rows;
		const userNames = new Map(users.map((user) => [user.id, user.name]));
		const selected = rows.slice(0, page.limit);
		const resolved = (
			await db.query(
				`
 WITH requested AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(scope_type text,scope_id text,resource_id text))
 SELECT requested.*,scoped.name AS scope_name,resource.name AS resource_name
 FROM requested
 LEFT JOIN LATERAL (
  SELECT name FROM payloadbay.organization WHERE requested.scope_type='organization' AND id::text=requested.scope_id
  UNION ALL SELECT name FROM payloadbay.workspace WHERE requested.scope_type='workspace' AND id::text=requested.scope_id
  UNION ALL SELECT name FROM payloadbay.project WHERE requested.scope_type='project' AND id::text=requested.scope_id
  UNION ALL SELECT name FROM payloadbay.endpoint WHERE requested.scope_type='endpoint' AND id::text=requested.scope_id
  UNION ALL SELECT 'Instance operations' WHERE requested.scope_type='instance'
 ) scoped ON true
 LEFT JOIN LATERAL (
  SELECT name FROM payloadbay.organization WHERE requested.scope_type='organization' AND id::text=requested.scope_id AND id::text=requested.resource_id
  UNION ALL SELECT name FROM payloadbay.workspace WHERE id::text=requested.resource_id AND ((requested.scope_type='workspace' AND id::text=requested.scope_id) OR (requested.scope_type='organization' AND organization_id::text=requested.scope_id))
  UNION ALL SELECT p.name FROM payloadbay.project p JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE p.id::text=requested.resource_id AND ((requested.scope_type='project' AND p.id::text=requested.scope_id) OR (requested.scope_type='workspace' AND w.id::text=requested.scope_id) OR (requested.scope_type='organization' AND w.organization_id::text=requested.scope_id))
  UNION ALL SELECT name FROM payloadbay.endpoint WHERE id::text=requested.resource_id AND ((requested.scope_type='project' AND project_id::text=requested.scope_id) OR (requested.scope_type='endpoint' AND id::text=requested.scope_id))
  UNION ALL SELECT name FROM payloadbay.shared_module_revision WHERE id::text=requested.resource_id AND scope_type=requested.scope_type AND scope_id::text=requested.scope_id
  UNION ALL SELECT name FROM payloadbay.secret_version WHERE id::text=requested.resource_id AND scope_type=requested.scope_type AND scope_id::text=requested.scope_id
  UNION ALL SELECT name FROM payloadbay.api_token WHERE id::text=requested.resource_id AND scope_type=requested.scope_type AND scope_id::text=requested.scope_id AND NOT personal
  UNION ALL SELECT m.name FROM payloadbay.middleware_binding m LEFT JOIN payloadbay.endpoint e ON m.scope_type='endpoint' AND e.id=m.scope_id WHERE m.id::text=requested.resource_id AND ((m.scope_type=requested.scope_type AND m.scope_id::text=requested.scope_id) OR (requested.scope_type='project' AND e.project_id::text=requested.scope_id))
  UNION ALL SELECT e.name || ' publication' FROM payloadbay.publication p JOIN payloadbay.endpoint e ON e.id=p.endpoint_id WHERE p.id::text=requested.resource_id AND requested.scope_type='project' AND e.project_id::text=requested.scope_id
  UNION ALL SELECT e.name || ' event' FROM payloadbay.event v JOIN payloadbay.endpoint e ON e.id=v.endpoint_id WHERE v.id::text=requested.resource_id AND requested.scope_type='project' AND e.project_id::text=requested.scope_id
  UNION ALL SELECT e.name || ' execution' FROM payloadbay.execution x JOIN payloadbay.event v ON v.id=x.event_id JOIN payloadbay.endpoint e ON e.id=v.endpoint_id WHERE x.id::text=requested.resource_id AND requested.scope_type='project' AND e.project_id::text=requested.scope_id
  UNION ALL SELECT name FROM payloadbay.notification_channel WHERE id::text=requested.resource_id AND requested.scope_type='instance' AND installation_id::text=requested.scope_id
  UNION ALL SELECT 'Invitation' FROM payloadbay.invitation WHERE id::text=requested.resource_id AND scope_type=requested.scope_type AND scope_id::text=requested.scope_id
  LIMIT 1
 ) resource ON true`,
				[JSON.stringify(selected.map((row) => ({ scope_type: row.scope_type, scope_id: row.scope_id, resource_id: row.resource_id })))],
			)
		).rows;
		const names = new Map(resolved.map((row) => [row.scope_type + ":" + row.scope_id + ":" + (row.resource_id ?? ""), row]));

		const items = rows.slice(0, page.limit).map((row) => ({
			id: row.id,
			actor: row.actor,
			actorName: recordedName(row.actor, userNames.get(row.actor)),
			operation: row.operation,
			scope: { type: row.scope_type, id: row.scope_id },
			resourceId: row.resource_id,
			resourceName: row.recorded_resource_name ?? names.get(row.scope_type + ":" + row.scope_id + ":" + (row.resource_id ?? ""))?.resource_name ?? null,
			scopeName: names.get(row.scope_type + ":" + row.scope_id + ":" + (row.resource_id ?? ""))?.scope_name ?? null,
			createdAt: row.created_at,
		}));
		const last = items.at(-1);

		const facets = page.facets ? await auditFacets(db, scope, since) : undefined;

		return auditPageSchema.parse({ items, nextCursor: rows.length > page.limit && last ? Buffer.from(JSON.stringify({ at: last.createdAt, id: last.id })).toString("base64url") : null, facets });
	});
}

/** Every actor, action and scope in the readable log, so filter options do not depend on the loaded page. */
async function auditFacets(db: Pick<Pool, "query">, scope: ScopeRef, since: string | null) {
	const base = [scope.id, scope.type, instanceCascades(), since];
	const where = visible("$1", "$2", "$3") + " AND ($4::timestamptz IS NULL OR a.created_at>=$4::timestamptz)";
	const actors = (await db.query(`SELECT DISTINCT a.actor AS id,u.name FROM payloadbay.audit a LEFT JOIN auth."user" u ON u.id=a.actor WHERE ${where} ORDER BY u.name NULLS LAST,a.actor LIMIT 500`, base)).rows;
	const operations = (await db.query(`SELECT DISTINCT a.operation FROM payloadbay.audit a WHERE ${where} ORDER BY a.operation LIMIT 500`, base)).rows.map((row) => row.operation as string);
	const scopes = (
		await db.query(
			`SELECT s.type,s.id,COALESCE(o.name,w.name,p.name,e.name,CASE WHEN s.type='instance' THEN 'Instance operations' END) AS name
 FROM (SELECT DISTINCT a.scope_type AS type,a.scope_id AS id FROM payloadbay.audit a WHERE ${where} LIMIT 500) s
 LEFT JOIN payloadbay.organization o ON s.type='organization' AND o.id=s.id
 LEFT JOIN payloadbay.workspace w ON s.type='workspace' AND w.id=s.id
 LEFT JOIN payloadbay.project p ON s.type='project' AND p.id=s.id
 LEFT JOIN payloadbay.endpoint e ON s.type='endpoint' AND e.id=s.id
 ORDER BY name NULLS LAST,s.id`,
			base,
		)
	).rows.map((row) => ({ type: row.type, id: String(row.id), name: row.name ?? null }));

	return { actors: actors.map((row) => ({ id: row.id as string, name: recordedName(row.id, row.name) })), operations, scopes };
}
