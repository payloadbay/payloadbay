import type { ComputeSource } from "../../contracts/src/usage.ts";
import type { Pool } from "pg";
import type { Actor } from "./authorization.ts";
import { listResources } from "./resources.ts";
import { requirePermission, actorPermissions } from "./membership.ts";
import { z } from "zod";
import { pageQuery } from "../../contracts/src/api.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { deliveryWindowStartSql, forwardMethods, forwardedHeaders } from "./forwarding.ts";

const cursorSchema = z.object({ at: z.iso.datetime(), id: z.uuid() }).strict();

function cursor(value?: string) {
	if (!value) return null;
	try {
		if (!/^[A-Za-z0-9_-]+$/.test(value)) throw Error();

		return cursorSchema.parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
	} catch {
		throw new AppError("invalid_cursor", 400, "List cursor is invalid");
	}
}

/**
 * Event-level status of a broadcast delivery, aggregated from its targets: `delivered` when every target succeeded,
 * `partial` when some did and the rest failed, `failed` when none did, `pending` while any target is still open.
 * An execution that ended with targets still open (recovery gave up) counts those as failed.
 */
export function broadcastStatus(executionState: string | null, counts: { total: number; delivered: number; failed: number }) {
	const open = counts.total - counts.delivered - counts.failed;
	if (open > 0 && executionState !== "failed_terminal" && executionState !== "succeeded") return "pending" as const;
	if (counts.delivered === counts.total) return "delivered" as const;

	return counts.delivered > 0 ? ("partial" as const) : ("failed" as const);
}

/** Event statuses behind the "Needs attention" and "In progress" quick tabs; the same keys as the dashboard's status dictionary. */
export const eventTabs = {
	attention: ["retry_wait", "waiting", "failed_terminal", "delivery_failed", "failed", "partial", "error", "interrupted"],
	progress: ["queued", "running", "delivering", "pending", "accept", "held"],
} as const;

export type EventTab = keyof typeof eventTabs;

export type RequestFilters = {
	projectIds: string[];
	endpointId?: string;
	publicationId?: string;
	states: string[];
	search?: string;
	method?: string;
	from?: string;
	to?: string;
	tab?: EventTab;
};

/**
 * Why a run that ended failed was given up in delivery, or NULL. A run fails in delivery when its route has no processing
 * script (the run only forwards) or after its script finished; the reason is then a forwarding code such as
 * `delivery_time_limit`, never script output, so it can be shown without payload access.
 */
export function deliveryFailureSql(alias: string) {
	return `CASE WHEN ${alias}.state='failed_terminal' AND (${alias}.processed_at IS NOT NULL OR EXISTS(SELECT 1 FROM payloadbay.publication dp JOIN payloadbay.stage_revision dr ON dr.id=dp.processing_revision_id WHERE dp.id=${alias}.publication_id AND dr.sdk_version='native')) THEN COALESCE(${alias}.final_result->>'reason','delivery_failed') END`;
}

/**
 * One row per event with the status the dashboard shows: the furthest stage the latest run reached. A route that is
 * paused holds its open events (`held`); an open run that is parked or has not sent anything yet waits for a
 * healthy target (`waiting`); one that has sent and failed is retrying (`retry_wait`).
 */
export function requestRowsSql(filters: RequestFilters, params: unknown[], options: { cursor?: { at: string; id: string } | null; tab?: boolean }) {
	const add = (value: unknown) => {
		params.push(value);

		return "$" + params.length;
	};

	const where = [`ep.project_id=ANY(${add(filters.projectIds)}::uuid[])`];
	if (filters.endpointId) where.push(`e.endpoint_id=${add(filters.endpointId)}::uuid`);
	if (filters.publicationId) where.push(`COALESCE(latest.publication_id,e.publication_id)=${add(filters.publicationId)}::uuid`);
	if (options.cursor) where.push(`(e.received_at,e.id)<(${add(options.cursor.at)}::timestamptz,${add(options.cursor.id)}::uuid)`);
	if (filters.from) where.push(`e.received_at>=${add(filters.from)}::timestamptz`);
	if (filters.to) where.push(`e.received_at<=${add(filters.to)}::timestamptz`);
	if (filters.method) where.push(`e.request_method=${add(filters.method.toUpperCase())}`);
	if (filters.search) {
		const term = add(filters.search.trim());
		where.push(`(starts_with(e.id::text,lower(${term})) OR strpos(lower(ep.name),lower(${term}))>0 OR strpos(ep.slug,lower(${term}))>0 OR e.request_method=upper(${term}) OR starts_with(latest.id::text,lower(${term})))`);
	}

	const outer: string[] = [];
	if (filters.states.length) outer.push(`(COALESCE(s.state,s.ingress_outcome)=ANY(${add(filters.states)}::text[]) OR s.delivery_state=ANY($${params.length}::text[]))`);
	if (options.tab && filters.tab) outer.push(`s.status=ANY(${add([...eventTabs[filters.tab]])}::text[])`);

	const sql = `SELECT * FROM (
 SELECT e.id,e.ingress_outcome,e.request_method,e.response_status,ep.project_id,e.endpoint_id,e.publication_id,e.received_at,octet_length(e.original_body) AS body_bytes,ep.name AS endpoint_name,ep.paused AS route_paused,
 latest.id AS execution_id,latest.state,latest.attempt_number,latest.publication_id AS processing_publication_id,CASE WHEN latest.state IN ('queued','retry_wait') AND latest.waiting_since IS NULL THEN latest.due_at END AS next_attempt_at,
 fan.total AS fanout_total,fan.delivered AS fanout_delivered,fan.failed AS fanout_failed,
 last_delivery.status_code AS delivery_status,last_delivery.ended_at AS delivery_ended_at,last_delivery.id AS delivery_id,
 counts.attempts AS delivery_attempts,counts.failed AS failed_attempts,counts.delivered AS delivered_attempts,counts.latest AS latest_attempts,counts.runs,
 waiting.flag AS waiting_for_target,
 CASE WHEN fan.total>0 THEN CASE WHEN fan.total-fan.delivered-fan.failed>0 AND latest.state NOT IN ('failed_terminal','succeeded') THEN 'pending' WHEN fan.delivered=fan.total THEN 'delivered' WHEN fan.delivered>0 THEN 'partial' ELSE 'failed' END
 WHEN last_delivery.id IS NULL THEN NULL WHEN last_delivery.ended_at IS NULL THEN 'running' WHEN last_delivery.status_code BETWEEN 200 AND 299 THEN 'delivered' ELSE 'delivery_failed' END AS delivery_state,
 CASE WHEN e.ingress_outcome<>'accept' THEN e.ingress_outcome
 WHEN ep.paused AND latest.state IN ('queued','retry_wait') THEN 'held'
 WHEN latest.state='retry_wait' THEN CASE WHEN waiting.flag THEN 'waiting' ELSE 'retry_wait' END
 WHEN fan.total>0 THEN CASE WHEN fan.total-fan.delivered-fan.failed>0 AND latest.state NOT IN ('failed_terminal','succeeded') THEN 'pending' WHEN fan.delivered=fan.total THEN 'delivered' WHEN fan.delivered>0 THEN 'partial' ELSE 'failed' END
 WHEN latest.delivery_failure IS NOT NULL THEN 'delivery_failed'
 WHEN last_delivery.id IS NULL THEN COALESCE(latest.state,'accept')
 WHEN last_delivery.ended_at IS NULL THEN 'pending'
 WHEN last_delivery.status_code BETWEEN 200 AND 299 THEN 'delivered' ELSE 'delivery_failed' END AS status,latest.delivery_failure,
 to_char(e.received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
 FROM payloadbay.event e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id
 LEFT JOIN LATERAL(SELECT x.id,x.state,x.attempt_number,x.publication_id,x.due_at,x.waiting_since,${deliveryFailureSql("x")} AS delivery_failure FROM payloadbay.execution x WHERE x.event_id=e.id AND x.role='primary' ORDER BY x.created_at DESC,x.id DESC LIMIT 1)latest ON true
 LEFT JOIN LATERAL(SELECT count(*)::int AS total,count(*) FILTER(WHERE et.state='delivered')::int AS delivered,count(*) FILTER(WHERE et.state='failed')::int AS failed FROM payloadbay.execution_target et WHERE et.execution_id=latest.id)fan ON true
 LEFT JOIN LATERAL(SELECT a.id,a.status_code,a.ended_at FROM payloadbay.delivery_attempt a WHERE a.execution_id=latest.id ORDER BY a.started_at DESC,a.id DESC LIMIT 1)last_delivery ON true
 LEFT JOIN LATERAL(SELECT count(*)::int AS attempts,count(*) FILTER(WHERE a.ended_at IS NOT NULL AND (a.status_code IS NULL OR a.status_code NOT BETWEEN 200 AND 299))::int AS failed,count(*) FILTER(WHERE a.status_code BETWEEN 200 AND 299)::int AS delivered,count(*) FILTER(WHERE a.execution_id=latest.id)::int AS latest,(SELECT count(*)::int FROM payloadbay.execution r WHERE r.event_id=e.id AND r.role='primary') AS runs FROM payloadbay.delivery_attempt a JOIN payloadbay.execution x ON x.id=a.execution_id WHERE x.event_id=e.id AND x.role='primary')counts ON true
 LEFT JOIN LATERAL(SELECT latest.state='retry_wait' AND (latest.waiting_since IS NOT NULL OR counts.latest=0) AND NOT EXISTS(SELECT 1 FROM payloadbay.processing_attempt pa WHERE pa.execution_id=latest.id AND pa.state IN ('retry_wait','failed_terminal','interrupted')) AS flag)waiting ON true
 WHERE ${where.join(" AND ")}
) s${outer.length ? " WHERE " + outer.join(" AND ") : ""}`;

	return sql;
}

const timestamp = z.iso.datetime({ offset: true });

/** The search, method, time range, tab and count parameters of the event list endpoints. */
export function eventFilterQuery(query: URLSearchParams) {
	const tab = query.get("tab");

	return {
		...(query.get("q") ? { search: query.get("q")! } : {}),
		...(query.get("method") ? { method: query.get("method")! } : {}),
		...(query.get("from") ? { from: query.get("from")! } : {}),
		...(query.get("to") ? { to: query.get("to")! } : {}),
		...(tab === "attention" || tab === "progress" ? { tab: tab as EventTab } : {}),
	};
}

export async function listEvents(
	pool: Pool,
	actor: Actor,
	input: {
		view?: "requests" | "attempts";
		projectId?: string;
		workspaceId?: string;
		organizationId?: string;
		state?: string;
		states?: string[];
		endpointId?: string;
		publicationId?: string;
		/** Event ID or execution ID prefix, route name or URL name, or method. */
		search?: string;
		method?: string;
		from?: string;
		to?: string;
		tab?: EventTab;
		/** Also count the matching events per quick tab (up to 10000 newest). */
		withCounts?: boolean;
		limit?: number;
		cursor?: string;
	},
) {
	if (input.projectId) await requirePermission(pool, actor, { type: "project", id: input.projectId }, "metadata.read");
	const projectIds = input.projectId ? [input.projectId] : (await listResources(pool, actor, "project", { workspaceId: input.workspaceId, organizationId: input.organizationId })).map((project) => project.id);
	if (!projectIds.length)
		return {
			items: [],
			nextCursor: null,
			...(input.withCounts
				? {
						counts: {
							all: 0,
							attention: 0,
							progress: 0,
							capped: false,
						},
					}
				: {}),
		};
	const states = [...new Set(input.states ?? (input.state ? [input.state] : []))];
	const allowedStates = input.view === "attempts" ? ["running", "delivered", "delivery_failed"] : ["queued", "running", "delivering", "retry_wait", "succeeded", "failed_terminal", "reject", "respondOnly", "error", "accept", "delivered", "delivery_failed"];
	if (states.length > allowedStates.length || states.some((state) => !allowedStates.includes(state))) throw new AppError("invalid_state", 400, "Choose statuses available for this history view");
	const parsed = pageQuery.safeParse({ limit: input.limit, cursor: input.cursor });
	if (!parsed.success) throw new AppError("invalid_pagination", 400, "Choose a list limit from 1 to 200");
	if ((input.from && !timestamp.safeParse(input.from).success) || (input.to && !timestamp.safeParse(input.to).success)) throw new AppError("invalid_input", 400, "Give the time range as ISO 8601 timestamps");
	if ((input.search?.length ?? 0) > 200 || (input.method && !/^[A-Za-z]{1,16}$/.test(input.method))) throw new AppError("invalid_input", 400, "Search for at most 200 characters and a plain HTTP method");
	if (input.tab && !(input.tab in eventTabs)) throw new AppError("invalid_input", 400, "Choose the attention or progress tab");
	const after = cursor(parsed.data.cursor);
	if (input.view === "attempts") {
		const rows = (
			await pool.query(
				`SELECT a.id,e.id AS event_id,ep.project_id,e.endpoint_id,ep.name AS endpoint_name,a.started_at,a.status_code,a.network_error,a.ended_at,a.execution_id,a.execution_attempt,a.target_name,a.target_kind,x.role,octet_length(e.original_body) AS body_bytes,e.ingress_outcome,e.request_method,e.response_status,to_char(a.started_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at FROM payloadbay.delivery_attempt a JOIN payloadbay.execution x ON x.id=a.execution_id JOIN payloadbay.event e ON e.id=x.event_id JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id WHERE ep.project_id=ANY($1::uuid[]) AND ($2::uuid IS NULL OR e.endpoint_id=$2) AND ($3::timestamptz IS NULL OR (a.started_at,a.id)<($3::timestamptz,$4::uuid)) AND ($6::text[] IS NULL OR CASE WHEN a.ended_at IS NULL THEN 'running' WHEN a.status_code BETWEEN 200 AND 299 THEN 'delivered' ELSE 'delivery_failed' END=ANY($6::text[])) AND ($7::uuid IS NULL OR x.publication_id=$7) ORDER BY a.started_at DESC,a.id DESC LIMIT $5`,
				[projectIds, input.endpointId ?? null, after?.at ?? null, after?.id ?? null, parsed.data.limit + 1, states.length ? states : null, input.publicationId ?? null],
			)
		).rows;
		const selected = rows.slice(0, parsed.data.limit);
		const last = selected.at(-1);

		return {
			items: selected.map((row) => ({
				id: row.id,
				eventId: row.event_id,
				projectId: row.project_id,
				endpointId: row.endpoint_id,
				endpointName: row.endpoint_name,
				receivedAt: row.started_at.toISOString(),
				bodyBytes: row.body_bytes,
				executionId: row.execution_id,
				state: !row.ended_at ? "running" : row.status_code >= 200 && row.status_code < 300 ? "delivered" : "delivery_failed",
				role: row.role as "primary" | "copy",
				processingAttempts: row.execution_attempt,
				deliveryAttempts: 1,
				ingressOutcome: row.ingress_outcome,
				method: row.request_method,
				responseStatus: row.status_code,
			})),
			nextCursor: rows.length > parsed.data.limit && last ? Buffer.from(JSON.stringify({ at: last.cursor_at, id: last.id })).toString("base64url") : null,
		};
	}

	const filters: RequestFilters = {
		projectIds,
		endpointId: input.endpointId,
		publicationId: input.publicationId,
		states,
		search: input.search?.trim() || undefined,
		method: input.method || undefined,
		from: input.from,
		to: input.to,
		tab: input.tab,
	};
	const params: unknown[] = [];
	const listSql = requestRowsSql(filters, params, { cursor: after, tab: true });
	params.push(parsed.data.limit + 1);
	const rows = (await pool.query(`${listSql} ORDER BY s.received_at DESC,s.id DESC LIMIT $${params.length}`, params)).rows;
	const hasMore = rows.length > parsed.data.limit;
	const selected = rows.slice(0, parsed.data.limit);
	const last = selected.at(-1);
	let counts:
		| {
				all: number;
				attention: number;
				progress: number;
				capped: boolean;
		  }
		| undefined;
	if (input.withCounts) {
		const countParams: unknown[] = [];
		const countSql = requestRowsSql(filters, countParams, {});
		countParams.push([...eventTabs.attention], [...eventTabs.progress]);
		const row = (await pool.query(`SELECT count(*)::int AS "all",count(*) FILTER(WHERE c.status=ANY($${countParams.length - 1}::text[]))::int AS attention,count(*) FILTER(WHERE c.status=ANY($${countParams.length}::text[]))::int AS progress FROM (${countSql} ORDER BY s.received_at DESC,s.id DESC LIMIT 10001) c`, countParams)).rows[0];
		counts = {
			all: Math.min(row.all, 10000),
			attention: row.attention,
			progress: row.progress,
			capped: row.all > 10000,
		};
	}

	return {
		items: selected.map((row) => ({
			id: row.id,
			eventId: row.id,
			projectId: row.project_id,
			endpointId: row.endpoint_id,
			endpointName: row.endpoint_name,
			publicationId: row.publication_id,
			processingPublicationId: row.processing_publication_id,
			deliveryState: row.delivery_state,
			status: row.status as string,
			routePaused: row.route_paused as boolean,
			waitingForTarget: row.waiting_for_target === true,
			nextAttemptAt: row.next_attempt_at?.toISOString() ?? null,
			receivedAt: row.received_at.toISOString(),
			bodyBytes: row.body_bytes,
			executionId: row.execution_id,
			state: row.state ?? row.ingress_outcome,
			ingressOutcome: row.ingress_outcome,
			method: row.request_method,
			responseStatus: row.response_status,
			processingAttempts: row.attempt_number,
			deliveryAttempts: row.delivery_attempts,
			failedAttempts: row.failed_attempts,
			deliveredAttempts: row.delivered_attempts,
			latestRunAttempts: row.latest_attempts,
			runs: row.runs,
			deliveryFailure: (row.delivery_failure as string | null) ?? null,
		})),
		nextCursor: hasMore && last ? Buffer.from(JSON.stringify({ at: last.cursor_at, id: last.id })).toString("base64url") : null,
		...(counts ? { counts } : {}),
	};
}

export async function eventPayload(pool: Pool, actor: Actor, id: string) {
	const scope = (await pool.query("SELECT ep.project_id FROM payloadbay.event e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id WHERE e.id=$1", [id])).rows[0];
	if (!scope) throw new AppError("not_found", 404, "Event unavailable");
	await requirePermission(pool, actor, { type: "project", id: scope.project_id }, "payload.read");
	const row = (await pool.query("SELECT original_body,accepted_body,headers,metadata,content_type FROM payloadbay.event WHERE id=$1", [id])).rows[0];

	return {
		originalBody: row.original_body.toString("base64"),
		acceptedBody: row.accepted_body.toString("base64"),
		headers: row.headers,
		metadata: row.metadata,
		contentType: row.content_type,
		encoding: "base64",
	};
}

export async function eventDetails(pool: Pool, actor: Actor, id: string) {
	const row = (
		await pool.query(
			`SELECT e.id,e.routing_decision,e.metadata->'platform'->'protection' AS protection,e.ingress_outcome,e.request_method,e.response_status,e.endpoint_id,e.publication_id,e.received_at,e.content_type,octet_length(e.original_body) AS body_bytes,ep.project_id,ep.name AS endpoint_name,ep.paused AS route_paused,ep.forward_group_id,g.name AS forward_group_name,COALESCE(run.window_start,e.received_at)+make_interval(secs=>LEAST(COALESCE(g.max_wait_seconds,ep.delivery_ttl_seconds),COALESCE(ep.delivery_ttl_seconds,g.max_wait_seconds))) AS gives_up_at FROM payloadbay.event e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id LEFT JOIN payloadbay.target_group g ON g.id=ep.forward_group_id LEFT JOIN LATERAL(SELECT ${deliveryWindowStartSql("x", "e")} AS window_start FROM payloadbay.execution x WHERE x.event_id=e.id AND x.role='primary' ORDER BY x.created_at DESC,x.id DESC LIMIT 1)run ON true WHERE e.id=$1`,
			[id],
		)
	).rows[0];
	if (!row) throw new AppError("not_found", 404, "Event unavailable");
	const held = await requirePermission(pool, actor, { type: "project", id: row.project_id }, "metadata.read");
	const executions = (await pool.query(`SELECT x.id,x.publication_id,x.replay_of_id,x.role,x.copy_of_id,x.routing_decision,x.state,x.attempt_number,x.max_attempts,x.due_at,x.waiting_since,x.created_at,${deliveryFailureSql("x")} AS delivery_failure FROM payloadbay.execution x WHERE x.event_id=$1 ORDER BY x.created_at DESC,x.id DESC LIMIT 200`, [id])).rows;
	const deliveryTargets = (await pool.query("SELECT et.execution_id,et.target_id,et.target_name,et.target_kind,et.state,et.attempts,et.due_at,et.last_status,et.last_error,et.final_reason,et.updated_at FROM payloadbay.execution_target et JOIN payloadbay.execution x ON x.id=et.execution_id WHERE x.event_id=$1 ORDER BY x.created_at DESC,x.id DESC,et.target_name,et.target_id LIMIT 1000", [id])).rows;
	const latest = executions.find((execution) => execution.role === "primary");
	const latestTargets = deliveryTargets.filter((target) => target.execution_id === latest?.id);
	const attempts = (await pool.query("SELECT a.id,a.execution_id,a.operation_id,a.execution_attempt,a.generation,a.started_at,a.ended_at,a.status_code,a.network_error,a.duration_ms,a.target_id,a.target_name,a.target_kind,x.role FROM payloadbay.delivery_attempt a JOIN payloadbay.execution x ON x.id=a.execution_id WHERE x.event_id=$1 ORDER BY a.started_at DESC,a.id DESC LIMIT 200", [id])).rows;
	// Whether the run's processing stage is a script (not the built-in pass-through), so the dashboard can skip an empty Processing stage.
	const scripted = latest ? Boolean((await pool.query("SELECT 1 FROM payloadbay.publication p JOIN payloadbay.stage_revision r ON r.id=p.processing_revision_id WHERE p.id=$1 AND r.sdk_version<>'native'", [latest.publication_id])).rowCount) : false;

	const processingAttempts = (await pool.query("SELECT a.execution_id,a.attempt_number,a.state,a.started_at,a.ended_at,CASE WHEN $2 THEN a.result ELSE NULL END AS result FROM payloadbay.processing_attempt a JOIN payloadbay.execution x ON x.id=a.execution_id WHERE x.event_id=$1 ORDER BY a.started_at DESC,a.execution_id DESC,a.attempt_number DESC LIMIT 200", [id, held.has("payload.read")])).rows;

	const compute = (await pool.query("SELECT source,execution_id,attempt,executor,runs,cpu_ms::float8 AS cpu_ms,wall_ms::float8 AS wall_ms,memory_mib_ms::float8 AS memory_mib_ms FROM payloadbay.compute_usage WHERE event_id=$1 ORDER BY occurred_at DESC,id DESC LIMIT 500", [id])).rows;

	return {
		id: row.id,
		projectId: row.project_id,
		endpointId: row.endpoint_id,
		endpointName: row.endpoint_name,
		publicationId: row.publication_id,
		receivedAt: row.received_at.toISOString(),
		contentType: row.content_type,
		bodyBytes: row.body_bytes,
		ingressOutcome: row.ingress_outcome,
		method: row.request_method,
		responseStatus: row.response_status,
		executions,
		routing: row.routing_decision ?? null,
		copies: executions
			.filter((execution) => execution.role === "copy")
			.map((execution) => ({
				executionId: execution.id as string,
				primaryExecutionId: execution.copy_of_id as string | null,
				state: execution.state as string,
				target: ((execution.routing_decision?.targets?.[0] as { id: string; name: string; kind: string } | undefined) ?? null) as { id: string; name: string; kind: string } | null,
			})),
		processingAttempts,
		// Measured script compute, for the request itself and for each processing attempt.
		compute: compute.map((entry) => ({
			source: entry.source as ComputeSource,
			executionId: entry.execution_id as string | null,
			attempt: entry.attempt as number | null,
			executor: entry.executor as string,
			runs: entry.runs as number,
			cpuMs: entry.cpu_ms as number,
			wallMs: entry.wall_ms as number,
			memoryMibMs: entry.memory_mib_ms as number,
		})),
		processingScripted: scripted,
		routePaused: row.route_paused as boolean,
		destination: row.forward_group_id ? { id: row.forward_group_id as string, name: row.forward_group_name as string } : null,
		// When the open run is tried next, and the last moment it is tried at all (the destination's wait limit or the route's time to live, counted from the replay when the latest run is one).
		// A parked run has no next attempt: it is delivered as soon as a target is healthy again.
		nextAttemptAt: latest && ["queued", "retry_wait"].includes(latest.state) && !latest.waiting_since ? (latest.due_at as Date).toISOString() : null,
		givesUpAt: row.gives_up_at ? (row.gives_up_at as Date).toISOString() : null,
		protection: row.ingress_outcome === "reject" ? (row.protection ?? null) : null,
		attempts,
		deliveryTargets,
		delivery: latestTargets.length
			? {
					mode: "broadcast" as const,
					executionId: latest.id as string,
					status: broadcastStatus(latest.state, { total: latestTargets.length, delivered: latestTargets.filter((t) => t.state === "delivered").length, failed: latestTargets.filter((t) => t.state === "failed").length }),
					targets: latestTargets.length,
					delivered: latestTargets.filter((t) => t.state === "delivered").length,
					failed: latestTargets.filter((t) => t.state === "failed").length,
				}
			: null,
	};
}

/**
 * One delivery attempt: the result, the target's current URL, and (with payload permission) the response body and the
 * request that was sent. The request is rebuilt from the stored event: method, body after processing, and the headers
 * Payload Bay adds; the target's own configured headers (often credentials) are never returned.
 */
export async function deliveryAttemptDetails(pool: Pool, actor: Actor, id: string) {
	const row = (await pool.query(`SELECT a.*,x.event_id,x.processed_body,x.processed_content_type,x.role,ep.project_id,t.kind AS current_kind,t.delivery_url,e.request_method,e.headers,e.content_type,e.accepted_body FROM payloadbay.delivery_attempt a JOIN payloadbay.execution x ON x.id=a.execution_id JOIN payloadbay.endpoint ep ON ep.id=x.endpoint_id JOIN payloadbay.event e ON e.id=x.event_id LEFT JOIN payloadbay.target t ON t.id=a.target_id WHERE a.id=$1`, [id])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Delivery attempt unavailable");
	const held = await requirePermission(pool, actor, { type: "project", id: row.project_id }, "metadata.read");
	const payload = held.has("payload.read");
	const method = forwardMethods.has(String(row.request_method).toUpperCase()) ? String(row.request_method).toUpperCase() : "POST";
	const stored = row.processed_content_type ? { ...Object.fromEntries(Object.entries((row.headers ?? {}) as Record<string, string>).filter(([name]) => name.toLowerCase() !== "content-type")), "content-type": row.processed_content_type } : ((row.headers ?? {}) as Record<string, string>);

	return {
		id: row.id,
		eventId: row.event_id,
		operationId: row.operation_id,
		status: row.status_code,
		networkError: row.network_error,
		durationMs: row.duration_ms,
		startedAt: row.started_at.toISOString(),
		endedAt: row.ended_at?.toISOString() ?? null,
		targetId: row.target_id ?? null,
		/** The target's delivery URL now; it may have changed since this attempt. Crane targets have none. */
		url: row.current_kind === "http" ? (row.delivery_url as string | null) : null,
		...(payload
			? {
					responseBody: row.response_body?.toString("base64") ?? null,
					encoding: "base64",
					request: {
						method,
						contentType: (row.processed_content_type ?? row.content_type ?? null) as string | null,
						headers: Object.fromEntries(
							forwardedHeaders(stored, null, {
								eventId: row.event_id,
								executionId: row.execution_id,
								attempt: row.execution_attempt,
								role: row.role,
							}),
						),
						body: Buffer.from(row.processed_body ?? row.accepted_body).toString("base64"),
					},
				}
			: {}),
	};
}

/** Freeze the replayable IDs selected by the current filters, independent of pagination. */
export async function selectReplayEvents(pool: Pool, actor: Actor, input: Omit<Parameters<typeof listEvents>[2], "view" | "limit" | "cursor">) {
	const ids: string[] = [];
	const allowed = new Map<string, boolean>();
	let after: string | undefined;
	let scanned = 0;
	do {
		const page = await listEvents(pool, actor, {
			...input,
			view: "requests",
			withCounts: false,
			limit: 200,
			cursor: after,
		});
		scanned += page.items.length;
		if (scanned > 10_000) throw new AppError("selection_too_large", 413, "Narrow the filters before selecting across more than 10000 events");
		for (const event of page.items) {
			if (event.ingressOutcome !== "accept") continue;
			if (!allowed.has(event.projectId)) allowed.set(event.projectId, (await actorPermissions(pool, actor, { type: "project", id: event.projectId })).has("events.replay"));
			if (!allowed.get(event.projectId)) continue;
			ids.push(event.id);
			if (ids.length > 1000) throw new AppError("selection_too_large", 413, "Narrow the filters to at most 1000 replayable events per operation");
		}

		after = page.nextCursor ?? undefined;
	} while (after);

	return { ids, count: ids.length };
}
