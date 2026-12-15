import type { createAuth } from "@domain/auth-runtime";

/** When the current browser session signed in; renewing a session keeps this time. Null without a session. */
export async function currentSignIn(identity: ReturnType<typeof createAuth>, request: Request) {
	const current = await identity.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });

	return current ? new Date(current.session.createdAt) : null;
}
