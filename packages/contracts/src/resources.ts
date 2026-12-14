import { z } from "zod";
import { permissions } from "./permissions.ts";

export const scopeSchema = z.object({ type: z.enum(["instance", "organization", "workspace", "project"]), id: z.uuid() }).strict();

export const resourceInput = z.object({ parentId: z.uuid(), name: z.string().trim().min(1).max(100), slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) }).strict();

export const tokenScopeSchema = z.union([scopeSchema, z.object({ type: z.literal("personal") }).strict()]);

export const tokenInput = z
	.object({
		scope: tokenScopeSchema,
		workspaceIds: z.array(z.uuid()).min(1).max(200).optional(),
		name: z.string().trim().min(1).max(100),
		permissions: z.array(z.enum(permissions)).max(permissions.length),
		expiresAt: z.iso.datetime(),
	})
	.strict()
	.refine((value) => !value.workspaceIds || value.scope.type === "organization", { message: "Workspace restrictions require an organization scope", path: ["workspaceIds"] });

export const grantInput = z
	.object({
		scope: scopeSchema,
		userId: z.string().min(1).max(256),
		role: z.enum(["owner", "admin", "operator", "viewer", "custom"]),
		permissions: z.array(z.enum(permissions)).max(permissions.length),
	})
	.strict();

/** Removes a person's direct access to one scope; access inherited from a parent stays. */
export const memberRemovalInput = z
	.object({
		scope: scopeSchema,
		userId: z.string().min(1).max(256),
	})
	.strict();

/** Creation documentation excludes the instance scope rejected by the HTTP handler. */
export const tokenCreationInput = tokenInput.safeExtend({ scope: z.union([z.object({ type: z.enum(["organization", "workspace", "project"]), id: z.uuid() }).strict(), z.object({ type: z.literal("personal") }).strict()]) });

/** Renames an organization, workspace or project; its URL name stays. */
export const resourceRenameInput = z.object({ name: z.string().trim().min(1).max(100) }).strict();
