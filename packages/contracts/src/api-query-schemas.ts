import { z } from "zod";
import { pageQuery } from "./api.ts";
import { scopeSchema } from "./resources.ts";
import { middlewareScope } from "./code.ts";
import { usageWindowInput } from "./usage.ts";
import { auditQuery } from "./audit.ts";

const scopeQuery = z.object({ scopeType: scopeSchema.shape.type, scopeId: scopeSchema.shape.id });
const states = z.array(z.enum(["queued", "running", "delivering", "retry_wait", "succeeded", "failed_terminal", "reject", "respondOnly", "error", "accept", "delivered", "delivery_failed"])).optional();
const selection = z.object({
	projectId: z.uuid().optional(),
	workspaceId: z.uuid().optional(),
	organizationId: z.uuid().optional(),
	endpointId: z.uuid().optional(),
	publicationId: z.uuid().optional(),
	state: states,
	q: z.string().max(200).optional().describe("Event ID or execution ID prefix, route name or URL name, or HTTP method"),
	method: z.string().max(16).optional(),
	from: z.iso.datetime({ offset: true }).optional().describe("Only events received at or after this time"),
	to: z.iso.datetime({ offset: true }).optional().describe("Only events received at or before this time"),
	tab: z.enum(["attention", "progress"]).optional().describe("attention: retrying, waiting for a target or failed; progress: queued, running or held by a paused route"),
});
const events = selection.extend({
	...pageQuery.shape,
	view: z.enum(["requests", "attempts"]).default("requests"),
	counts: z.enum(["true"]).optional().describe("Also return counts per quick tab for the same filters"),
});

/** One place at a time; without any, the overview covers every project the caller can read. */
export const overviewQuery = z.object({ endpointId: z.uuid().optional(), organizationId: z.uuid().optional(), workspaceId: z.uuid().optional() }).refine((value) => Object.values(value).filter(Boolean).length <= 1, "Choose one of route, workspace or organization");

/** Recognized HTTP filters, reusing canonical scope, page and usage primitives. */
export const apiQuerySchemas: Record<string, z.ZodType> = {
	"/api/v1/overview": overviewQuery,
	"/api/v1/audit": auditQuery.extend({ scopeType: scopeSchema.shape.type.optional(), scopeId: scopeSchema.shape.id.optional() }).refine((value) => Boolean(value.scopeType) === Boolean(value.scopeId), "Choose a complete audit scope"),
	"/api/v1/changes": z.object({
		scopeType: z.enum(["instance", "workspace", "project", "accessible"]),
		scopeId: z.uuid(),
		after: z
			.string()
			.regex(/^[0-9]+$/)
			.optional(),
	}),
	"/api/v1/endpoints/{endpointId}/publications": z.object({ id: z.uuid().optional() }),
	"/api/v1/events": events,
	"/api/v1/events/replay-selection": selection,
	"/api/v1/invitations": scopeQuery,
	"/api/v1/members": scopeQuery,
	"/api/v1/middleware": z.object({ scopeType: middlewareScope.shape.type, scopeId: middlewareScope.shape.id }),
	"/api/v1/notification-channels/{channelId}": z.object({ revisionId: z.uuid().optional() }),
	"/api/v1/notifications": z.object({ account: z.literal("true").optional(), scopeType: z.enum(["instance", "workspace", "project"]).optional(), scopeId: z.uuid().optional() }).refine((value) => (value.account === "true" ? !value.scopeType && !value.scopeId : Boolean(value.scopeType && value.scopeId)), "Choose an account inbox or a complete notification scope"),
	"/api/v1/organizations/{organizationId}/usage": usageWindowInput,
	"/api/v1/projects/{projectId}/events": events.omit({ projectId: true, workspaceId: true, organizationId: true }),
	"/api/v1/projects": z.object({ workspaceId: z.uuid().optional() }),
	"/api/v1/secrets": scopeQuery,
	"/api/v1/shared-code": scopeQuery,
	"/api/v1/tokens": z.object({ scopeType: z.enum(["personal", "instance", "organization", "workspace", "project"]), scopeId: z.uuid().optional() }).refine((value) => value.scopeType === "personal" || Boolean(value.scopeId), "Choose a complete token scope"),
};
