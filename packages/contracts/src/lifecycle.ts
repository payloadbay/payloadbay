import { z } from "zod";
import { emailContent } from "./notification-channels.ts";

const bytes = z.custom<string | Uint8Array>((value) => typeof value === "string" || value instanceof Uint8Array);
const response = z
	.object({
		status: z.number().int().min(200).max(599),
		body: bytes,
		headers: z
			.record(
				z
					.string()
					.regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)
					.refine((value) => !["set-cookie", "connection", "transfer-encoding", "content-length", "upgrade", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer"].includes(value.toLowerCase())),
				z.string().refine((value) => !/[\r\n\x00]/.test(value)),
			)
			.optional(),
	})
	.strict();
const metadata = z.record(z.string(), z.unknown()).refine((value) => {
	try {
		return new TextEncoder().encode(JSON.stringify(value)).byteLength <= 8192;
	} catch {
		return false;
	}
});

const event = z.object({ body: bytes, contentType: z.string().min(1), metadata: metadata.optional() }).strict();

/** Target names chosen by `ctx.setTarget`: delivery goes only to these targets of the route's group, skipping its rules. */
export const scriptTargets = z.array(z.string().trim().min(1).max(100)).min(1).max(20);

export const ingressDecision = z.discriminatedUnion("kind", [
	z
		.object({
			kind: z.literal("accept"),
			event,
			response,
			targets: scriptTargets.optional(),
		})
		.strict(),
	z.object({ kind: z.literal("reject"), response }).strict(),
	z.object({ kind: z.literal("respondOnly"), response }).strict(),
]);

/** What a processing script hands to delivery instead of the stored event. */
const deliveredEvent = z.object({ body: bytes, contentType: z.string().min(1).max(255) }).strict();

const handledDecision = z.discriminatedUnion("kind", [
	z
		.object({
			kind: z.literal("complete"),
			event: deliveredEvent.optional(),
			targets: scriptTargets.optional(),
			/** Deliver through this connection (a chat webhook) instead of the route's destination. */ connection: z.uuid().optional(),
		})
		.strict(),
	z.object({ kind: z.literal("retry"), reason: z.string().max(256), delayMs: z.number().int().min(0).max(3600000).optional() }).strict(),
	z.object({ kind: z.literal("fail"), reason: z.string().max(256) }).strict(),
]);

/** What becomes of a stored event. `discard` delivers nothing and deletes the event. */
export const processingDecision = z.union([handledDecision, z.object({ kind: z.literal("discard") }).strict()]);

export const notificationDecision = z.union([z.object({ kind: z.literal("email"), message: emailContent }).strict(), handledDecision]);

const middlewareHeaders = z
	.record(
		z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
		z.string().refine((value) => !/[\r\n\x00]/.test(value)),
	)
	.refine((value) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 16384);
const middlewareContentType = z
	.string()
	.min(1)
	.max(256)
	.refine((value) => !/[\r\n\x00]/.test(value));
const boundedPatchBody = bytes.refine((value) => (typeof value === "string" ? new TextEncoder().encode(value).byteLength : value.byteLength) <= 1048576);

export const ingressMiddlewareDecision = z.union([
	z
		.object({
			kind: z.literal("continue"),
			patch: z
				.object({ request: z.object({ headers: middlewareHeaders.optional(), contentType: middlewareContentType.optional() }).strict().optional() })
				.strict()
				.optional(),
		})
		.strict(),
	ingressDecision,
]);

export const processingMiddlewareDecision = z.union([
	z
		.object({
			kind: z.literal("continue"),
			patch: z
				.object({ event: z.object({ body: boundedPatchBody.optional(), contentType: middlewareContentType.optional(), metadata: metadata.optional() }).strict().optional() })
				.strict()
				.optional(),
		})
		.strict(),
	processingDecision,
]);

export function validateDecision(stage: string, value: unknown) {
	const schema = stage === "ingress" ? ingressDecision : stage === "processing" ? processingDecision : stage === "ingress_middleware" ? ingressMiddlewareDecision : stage === "processing_middleware" ? processingMiddlewareDecision : stage === "notification" ? notificationDecision : undefined;
	const parsed = schema?.safeParse(value);
	if (!parsed?.success) throw Error("Invalid stage outcome");

	return parsed.data;
}
