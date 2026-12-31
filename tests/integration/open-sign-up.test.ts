import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { bootstrapOwner } from "../../packages/domain/src/bootstrap.ts";
import { createAuth } from "../../packages/domain/src/auth-runtime.ts";
import { pruneUnconfirmedIdentities } from "../../packages/domain/src/auth.ts";
import { authFixture, fixtureConfig, identity, setupSecret } from "../helpers/auth-fixtures.ts";

type Fixture = Parameters<Parameters<typeof authFixture>[0]>[0];

async function openInstance(run: (f: Fixture, config: ReturnType<typeof fixtureConfig>) => Promise<void>) {
	await authFixture(async (f) => {
		await identity(f.db, "operator");
		await bootstrapOwner(f.pool, { userId: "operator", providedSecret: setupSecret, expectedSecret: setupSecret });
		await run(f, { ...fixtureConfig(f), registrationPolicy: "organization" as const });
	});
}

const codeRequest = (origin: string, email: string, headers: Record<string, string> = {}) => new Request(origin + "/api/auth/email-otp/send-verification-otp", { method: "POST", headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify({ email, type: "sign-in" }) });

const mails = async (f: Fixture) => (await f.db.query("SELECT count(*)::int AS n FROM payloadbay.platform_job WHERE kind='otp_mail'")).rows[0].n;

test("requests for new addresses never use up what people with an account need", async () => {
	await openInstance(async (f, config) => {
		const service = createAuth(f.pool, config);
		try {
			await f.db.query("INSERT INTO payloadbay.auth_request_window(key,window_started_at,count) VALUES('otp-global',clock_timestamp(),200)");
			assert.equal((await service.handler(codeRequest(config.publicUrl, "stranger@example.test"))).status, 429);
			assert.equal(await mails(f), 0);
			assert.equal((await service.handler(codeRequest(config.publicUrl, "operator@example.test"))).status, 200);
			assert.equal(await mails(f), 1);
		} finally {
			await service.close();
		}
	});
});

test("one network gets a limited number of codes and its address is never stored", async () => {
	await openInstance(async (f, base) => {
		const config = { ...base, clientIpHeader: "x-forwarded-for" };
		const service = createAuth(f.pool, config);
		try {
			// The part a visitor can write themselves changes every time and must not help.
			for (let i = 0; i < 20; i++) assert.equal((await service.handler(codeRequest(config.publicUrl, `person-${i}@example.test`, { "x-forwarded-for": `198.51.100.${i}, 203.0.113.7` }))).status, 200);
			const blocked = await service.handler(codeRequest(config.publicUrl, "person-20@example.test", { "x-forwarded-for": "203.0.113.7" }));
			assert.equal(blocked.status, 429);
			assert.ok(Number(blocked.headers.get("Retry-After")) > 0);
			assert.equal((await service.handler(codeRequest(config.publicUrl, "person-20@example.test", { "x-forwarded-for": "203.0.113.8" }))).status, 200);
			assert.equal((await f.db.query("SELECT count(*)::int AS n FROM payloadbay.auth_request_window WHERE key LIKE '%203.0.113%'")).rows[0].n, 0);

			await f.db.query("INSERT INTO auth.\"rateLimit\"(id,key,count,\"lastRequest\") VALUES('old','old',1,0)");
			await service.handler(codeRequest(config.publicUrl, "person-21@example.test", { "x-forwarded-for": "203.0.113.8" }));
			assert.equal((await f.db.query("SELECT count(*)::int AS n FROM auth.\"rateLimit\" WHERE key='old'")).rows[0].n, 0, "counters nobody needs any more are removed");
		} finally {
			await service.close();
		}
	});
});

test("wrong codes from one network do not stop another one from signing in", async () => {
	await openInstance(async (f, base) => {
		const config = { ...base, clientIpHeader: "x-forwarded-for" };
		const service = createAuth(f.pool, config);

		const attempt = (address: string, spoofed: Record<string, string> = {}) =>
			service.handler(
				new Request(config.publicUrl + "/api/auth/sign-in/email-otp", {
					method: "POST",
					headers: {
						origin: config.publicUrl,
						"content-type": "application/json",
						"x-forwarded-for": address,
						...spoofed,
					},
					body: JSON.stringify({ email: "operator@example.test", otp: "000000" }),
				}),
			);

		try {
			for (let i = 0; i < 10; i++) assert.notEqual((await attempt("203.0.113.7")).status, 429);
			assert.equal((await attempt("203.0.113.7")).status, 429);
			assert.equal((await attempt("203.0.113.7", { "x-payloadbay-client-key": "fd00::1" })).status, 429, "a visitor cannot choose their own key");
			assert.notEqual((await attempt("203.0.113.8")).status, 429);
			for (let i = 1; i <= 10; i++) assert.notEqual((await attempt(`2001:db8:1:2::${i}`)).status, 429);
			assert.equal((await attempt("2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd")).status, 429, "one IPv6 connection is one visitor, whichever address it uses");
			assert.notEqual((await attempt("2001:db8::1")).status, 429);
		} finally {
			await service.close();
		}
	});
});

test("with a security check configured no code is sent before it is passed", async () => {
	const seen: unknown[] = [];
	let status = 200;
	const server = createServer(async (request, response) => {
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);
		const body = JSON.parse(Buffer.concat(chunks).toString());
		seen.push({ url: request.url, ...body });
		response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ success: body.response === "solved" }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		await openInstance(async (f, base) => {
			const config = { ...base, captcha: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/key/`, secret: "site-secret" } };
			const service = createAuth(f.pool, config);

			const code = async (headers?: Record<string, string>) => {
				const response = await service.handler(codeRequest(config.publicUrl, "new@example.test", headers));

				return { status: response.status, code: (await response.json()).error?.code };
			};

			try {
				assert.deepEqual(await code(), { status: 403, code: "captcha_required" });
				assert.deepEqual(seen, []);
				assert.deepEqual(await code({ "x-captcha-token": "wrong" }), { status: 403, code: "captcha_failed" });
				status = 500;
				assert.deepEqual(await code({ "x-captcha-token": "solved" }), { status: 503, code: "captcha_unavailable" });
				assert.equal(await mails(f), 0);
				assert.equal((await f.db.query('SELECT count(*)::int AS n FROM auth."user" WHERE email=$1', ["new@example.test"])).rows[0].n, 0);
				status = 200;
				assert.deepEqual(await code({ "x-captcha-token": "solved" }), { status: 200, code: undefined });
				assert.deepEqual(seen.at(-1), { url: "/key/siteverify", secret: "site-secret", response: "solved" });
				assert.equal(await mails(f), 1);
			} finally {
				await service.close();
			}
		});
	} finally {
		server.close();
	}
});

test("addresses nobody confirmed disappear after a day, invited and confirmed people stay", async () => {
	await openInstance(async (f) => {
		for (const name of ["unconfirmed", "recent", "invited", "confirmed"]) await identity(f.db, name);
		await f.db.query(`UPDATE auth."user" SET "emailVerified"=(id='confirmed'),"createdAt"=clock_timestamp()-CASE WHEN id='recent' THEN interval '1 hour' ELSE interval '2 days' END WHERE id<>'operator'`);
		await f.db.query("INSERT INTO payloadbay.admission(installation_id,user_id) SELECT id,'invited' FROM payloadbay.installation");
		await pruneUnconfirmedIdentities(f.pool);
		assert.deepEqual(
			(await f.db.query('SELECT id FROM auth."user" ORDER BY id')).rows.map((row) => row.id),
			["confirmed", "invited", "operator", "recent"],
		);
	});
});
