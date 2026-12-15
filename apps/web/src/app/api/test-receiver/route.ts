import { testReceiverAnswer } from "@contracts/test-receiver";

export const dynamic = "force-dynamic";

/**
 * The built-in test receiver for destinations: always 200, for anyone. It never reads the request, so nothing is stored or
 * reflected. This instance's own deliveries to it are answered without a connection (see `targetFetch`).
 */
export function POST() {
	return new Response(testReceiverAnswer, { headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" } });
}

export const GET = POST;

export const PUT = POST;

export const PATCH = POST;

export const DELETE = POST;
