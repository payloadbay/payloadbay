import type { Pool } from "pg";
import { checkLicense } from "../../../packages/domain/src/ee/licensing.ts";
import { startPeriodic } from "./periodic.ts";

const minuteMs = 60_000;

/** Looks more often than the hourly check of an online license is due, so one missed answer is made up for quickly. */
export function startLicenseProducer(pool: Pool, intervalMs = 10 * minuteMs) {
	return startPeriodic(() => checkLicense(pool), "The license could not be checked", intervalMs);
}
