import { craneRoute } from "@api/crane";
import { openCraneStream } from "@domain/crane-stream";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

/** The Crane's permanent tunnel: a long-lived NDJSON stream of requests to deliver, pushed as they are queued. */
export async function GET(request: Request) {
	return craneRoute(request, async ({ pool, config }, token) => {
		const stream = await openCraneStream(pool, token, config.encryptionKey, request.signal);

		// Proxies must pass each line through at once instead of buffering the response.
		return new Response(stream, { headers: { "content-type": "application/x-ndjson", "x-accel-buffering": "no" } });
	});
}
