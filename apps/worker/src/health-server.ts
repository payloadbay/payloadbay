import { createServer } from "node:http";
import type { Pool } from "pg";

/** The worker's HTTP readiness check: `GET /health` answers once the database is reachable. */
export function createHealthServer(pool: Pool) {
	return createServer(async (request, response) => {
		if (request.url !== "/health" || request.method !== "GET") {
			response.writeHead(404).end();

			return;
		}

		try {
			await pool.query("SELECT 1");
			response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ready: true }));
		} catch {
			response.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ ready: false }));
		}
	});
}
