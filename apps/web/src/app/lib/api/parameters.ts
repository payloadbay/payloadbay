import { z } from "zod";
import { AppError } from "@contracts/errors";

export function uuid(value: string) {
	const parsed = z.uuid().safeParse(value);
	if (!parsed.success) throw new AppError("invalid_input", 400, "Invalid resource identifier");

	return parsed.data;
}

/**
 * The resource version a write is based on, from `If-Match`. Versions start at 1; a resource that may not exist yet
 * (a route's flow before its first save) passes `minimum` 0, so "nothing saved yet" can be stated too.
 */
export function version(request: Request, minimum: 0 | 1 = 1) {
	const raw = request.headers.get("if-match");
	if (!raw || !/^"[0-9]+"$/.test(raw) || (raw !== '"0"' && raw.startsWith('"0')) || Number(raw.slice(1, -1)) < minimum) throw new AppError("version_required", 428, "Provide the current resource version");

	return Number(raw.slice(1, -1));
}
