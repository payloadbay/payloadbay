import { z } from "zod";

export const runnerCompletion = z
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

const runnerTargetKey = z.string().regex(/^[a-z0-9_-]{1,64}$/);

/**
 * A claim body. `targets` names the keys this Runner serves; Core hands out only deliveries of bound targets with
 * those keys. A Runner that serves one target may send no body at all.
 */
export const runnerClaim = z
	.object({
		targets: z
			.array(runnerTargetKey)
			.min(1)
			.max(64)
			.refine((keys) => new Set(keys).size === keys.length, "List each target key once"),
	})
	.partial()
	.strict();

/** Runner targets to bind to a project credential, by target ID. */
export const runnerCredentialTargetsInput = z
	.object({
		targetIds: z
			.array(z.uuid())
			.min(1)
			.max(64)
			.refine((ids) => new Set(ids).size === ids.length, "List each target once"),
	})
	.strict();
