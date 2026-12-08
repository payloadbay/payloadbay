import { craneRoute } from "@api/crane";
import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { craneCompletion } from "@contracts/crane";
import { completeCraneDelivery } from "@domain/crane";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ deliveryId: string }> }) {
	return craneRoute(request, async ({ pool }, token) => {
		const input = await readJson(request, craneCompletion, 100000);
		await completeCraneDelivery(pool, token, uuid((await params).deliveryId), input.leaseToken, input.result);

		return new Response(null, { status: 204 });
	});
}
