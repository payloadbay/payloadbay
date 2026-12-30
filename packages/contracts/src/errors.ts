import type { CompilationDiagnostic } from "./compilation.ts";
import type { Edition } from "./editions.ts";

export class AppError extends Error {
	constructor(
		public readonly code: string,
		public readonly status: number,
		public readonly publicMessage: string,
		public readonly details?: {
			diagnostics?: CompilationDiagnostic[];
			fieldErrors?: Record<string, string[]>;
			/** A finer, stable cause within `code`, such as `missing_permission`, `out_of_scope` or `token_revoked`. */
			reason?: string;
			/** The permission a `missing_permission` rejection needed. */
			permission?: string;
			/** The edition an `edition_required` rejection needed. */
			edition?: Edition;
			/** The scope a permission was checked in. */
			scope?: { type: string; id: string };
			/** What is wrong with a route's flow, each attributed to a step where possible (`invalid_flow`, `flow_invalid`). */
			problems?: { nodeId?: string; port?: string; message: string }[];
		},
	) {
		super(publicMessage);
	}
}

export function publicError(error: unknown, correlationId: string) {
	return {
		error: {
			code: error instanceof AppError ? error.code : "internal_error",
			message: error instanceof AppError ? error.publicMessage : "An unexpected error occurred",
			correlationId,
			...(error instanceof AppError && error.details?.diagnostics ? { diagnostics: error.details.diagnostics } : {}),
			...(error instanceof AppError && error.details?.fieldErrors ? { fieldErrors: error.details.fieldErrors } : {}),
			...(error instanceof AppError && error.details?.reason ? { reason: error.details.reason } : {}),
			...(error instanceof AppError && error.details?.permission ? { permission: error.details.permission } : {}),
			...(error instanceof AppError && error.details?.edition ? { edition: error.details.edition } : {}),
			...(error instanceof AppError && error.details?.scope ? { scope: error.details.scope } : {}),
			...(error instanceof AppError && error.details?.problems ? { problems: error.details.problems } : {}),
		},
	};
}
