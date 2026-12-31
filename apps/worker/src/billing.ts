import type { Pool } from "pg";
import { reconcileBilling } from "../../../packages/domain/src/billing.ts";
import type { BillingConfig } from "../../../packages/domain/src/config.ts";

/** Keeps paid plans right even when a notification from the payment provider never arrived. */
export function startBillingProducer(pool: Pool, billing: BillingConfig, intervalMs = 60_000) {
	let active: Promise<unknown> | undefined;

	const tick = () => {
		active ??= reconcileBilling(pool, billing)
			.catch(() => console.error("Subscriptions could not be checked"))
			.finally(() => {
				active = undefined;
			});
	};

	const timer = setInterval(tick, intervalMs);
	timer.unref();
	tick();

	return {
		async stop() {
			clearInterval(timer);
			await active;
		},
	};
}
