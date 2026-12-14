import { z } from "zod";
import { middlewareScope } from "./code.ts";
import { pageQuery } from "./api.ts";

const scopeTypes = ["instance", "organization", "workspace", "project", "endpoint"] as const;

/** Filters of an audit page. They apply on the server, so a match on an older page is found too. */
export const auditFilterQuery = z.object({
	q: z.string().trim().max(200).optional().describe("Matches the action key, the actor's name or email, and the recorded resource name or ID"),
	actor: z.string().max(200).optional().describe("Only entries by this user ID, or `system`"),
	operation: z.string().max(200).optional().describe("Only entries with this action key, for example `membership.removed`"),
	scope: z
		.string()
		.regex(new RegExp("^(" + scopeTypes.join("|") + "):[0-9a-f-]{36}$"))
		.optional()
		.describe("Only entries recorded on this scope, written `type:id`, for example `project:<id>`"),
	from: z.iso.datetime({ offset: true }).optional().describe("Only entries at or after this time"),
	to: z.iso.datetime({ offset: true }).optional().describe("Only entries before this time"),
	facets: z.enum(["true"]).optional().describe("Also return every actor, action and scope of the unfiltered log, for filter options"),
});

export const auditQuery = pageQuery.extend(auditFilterQuery.shape);

export const auditPageSchema = z.object({
	items: z.array(
		z.object({
			id: z.uuid(),
			actor: z.string(),
			actorName: z.string().nullable(),
			operation: z.string(),
			scope: middlewareScope,
			resourceId: z.string().nullable(),
			resourceName: z.string().nullable(),
			scopeName: z.string().nullable(),
			createdAt: z.iso.datetime(),
		}),
	),
	nextCursor: z.string().nullable(),
	/** Present when `facets=true`: the options for the filters, from the whole log of the scope. */
	facets: z
		.object({
			actors: z.array(z.object({ id: z.string(), name: z.string().nullable() })),
			operations: z.array(z.string()),
			scopes: z.array(z.object({ type: z.enum(scopeTypes), id: z.string(), name: z.string().nullable() })),
		})
		.optional(),
});

export type AuditPage = z.infer<typeof auditPageSchema>;
