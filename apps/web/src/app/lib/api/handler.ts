import { requestContext } from "@domain/request-context";
import type { RequestContextOptions, Principal } from "@domain/request-types";
import { AppError, publicError } from "@contracts/errors";

export async function handle(request: Request, options: RequestContextOptions, command: (context: { actor: Principal; correlationId: string }) => Promise<unknown>): Promise<Response> {
	let correlationId: string = crypto.randomUUID();
	try {
		const context = await requestContext(request, options);
		correlationId = context.correlationId;
		const result = await command(context);
		if (result instanceof Response) return result;

		return Response.json(result, { headers: { "x-correlation-id": correlationId, "cache-control": "no-store" } });
	} catch (error) {
		return Response.json(publicError(error, correlationId), { status: error instanceof AppError ? error.status : 500, headers: { "x-correlation-id": correlationId, "cache-control": "no-store" } });
	}
}

/**
 * The schema's messages per field path ("groupId", "targets.0.url"), so a client can tell which field is wrong.
 * Messages describe the expected shape only; submitted values are never echoed.
 */
function issueFields(error: unknown) {
	const issues = typeof error === "object" && error !== null && "issues" in error && Array.isArray(error.issues) ? (error.issues as { path?: PropertyKey[]; message?: string }[]) : [];
	const fields: Record<string, string[]> = {};
	for (const issue of issues.slice(0, 20)) {
		const path = (issue.path ?? []).map(String).join(".") || "(body)";
		(fields[path] ??= []).push(issue.message ?? "Invalid value");
	}

	return fields;
}

type PublicSchema<T> = { safeParse(value: unknown): { success: true; data: T } | { success: false; error: unknown } };

/** The unchanged request body, as a signature needs it. */
export async function readBytes(request: Request, limit: number) {
	const reader = request.body?.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	if (reader)
		try {
			while (true) {
				const piece = await reader.read();
				if (piece.done) break;
				length += piece.value.byteLength;
				if (length > limit) throw new AppError("body_too_large", 413, "Request body is too large");
				chunks.push(piece.value);
			}
		} finally {
			await reader.cancel().catch(() => {});
			reader.releaseLock();
		}

	const combined = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}

	return combined;
}

export async function readJson<T>(request: Request, schema: PublicSchema<T>, limit = 1048576): Promise<T> {
	if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") throw new AppError("unsupported_media_type", 415, "JSON content type is required");
	const body = await readBytes(request, limit);
	let value: unknown;
	try {
		value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
	} catch {
		throw new AppError("invalid_json", 400, "Request body must contain valid JSON");
	}

	const parsed = schema.safeParse(value);
	if (!parsed.success) {
		const fieldErrors = issueFields(parsed.error);

		// The message stays generic because the dashboard shows it to people; agents read `fieldErrors`.
		throw new AppError("invalid_input", 400, "Check the submitted values", Object.keys(fieldErrors).length ? { fieldErrors } : undefined);
	}

	return parsed.data;
}
