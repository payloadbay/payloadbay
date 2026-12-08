import type { Pool } from "pg";
import type { ServerConfig } from "../../../../packages/domain/src/config.ts";
import { runDelivery } from "../../../../packages/domain/src/delivery.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Send one queued delivery. A job for a delivery that is not due or already settled does nothing. */
export function deliverTask(pool: Pool, config: ServerConfig) {
	return async (input: unknown) => {
		const deliveryId = (input as { deliveryId?: unknown } | null)?.deliveryId;
		if (typeof deliveryId !== "string" || !uuid.test(deliveryId)) throw Error("Invalid delivery job");
		await runDelivery(pool, deliveryId, { encryptionKey: config.encryptionKey, timeoutMs: config.httpTimeoutMs });
	};
}
