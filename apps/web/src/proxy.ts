import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { readServerConfig } from "@domain/config";
import { database } from "@domain/db";

/**
 * First-install routing. Until the instance has an owner, every page leads to /setup:
 * sign-up is off and unknown addresses get no code, so /login would accept an email and
 * then wait for a code that never arrives. Once set up, /setup leads to sign-in instead.
 *
 * The state is read on every page request (no cache), so the redirect stops the moment
 * setup completes. If the read fails, the request goes through unchanged.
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

export async function proxy(request: NextRequest) {
	const { pathname } = request.nextUrl;
	const onSetup = pathname === "/setup";

	const configured = await isConfigured();
	if (configured === undefined) return NextResponse.next();

	if (!configured && !onSetup) return NextResponse.redirect(new URL("/setup", request.url));
	if (configured && onSetup) return NextResponse.redirect(new URL(getSessionCookie(request) ? "/" : "/login", request.url));

	return NextResponse.next();
}

export const config = {
	// Pages only: not the API, ingress, Next assets, brand files, docs or anything with a file extension.
	matcher: ["/((?!api/|api$|ingress/|ingress$|_next/|brand/|docs/|docs$|.*\\..*).*)"],
};
