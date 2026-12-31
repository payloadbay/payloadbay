import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { readCaptchaUrl, readServerConfig } from "@domain/config";
import { resolveBaseUrl } from "@domain/base-url";
import { database } from "@domain/db";
import { newNonce, securityHeaders, showsEmailPreview } from "./security-headers";

/**
 * First-install routing. Until the instance has an owner, every page leads to /setup:
 * sign-up is off and unknown addresses get no code, so /login would accept an email and
 * then wait for a code that never arrives. Once set up, /setup leads to sign-in instead.
 *
 * The state is read on every page request (no cache), so the redirect stops the moment
 * setup completes. If the read fails, the request goes through unchanged.
 *
 * Every response it handles also carries the browser security headers (see security-headers.ts).
 * Ingress responses are left alone: they set their own sandboxing headers.
 */

type Pool = ReturnType<typeof database>;

const holder = globalThis as typeof globalThis & { payloadbayProxyPool?: Pool };

function pool() {
	return (holder.payloadbayProxyPool ??= database(readServerConfig(process.env).databaseUrl));
}

async function isConfigured(): Promise<boolean | undefined> {
	try {
		const row = (await pool().query("SELECT bootstrap_state='complete' AS configured FROM payloadbay.installation WHERE singleton")).rows[0];

		return Boolean(row?.configured);
	} catch {
		return undefined;
	}
}

function isApi(pathname: string) {
	return pathname === "/api" || pathname.startsWith("/api/");
}

/** The API and the public reference pages never redirect to setup. */
function redirects(pathname: string) {
	return !isApi(pathname) && pathname !== "/docs" && !pathname.startsWith("/docs/");
}

function redirectTarget(request: NextRequest, configured: boolean | undefined) {
	const { pathname } = request.nextUrl;
	if (configured === undefined) return undefined;
	if (!configured && pathname !== "/setup") return "/setup";
	if (configured && pathname === "/setup") return getSessionCookie(request) ? "/" : "/login";

	return undefined;
}

export async function proxy(request: NextRequest) {
	const { pathname } = request.nextUrl;
	const frameAncestors = process.env.PAYLOADBAY_FRAME_ANCESTORS;
	const development = process.env.NODE_ENV !== "production";
	const configured = redirects(pathname) ? await isConfigured() : undefined;
	const target = redirectTarget(request, configured);
	// The page policy goes on the request too, so Next stamps its own inline scripts with the nonce.
	const headers = securityHeaders({
		publicUrl: resolveBaseUrl(process.env).href,
		frameAncestors,
		development,
		remoteImages: showsEmailPreview(pathname),
		captchaUrl: readCaptchaUrl(process.env),
		nonce: isApi(pathname) || target ? undefined : newNonce(),
	});
	// The policy goes on the request too, so Next stamps its own inline scripts with the nonce.
	const forwarded = new Headers(request.headers);
	if (!isApi(pathname) && !target) forwarded.set("Content-Security-Policy", headers["Content-Security-Policy"]);
	const response = target ? NextResponse.redirect(new URL(target, request.url)) : NextResponse.next({ request: { headers: forwarded } });
	for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);

	return response;
}

export const config = {
	// Everything but ingress, Next assets, brand files and anything with a file extension. The API is matched for its headers only.
	matcher: ["/((?!ingress/|ingress$|_next/|brand/|.*\\..*).*)"],
};
