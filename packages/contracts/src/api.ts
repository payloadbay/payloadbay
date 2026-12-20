import { z } from "zod";

export const pageQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), cursor: z.string().max(512).optional() });

export const errorEnvelope = z.object({
	error: z.object({
		code: z.string(),
		message: z.string(),
		correlationId: z.string(),
		diagnostics: z
			.array(
				z.object({
					sourceId: z.string(),
					line: z.number().int().min(1),
					column: z.number().int().min(1),
					severity: z.literal("error"),
					code: z.string(),
					message: z.string(),
				}),
			)
			.max(20)
			.optional(),
		fieldErrors: z.record(z.string(), z.array(z.string())).optional(),
		reason: z.enum(["missing_permission", "out_of_scope", "token_revoked", "token_expired"]).optional(),
		permission: z.string().optional(),
		scope: z.object({ type: z.string(), id: z.string() }).optional(),
		problems: z
			.array(z.object({ nodeId: z.string().optional(), port: z.string().optional(), message: z.string() }))
			.max(200)
			.optional(),
	}),
});
