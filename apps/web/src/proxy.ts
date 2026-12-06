import { NextResponse, type NextRequest } from "next/server";
import { getServices } from "@lib/server";

/**
 * First-install flow. Until the installation has an owner, every page sends the visitor to /setup;
 * afterwards /setup is closed and leads to sign-in (or the dashboard when already signed in).
 * The state is read on each page request so redirects stop the moment setup completes.
 */
async function installationConfigured() {
	try {
		const row = (await getServices().pool.query("SELECT bootstrap_state='complete' AS configured FROM payloadbay.installation WHERE singleton")).rows[0];

		return Boolean(row?.configured);
	} catch {
		// Without a readable installation state, leave routing alone.
		return null;
	}
}

export async function proxy(request: NextRequest) {
	const configured = await installationConfigured();
	if (configured === null) return NextResponse.next();

	const { pathname } = request.nextUrl;
	if (pathname === "/setup") {
		if (!configured) return NextResponse.next();
		const signedIn = request.cookies.getAll().some((cookie) => cookie.name.endsWith("session_token"));

		return NextResponse.redirect(new URL(signedIn ? "/" : "/login", request.url));
	}

	return configured ? NextResponse.next() : NextResponse.redirect(new URL("/setup", request.url));
}

export const config = {
	// Pages only: the API, ingress, framework and static files, brand assets and the docs stay reachable.
	matcher: ["/((?!api|ingress|_next|brand|docs|favicon\\.ico|.*\\.[a-zA-Z0-9]+$).*)"],
};
