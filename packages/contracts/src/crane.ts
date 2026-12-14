import { z } from "zod";

export const craneCompletion = z
	.object({
		leaseToken: z.string().regex(/^[a-f0-9]{64}$/),
		result: z.union([
			z
				.object({
					status: z.number().int().min(100).max(599),
					bodyBase64: z
						.string()
						.max(87384)
						.regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
						.refine((value) => Buffer.from(value, "base64").length <= 65536),
					contentType: z.string().max(1024),
				})
				.strict(),
			z.object({ networkError: z.literal("local_delivery_failed") }).strict(),
		]),
	})
	.strict();

const targetIds = z
	.array(z.uuid())
	.min(1)
	.max(64)
	.refine((ids) => new Set(ids).size === ids.length, "List each target once");

/** What people call a Crane, such as "My laptop". */
const craneName = z.string().trim().min(1, "Enter a name.").max(100);

/** Take targets that another Crane credential serves out of it instead of refusing with `crane_target_bound`. */
const move = z.boolean().optional();

/** A new project Crane credential: its targets by ID and an optional name. */
export const craneCredentialCreateInput = z.object({ targetIds, name: craneName.optional(), move }).strict();

/** Crane targets to bind to a project credential, by target ID. */
export const craneCredentialTargetsInput = z.object({ targetIds, move }).strict();

/** Rename a project Crane credential. */
export const craneCredentialUpdateInput = z.object({ name: craneName }).strict();
