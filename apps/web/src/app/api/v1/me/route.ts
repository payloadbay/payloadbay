import { passkeyEnrollmentRequired, passkeyPolicyRequired } from "@domain/organization-security";
import { protectedRoute } from "@api/protected";
import { actorPermissions } from "@domain/membership";
import { rolePermissions } from "@domain/authorization";
import { scriptsAvailable } from "@domain/executor-client";
import { deleteAccount } from "@domain/account-deletion";
import { currentLicense } from "@domain/ee/licensing";
import { currentSignIn } from "@api/session";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	return protectedRoute(request, async ({ pool, config }, actor) => {
		const installation = (await pool.query("SELECT id FROM payloadbay.installation WHERE singleton AND bootstrap_state='complete'")).rows[0];
		const user = (await pool.query('SELECT id,name,email FROM auth."user" WHERE id=$1', [actor.userId])).rows[0];

		return {
			user,
			passkeyEnrollmentRequired: await passkeyEnrollmentRequired(pool, actor.userId),
			passkeyRequired: await passkeyPolicyRequired(pool, actor.userId),
			instanceId: installation.id,
			permissions: [...(await actorPermissions(pool, actor, { type: "instance", id: installation.id }))],
			roles: rolePermissions,
			// What the instance is licensed for, so every page can say it before someone tries.
			edition: (await currentLicense(pool)).edition,
			// Whether plans can be bought here, so owners find the page.
			billing: Boolean(config.billing),
			// Lets every member see before writing a script whether this installation can run it.
			scripts: scriptsAvailable(config),
		};
	});
}

export async function DELETE(request: Request) {
	return protectedRoute(request, async ({ pool, identity, config }, actor) => {
		await deleteAccount(pool, actor, { signedInAt: await currentSignIn(identity, request), encryptionKey: config.encryptionKey });

		return new Response(null, { status: 204 });
	});
}
