import { z } from "zod";
import { tokenScopeSchema, scopeSchema, grantInput } from "./resources.ts";
import { codeScope } from "./code.ts";
import { emailBranding } from "./notification-channels.ts";
import { flowDefinition } from "./flow.ts";

export const bootstrapInput = z.discriminatedUnion("action", [
	z
		.object({
			action: z.literal("request-code"),
			secret: z.string().min(1).max(512),
			email: z.email().max(254),
			name: z.string().trim().min(1).max(100),
		})
		.strict(),
	z.object({ action: z.literal("complete"), secret: z.string().min(1).max(512) }).strict(),
]);

export const emailPreviewInput = z.object({ branding: emailBranding, kind: z.enum(["login", "invitation", "alert"]) }).strict();

/** A route's code is generated from its flow, so a draft only takes its bindings: pinned helpers and secret versions. */
export const draftInput = z.object({ sharedBindings: z.record(z.string(), z.uuid()).optional(), secretBindings: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/), z.uuid()).optional() }).strict();

/** Save a route's flow; the saved flow's version goes in `If-Match`. */
export const flowInput = z.object({ definition: flowDefinition }).strict();

export const publicationInput = z.object({ expectedVersion: z.number().int().positive(), draftVersions: z.object({ ingress: z.number().int().positive(), processing: z.number().int().positive() }).strict(), note: z.string().trim().max(500).optional() }).strict();

export const activationInput = z.object({ publicationId: z.uuid(), expectedVersion: z.number().int().positive(), archived: z.boolean().optional() }).strict();

export const eventReplayInput = z
	.object({
		publicationPolicy: z.enum(["original", "current", "selected"]).optional(),
		sourceExecutionId: z.uuid().optional(),
		publicationId: z.uuid().optional(),
		reevaluate: z.boolean().optional(),
	})
	.strict();

export const bulkReplayInput = z
	.object({
		eventIds: z.array(z.uuid()).min(1).max(1000),
		publicationPolicy: z.enum(["original", "current", "selected"]),
		publicationId: z.uuid().optional(),
		reevaluate: z.boolean().optional(),
	})
	.strict();

export const invitationInput = z
	.object({
		scope: scopeSchema,
		email: z.email().max(254),
		grants: z
			.array(grantInput.omit({ userId: true }))
			.min(1)
			.max(32),
	})
	.strict();

export const onboardingInput = z.object({ name: z.string().trim().min(1).max(100), slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) }).strict();

export const endpointInput = z
	.object({
		name: z.string().trim().min(1).max(100),
		slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
		groupId: z.uuid(),
		priority: z.union([z.literal(0), z.literal(50)]).optional(),
	})
	.strict();

const secretNote = z.string().trim().max(200).optional();

export const secretInput = z
	.object({
		scope: scopeSchema,
		name: z.string().min(1).max(100),
		value: z.string().min(1).max(8192),
		note: secretNote,
	})
	.strict();

/** How long a route also accepts the old value after a rotation: not at all, one hour or 24 hours. */
export const secretOverlapSeconds = z.union([z.literal(0), z.literal(3600), z.literal(86400)]);

const rotatedRoutes = z.array(z.uuid()).max(200);

/** `expectedVersion` is the newest version the caller knows, so two people rotating at once don't overwrite each other. */
export const secretRotateInput = z
	.object({
		value: z.string().min(1).max(8192),
		note: secretNote,
		expectedVersion: z.number().int().positive(),
		endpointIds: rotatedRoutes,
		overlapSeconds: secretOverlapSeconds,
	})
	.strict();

export const secretSwitchInput = z.object({ endpointIds: rotatedRoutes.min(1), overlapSeconds: secretOverlapSeconds }).strict();

export const secretImportInput = z.object({ scope: scopeSchema, source: z.string().min(1).max(262144) }).strict();

export const helperImportInput = z.object({ scope: codeScope, body: z.string().max(131072), exports: z.array(z.string().max(100)).min(1).max(100) }).strict();

export const invitationAcceptInput = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();

export const tokenRevokeInput = z.object({ scope: tokenScopeSchema, id: z.uuid() }).strict();

export const emptyCommandInput = z.object({}).strict();

/** A route's delivery options: the time to live of its events in seconds (1 second to 30 days), or null for none. */
/** Change a route's delivery: its time to live, its target group, or both. */
export const endpointDeliveryInput = z
	.object({ name: z.string().trim().min(1).max(100).optional(), deliveryTtlSeconds: z.number().int().min(1).max(2592000).nullable().optional(), groupId: z.uuid().optional() })
	.strict()
	.refine((value) => value.name !== undefined || value.deliveryTtlSeconds !== undefined || value.groupId !== undefined, "Provide name, deliveryTtlSeconds or groupId");
