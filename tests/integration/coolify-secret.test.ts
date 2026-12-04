import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { generateSecret, setCoolifyEnv, upsertEnvLine } from "../../scripts/deploy/coolify-set-secret.ts";

test("S1 upsertEnvLine replaces an existing variable, appends a missing one and quotes unsafe values", () => {
	assert.equal(upsertEnvLine("", "USESEND_API_KEY", "abc_123"), "USESEND_API_KEY=abc_123\n");
	assert.equal(upsertEnvLine("A=1\nUSESEND_API_KEY=old\nB=2\n", "USESEND_API_KEY", "new"), "A=1\nUSESEND_API_KEY=new\nB=2\n");
	assert.equal(upsertEnvLine("A=1\n", "USESEND_API_KEY", "new"), "A=1\nUSESEND_API_KEY=new\n");
	assert.equal(upsertEnvLine("", "X", 'a b"c$d'), 'X="a b\\"c\\$d"\n');
	assert.equal(upsertEnvLine("USESEND_API_KEY_OTHER=keep\n", "USESEND_API_KEY", "v"), "USESEND_API_KEY_OTHER=keep\nUSESEND_API_KEY=v\n");
	assert.throws(() => upsertEnvLine("", "lower", "v"), /Invalid variable name/);
	assert.throws(() => upsertEnvLine("", "X", "a\nb"), /single line/);
});

type Seen = {
	method?: string;
	url?: string;
	authorization?: string;
	body: string;
};

async function withCoolify(statuses: number[], run: (baseUrl: string, seen: Seen[]) => Promise<void>) {
	const seen: Seen[] = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => (body += chunk));
		request.on("end", () => {
			seen.push({
				method: request.method,
				url: request.url,
				authorization: request.headers.authorization,
				body,
			});
			response.writeHead(statuses[seen.length - 1] ?? 500, { "content-type": "application/json" });
			response.end(JSON.stringify({ message: "fixture-response-echoing fixture-secret-value" }));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, seen);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}

const call = (baseUrl: string) =>
	setCoolifyEnv({
		baseUrl,
		applicationUuid: "app-uuid",
		token: "fixture-token",
		name: "USESEND_API_KEY",
		value: "fixture-secret-value",
	});

test("S2 an existing variable is updated with PATCH and a bearer token", async () => {
	await withCoolify([200], async (baseUrl, seen) => {
		assert.equal(await call(baseUrl), "updated");
		assert.equal(seen.length, 1);
		assert.equal(seen[0].method, "PATCH");
		assert.equal(seen[0].url, "/api/v1/applications/app-uuid/envs");
		assert.equal(seen[0].authorization, "Bearer fixture-token");
		assert.deepEqual(JSON.parse(seen[0].body), {
			key: "USESEND_API_KEY",
			value: "fixture-secret-value",
			is_preview: false,
			is_literal: true,
			is_shown_once: true,
		});
	});
});

test("S3 a missing variable is created with POST after the PATCH reports 404", async () => {
	await withCoolify([404, 201], async (baseUrl, seen) => {
		assert.equal(await call(baseUrl), "created");
		assert.deepEqual(
			seen.map((entry) => entry.method),
			["PATCH", "POST"],
		);
	});
});

test("S4 Coolify errors report only the status and never the value, token or response body", async () => {
	for (const statuses of [[401], [404, 422]]) {
		await withCoolify(statuses, async (baseUrl) => {
			await assert.rejects(call(baseUrl), (error: Error) => /HTTP (401|422)/.test(error.message) && !error.message.includes("fixture-secret-value") && !error.message.includes("fixture-token") && !error.message.includes("echoing"));
		});
	}
});

test("S5 generateSecret returns a fresh 48-character hex secret each time", () => {
	const first = generateSecret();
	assert.match(first, /^[0-9a-f]{48}$/);
	assert.notEqual(first, generateSecret());
});
