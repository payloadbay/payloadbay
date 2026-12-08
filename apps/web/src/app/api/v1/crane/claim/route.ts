import { craneRoute } from "@api/crane";
import { claimCraneDelivery } from "@domain/crane";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	return craneRoute(request, async ({ pool, config }, token) => {
		const delivery = await claimCraneDelivery(pool, token, config.encryptionKey);

		return delivery ? Response.json(delivery) : new Response(null, { status: 204 });
	});
}
