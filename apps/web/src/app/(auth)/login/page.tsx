import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AuthPanel } from "@components/auth-panel";
import { getConfiguredServices } from "@lib/server";

export const metadata: Metadata = { title: "Sign in" };

/** Whether this browser already has a session with active access, so signing in again would only send another email. */
async function signedIn() {
	try {
		const { pool, identity } = await getConfiguredServices();
		const session = await identity.api.getSession({ headers: await headers() });
		if (!session) return false;
		const admission = await pool.query("SELECT 1 FROM payloadbay.admission a JOIN payloadbay.installation i ON i.id=a.installation_id WHERE a.user_id=$1 AND a.active AND i.bootstrap_state='complete'", [session.user.id]);

		return Boolean(admission.rowCount);
	} catch {
		// If the check fails, the sign-in form is still the right page.
		return false;
	}
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ returnTo?: string }> }) {
	await connection();

	const returnTo = (await searchParams).returnTo === "/account" ? "/account" : "/";

	if (await signedIn()) redirect(returnTo);

	return <AuthPanel returnTo={returnTo} loginHint={process.env.PAYLOADBAY_LOGIN_HINT} />;
}
