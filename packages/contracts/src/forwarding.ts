import { z } from "zod";

const headers = z.record(z.string().min(1).max(100), z.string().max(8192));
const url = z.url().max(2048);
const name = z.string().trim().min(1).max(100);

export const targetGroupInput = z
	.object({
		name,
		maxWaitSeconds: z.number().int().min(60).max(2592000).optional(),
	})
	.strict();

export const targetGroupUpdateInput = targetGroupInput.partial();

export const targetInput = z
	.object({
		name,
		deliveryUrl: url,
		healthUrl: url,
		deliveryHeaders: headers.optional(),
		healthHeaders: headers.optional(),
		position: z.number().int().min(1).max(1000).optional(),
		enabled: z.boolean().optional(),
		healthIntervalSeconds: z.number().int().min(2).max(3600).optional(),
		healthTimeoutMs: z.number().int().min(200).max(30000).optional(),
		deliveryTimeoutMs: z.number().int().min(1000).max(60000).optional(),
	})
	.strict();

export const targetUpdateInput = targetInput.partial();

export const forwardEndpointInput = z
	.object({
		name,
		slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
		groupId: z.uuid(),
		priority: z.union([z.literal(0), z.literal(50)]).optional(),
	})
	.strict();
