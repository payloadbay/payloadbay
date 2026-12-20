import { getServices } from "@lib/server";
import { cachedReadiness, readInstallationReadiness } from "@domain/readiness";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

/** Public readiness for uptime monitors: 200 when the instance can deliver, 503 when it cannot. Needs no credential. */
const read = cachedReadiness(() => {
	const { pool, config } = getServices();

	return readInstallationReadiness(pool, config);
});

const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

export async function GET() {
	try {
		const readiness = await read();

		return Response.json(readiness, { status: readiness.ready ? 200 : 503, headers });
	} catch {
		// Server configuration that cannot be read stays private; the monitor only needs to know the instance is not ready.
		return Response.json({ ready: false }, { status: 503, headers });
	}
}
