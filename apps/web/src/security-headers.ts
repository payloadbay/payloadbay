/**
 * Browser security headers for the web app. Pure functions: the proxy supplies the request
 * environment, so everything here is testable without a server.
 *
 * Every response gets the enforced baseline (framing, MIME sniffing, referrer, powerful features,
 * opener isolation, HSTS on https). Page responses additionally get a full Content-Security-Policy
 * with a per-request script nonce.
 */

export type SecurityHeaderOptions = {
	/** The configured public URL; Strict-Transport-Security is sent only when it is https. */
	publicUrl: string;
	/** Raw PAYLOADBAY_FRAME_ANCESTORS value; unset or invalid means no framing at all. */
	frameAncestors?: string;
	/** Next's dev server needs eval for refresh and source maps. */
	development?: boolean;
};

const frameSources = /^(?:'none'|'self'|https?:\/\/(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?)$/i;

/** The frame-ancestors source list: `'none'` unless every configured token is `'self'` or an origin. */
export function resolveFrameAncestors(value: string | undefined): string[] {
	const tokens = (value ?? "").split(/[\s,]+/).filter(Boolean);
	if (!tokens.length || tokens.includes("'none'") || !tokens.every((token) => frameSources.test(token))) return ["'none'"];

	return [...new Set(tokens)];
}

export const permissionsPolicy = ["accelerometer", "autoplay", "bluetooth", "camera", "display-capture", "geolocation", "gyroscope", "hid", "magnetometer", "microphone", "midi", "payment", "serial", "usb", "xr-spatial-tracking"].map((feature) => `${feature}=()`).join(", ");

/** Directives that are safe on every response, including API responses. */
function baselinePolicy(ancestors: string[]) {
	return [`frame-ancestors ${ancestors.join(" ")}`, "base-uri 'self'", "form-action 'self'", "object-src 'none'"];
}

export function securityHeaders({ publicUrl, frameAncestors }: Pick<SecurityHeaderOptions, "publicUrl" | "frameAncestors">): Record<string, string> {
	const ancestors = resolveFrameAncestors(frameAncestors);
	const headers: Record<string, string> = {
		"X-Content-Type-Options": "nosniff",
		"Referrer-Policy": "strict-origin-when-cross-origin",
		"Permissions-Policy": permissionsPolicy,
		"Cross-Origin-Opener-Policy": "same-origin",
		"Content-Security-Policy": baselinePolicy(ancestors).join("; "),
	};
	if (ancestors.join(" ") === "'none'") headers["X-Frame-Options"] = "DENY";
	else if (ancestors.join(" ") === "'self'") headers["X-Frame-Options"] = "SAMEORIGIN";
	if (/^https:\/\//i.test(publicUrl)) headers["Strict-Transport-Security"] = "max-age=31536000";

	return headers;
}

/** Whether the full page policy is enforced. Report-only until the browser lane shows no violations. */
export const pagePolicyEnforced = false;

export function pagePolicy(nonce: string, options: Pick<SecurityHeaderOptions, "frameAncestors" | "development">) {
	return [
		"default-src 'self'",
		`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${options.development ? " 'unsafe-eval'" : ""}`,
		// Component libraries and the code editor set inline styles at runtime.
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob:",
		"font-src 'self' data:",
		"connect-src 'self'",
		"worker-src 'self' blob:",
		"manifest-src 'self'",
		...baselinePolicy(resolveFrameAncestors(options.frameAncestors)),
	].join("; ");
}

/** The header carrying the page policy. */
export const pagePolicyHeader = pagePolicyEnforced ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only";

export function newNonce() {
	return btoa(crypto.randomUUID());
}
