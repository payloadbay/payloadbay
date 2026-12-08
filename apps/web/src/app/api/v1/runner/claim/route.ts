import { runnerRoute } from "@api/runner";
import { readOptionalJson } from "@api/handler";
import { runnerClaim } from "@contracts/runner";
import { claimRunnerDelivery } from "@domain/runner";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	return runnerRoute(request, async ({ pool, config }, token) => {
		// A single-target Runner claims without a body; a Runner serving several targets names their keys.
		const input = await readOptionalJson(request, runnerClaim, {}, 16384);
		const delivery = await claimRunnerDelivery(pool, token, config.encryptionKey, input);

		return delivery ? Response.json(delivery) : new Response(null, { status: 204 });
	});
}
