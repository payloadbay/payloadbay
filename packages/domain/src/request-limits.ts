import type { Pool } from "pg";
import { AppError } from "../../contracts/src/errors.ts";

/** Counts one request against every key in fixed one minute windows and refuses it once a key is over its limit. */
export async function limitRequests(pool: Pool, keys: Record<string, number>, message: string, code = "request_limit") {
	for (const [key, limit] of Object.entries(keys)) {
		const row = (await pool.query("INSERT INTO payloadbay.auth_request_window AS quota(key,window_started_at,count) VALUES($1,clock_timestamp(),1) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN quota.window_started_at<=clock_timestamp()-interval '1 minute' THEN 1 ELSE least(quota.count+1,$2::integer+1) END,window_started_at=CASE WHEN quota.window_started_at<=clock_timestamp()-interval '1 minute' THEN clock_timestamp() ELSE quota.window_started_at END RETURNING count", [key, limit])).rows[0];
		if (row.count > limit) throw new AppError(code, 429, message);
	}
}
