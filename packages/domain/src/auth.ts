import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { AppError } from "../../contracts/src/errors.ts";
import { transaction } from "./db.ts";
import { LOGIN_CODE_COOLDOWN_SECONDS } from "../../contracts/src/auth.ts";

export class LoginCodeRateLimitError extends AppError {
	constructor(public readonly retryAfterSeconds: number) {
		super("rate_limited", 429, "Wait before requesting another sign-in code");
	}
}

/** New addresses that may ask for a code within five minutes, across everyone. */
const newAddressLimit = 200;

/** Code requests one network may make within five minutes. Generous enough for an office behind one address. */
const clientRequestLimit = 20;

export async function requestLoginCode(pool: Pool, auth: { api: { sendVerificationOTP(input: { body: { email: string; type: "sign-in" } }): Promise<unknown> } }, email: string, limit = 5, prepareIdentity?: (email: string) => Promise<boolean>): Promise<{ success: boolean }> {
	const normalized = email.trim().toLowerCase();
	const admitted = await pool.query('SELECT u.id FROM auth."user" u JOIN payloadbay.admission a ON a.user_id=u.id WHERE lower(u.email)=$1 AND a.active', [normalized]);
	const quota = await reserveOTPRequest(pool, normalized, limit, Boolean(admitted.rowCount));
	if (!quota.allowed) throw new LoginCodeRateLimitError(quota.retry_after);
	try {
		if (admitted.rowCount || (await prepareIdentity?.(normalized))) await auth.api.sendVerificationOTP({ body: { email: normalized, type: "sign-in" } });
	} catch {
		console.error("Sign-in mail scheduling failed");
	}

	return { success: true };
}

/** Counts one code request against the visitor's network. Runs before anything that costs mail, another server or a lookup. */
export async function reserveClientRequest(pool: Pool, client: string, limit = clientRequestLimit) {
	await pruneOTPRequestState(pool);
	// The authentication library never clears its own counters, and with one per network they would pile up.
	await pool.query('DELETE FROM auth."rateLimit" WHERE id IN (SELECT id FROM auth."rateLimit" WHERE "lastRequest"<extract(epoch FROM clock_timestamp()-interval \'10 minutes\')*1000 LIMIT 1000 FOR UPDATE SKIP LOCKED)');
	const row = (
		await pool.query<{ count: number; retry_after: number }>(
			`INSERT INTO payloadbay.auth_request_window(key,window_started_at,count) VALUES($1,clock_timestamp(),1)
			ON CONFLICT(key) DO UPDATE SET
				count=CASE WHEN payloadbay.auth_request_window.window_started_at<=clock_timestamp()-interval '5 minutes' THEN 1 ELSE least(payloadbay.auth_request_window.count+1,$2::int+1) END,
				window_started_at=CASE WHEN payloadbay.auth_request_window.window_started_at<=clock_timestamp()-interval '5 minutes' THEN clock_timestamp() ELSE payloadbay.auth_request_window.window_started_at END
			RETURNING count,greatest(1,ceil(extract(epoch FROM(window_started_at+interval '5 minutes'-clock_timestamp()))))::int AS retry_after`,
			["otp-client:" + client, limit],
		)
	).rows[0];
	if (row.count > limit) throw new LoginCodeRateLimitError(row.retry_after);
}

/**
 * Removes people who asked for a code but never confirmed the address, a day later. Without this, open sign-up would keep a row
 * for every address anybody ever typed in. Invited people have an admission and stay.
 */
export async function pruneUnconfirmedIdentities(db: Pick<Pool, "query">) {
	await db.query(
		`DELETE FROM auth."user" WHERE id IN (
			SELECT u.id FROM auth."user" u
			WHERE u."emailVerified" IS NOT TRUE AND u."createdAt"<clock_timestamp()-interval '1 day'
				AND NOT EXISTS(SELECT 1 FROM payloadbay.admission a WHERE a.user_id=u.id)
				AND NOT EXISTS(SELECT 1 FROM payloadbay.grant_record g WHERE g.user_id=u.id)
				AND NOT EXISTS(SELECT 1 FROM auth.account c WHERE c."userId"=u.id)
				AND NOT EXISTS(SELECT 1 FROM auth.session s WHERE s."userId"=u.id)
				AND EXISTS(SELECT 1 FROM payloadbay.installation WHERE singleton AND bootstrap_state='complete')
			ORDER BY u."createdAt" LIMIT 100 FOR UPDATE OF u SKIP LOCKED)`,
	);
}

/** Counts an address nobody has admitted against the shared budget. Returns the seconds to wait when it is used up. */
async function reserveNewAddress(db: PoolClient, key: string) {
	const global = (
		await db.query(
			"INSERT INTO payloadbay.auth_request_window(key,window_started_at,count) VALUES('otp-global',clock_timestamp(),0) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN payloadbay.auth_request_window.window_started_at<=clock_timestamp()-interval '5 minutes' THEN 0 ELSE payloadbay.auth_request_window.count END,window_started_at=CASE WHEN payloadbay.auth_request_window.window_started_at<=clock_timestamp()-interval '5 minutes' THEN clock_timestamp() ELSE payloadbay.auth_request_window.window_started_at END RETURNING count,greatest(1,ceil(extract(epoch FROM(window_started_at+interval '5 minutes'-clock_timestamp()))))::int AS retry_after",
		)
	).rows[0];
	const existing = (await db.query("SELECT count(*)::int AS n FROM payloadbay.auth_request_window WHERE key=ANY($1::text[])", [[key, "otp-cooldown:" + key]])).rows[0].n;
	if (existing === 2) return null;
	if (global.count >= newAddressLimit) return global.retry_after as number;
	const state = (await db.query("SELECT count(*)::int AS n FROM payloadbay.auth_request_window WHERE key NOT LIKE 'otp-client:%'")).rows[0];
	if (state.n + 2 - existing > 10000) return 30;
	await db.query("UPDATE payloadbay.auth_request_window SET count=count+1 WHERE key='otp-global'");

	return null;
}

/** Admitted people have only their own limit: no number of requests for other addresses can keep them from signing in. */
async function reserveOTPRequest(pool: Pool, normalized: string, limit: number, admitted: boolean) {
	const key = createHash("sha256").update(normalized).digest("hex");

	return transaction(pool, async (db) => {
		await pruneOTPRequestState(db);
		if (!admitted) {
			const refusal = await reserveNewAddress(db, key);
			if (refusal) return { allowed: false, retry_after: refusal };
		}

		const result = await db.query<{ allowed: boolean; retry_after: number }>(
			`WITH quota AS (
			INSERT INTO payloadbay.auth_request_window(key,window_started_at,count) VALUES($1,clock_timestamp(),1)
			ON CONFLICT(key) DO UPDATE SET
				count=CASE WHEN payloadbay.auth_request_window.window_started_at<=clock_timestamp()-interval '5 minutes' THEN 1 ELSE least(payloadbay.auth_request_window.count+1,$2::int+1) END,
				window_started_at=CASE WHEN payloadbay.auth_request_window.window_started_at<=clock_timestamp()-interval '5 minutes' THEN clock_timestamp() ELSE payloadbay.auth_request_window.window_started_at END
			RETURNING count,window_started_at
		), cooldown AS (
			INSERT INTO payloadbay.auth_request_window(key,window_started_at,count)
			SELECT $3,clock_timestamp(),1 FROM quota WHERE count<=$2
			ON CONFLICT(key) DO UPDATE SET window_started_at=EXCLUDED.window_started_at
			WHERE payloadbay.auth_request_window.window_started_at<=clock_timestamp()-make_interval(secs=>$4::int)
			RETURNING key
		)
		SELECT count<=$2 AND EXISTS(SELECT 1 FROM cooldown) AS allowed,
			CASE WHEN count>$2 THEN greatest(1,ceil(extract(epoch FROM(window_started_at+interval '5 minutes'-clock_timestamp()))))::int ELSE $4::int END AS retry_after
		FROM quota`,
			[key, limit, "otp-cooldown:" + key, LOGIN_CODE_COOLDOWN_SECONDS],
		);

		return result.rows[0];
	});
}

/** For owner setup. The setup secret was checked before, so strangers' requests must not use up its budget. */
export async function consumeOTPQuota(pool: Pool, normalized: string, limit: number) {
	return (await reserveOTPRequest(pool, normalized, limit, true)).allowed;
}

export async function pruneOTPRequestState(db: Pick<Pool, "query">) {
	await db.query("DELETE FROM payloadbay.auth_request_window WHERE key IN (SELECT key FROM payloadbay.auth_request_window WHERE key<>'otp-global' AND window_started_at<clock_timestamp()-interval '10 minutes' ORDER BY window_started_at,key LIMIT 1000 FOR UPDATE SKIP LOCKED)");
}
