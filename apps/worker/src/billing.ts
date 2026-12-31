import type { Pool } from "pg";
import { reconcileBilling } from "../../../packages/domain/src/billing.ts";
import type { BillingConfig } from "../../../packages/domain/src/config.ts";
import { startPeriodic } from "./periodic.ts";

/** Keeps paid plans right even when a notification from the payment provider never arrived. */
export function startBillingProducer(pool: Pool, billing: BillingConfig, intervalMs = 60_000) {
	return startPeriodic(() => reconcileBilling(pool, billing), "Subscriptions could not be checked", intervalMs);
}
