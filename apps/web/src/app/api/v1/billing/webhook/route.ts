import { readBytes } from "@api/handler";
import { AppError, publicError } from "@contracts/errors";
import { receiveBillingEvent } from "@domain/billing";
import { getConfiguredServices } from "@lib/server";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

/** Called by the payment provider, not by a person: the signature replaces the session. An error status makes it try again. */
export async function POST(request: Request) {
	try {
		const { pool, config } = await getConfiguredServices();
		if (!config.billing) throw new AppError("not_found", 404, "Not found");

		return Response.json(await receiveBillingEvent(pool, config.billing, await readBytes(request, 262144), request.headers.get("creem-signature")), { headers: { "cache-control": "no-store" } });
	} catch (error) {
		return Response.json(publicError(error, crypto.randomUUID()), { status: error instanceof AppError ? error.status : 500, headers: { "cache-control": "no-store" } });
	}
}
