import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { readConfig } from "../../packages/domain/src/config.ts";
import { probeMail, sendMail } from "../../packages/domain/src/mail.ts";
import { renderEmailMessage } from "../../packages/domain/src/email-renderer.tsx";
import { defaultEmailBranding } from "../../packages/domain/src/email-settings.ts";

type Captured = {
	method?: string;
	url?: string;
	headers: IncomingMessage["headers"];
	body: string;
};

async function withApi(status: number, run: (baseUrl: string, captured: Captured[]) => Promise<void>) {
	const captured: Captured[] = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => (body += chunk));
		request.on("end", () => {
			captured.push({
				method: request.method,
				url: request.url,
				headers: request.headers,
				body,
			});
			response.writeHead(status, { "content-type": "application/json" });
			response.end(JSON.stringify(status === 200 ? { emailId: "fixture-email" } : { error: "fixture-provider-detail-must-not-leak" }));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, captured);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}

const usesendEnv = (baseUrl: string) => ({ USESEND_API_KEY: "fixture-api-key-not-a-secret", USESEND_BASE_URL: baseUrl, EMAIL_FROM: "Payload Bay <noreply@mail.example.test>" });

test("M1 useSend is selected by its API key and needs no SMTP settings", () => {
	const config = readConfig({
		...usesendEnv("https://mail.example.test/"),
		SMTP_HOST: "smtp.example.test",
		SMTP_PORT: "587",
		SMTP_FROM: "smtp@example.test",
	});
	assert.deepEqual(config.mail, {
		transport: "usesend",
		baseUrl: "https://mail.example.test",
		apiKey: "fixture-api-key-not-a-secret",
		from: "Payload Bay <noreply@mail.example.test>",
	});
	assert.equal(config.smtp, undefined);
});

test("M2 SMTP stays the default and accepts EMAIL_FROM as the sender", () => {
	const config = readConfig({ SMTP_HOST: "smtp.example.test", SMTP_PORT: "587", EMAIL_FROM: "sender@example.test" });
	assert.deepEqual(config.mail, { transport: "smtp", from: "sender@example.test" });
	assert.equal(config.smtp?.host, "smtp.example.test");
	assert.equal(readConfig({ SMTP_HOST: "smtp.example.test", SMTP_PORT: "587", SMTP_FROM: "legacy@example.test" }).mail.from, "legacy@example.test");
});

test("M3 incomplete or unsafe useSend configuration is rejected without echoing the key", () => {
	for (const env of [{ USESEND_API_KEY: "k", EMAIL_FROM: "a@example.test" }, { ...usesendEnv("not a url") }, { ...usesendEnv("https://user:pass@mail.example.test") }, { ...usesendEnv("ftp://mail.example.test") }, { USESEND_API_KEY: "k", USESEND_BASE_URL: "https://mail.example.test" }]) {
		assert.throws(
			() => readConfig(env),
			(error: Error) => error.message === "useSend configuration is incomplete or invalid",
		);
	}
});

test("M4 sendMail posts the rendered message to the useSend API with a bearer key", async () => {
	await withApi(200, async (baseUrl, captured) => {
		const config = readConfig(usesendEnv(baseUrl));
		await sendMail(config, {
			to: "person@example.test",
			subject: "Hello",
			html: "<p>Hi</p>",
			text: "Hi",
		});
		assert.equal(captured.length, 1);
		assert.equal(captured[0].method, "POST");
		assert.equal(captured[0].url, "/api/v1/emails");
		assert.equal(captured[0].headers.authorization, "Bearer fixture-api-key-not-a-secret");
		assert.deepEqual(JSON.parse(captured[0].body), {
			from: "Payload Bay <noreply@mail.example.test>",
			to: "person@example.test",
			subject: "Hello",
			html: "<p>Hi</p>",
			text: "Hi",
		});
	});
});

test("M5 a rejected useSend request fails with a fixed message that leaks neither key nor provider detail", async () => {
	await withApi(401, async (baseUrl) => {
		const config = readConfig(usesendEnv(baseUrl));
		await assert.rejects(
			sendMail(config, {
				to: "person@example.test",
				subject: "Hello",
				html: "<p>Hi</p>",
				text: "Hi",
			}),
			(error: Error) => error.message === "The email API rejected the message (401)" && !error.message.includes("fixture-api-key") && !error.message.includes("provider-detail"),
		);
	});
});

test("M6 probing useSend checks reachability only and never sends mail", async () => {
	await withApi(200, async (baseUrl, captured) => {
		assert.equal(await probeMail(readConfig(usesendEnv(baseUrl))), "ready");
		assert.equal(captured[0].method, "GET");
		assert.equal(captured[0].url, "/");
	});
	await withApi(503, async (baseUrl) => assert.equal(await probeMail(readConfig(usesendEnv(baseUrl))), "unavailable"));
	assert.equal(await probeMail(readConfig(usesendEnv("http://127.0.0.1:1"))), "unavailable");
});

test("M7 transactional email has branding, a registration footer and a plain text part without an unsubscribe link", async () => {
	const rendered = await renderEmailMessage(
		{
			subject: "Your code",
			title: "Sign in",
			paragraphs: ["Use this code to sign in."],
			code: "123456",
		},
		defaultEmailBranding("https://payloadbay.example.test"),
	);
	const footer = "You're receiving this email because you registered with, or were invited to, this Payload Bay installation.";
	assert.match(rendered.html, /payloadbay-email-logo\.png/);
	assert.ok(rendered.html.replace(/&#x27;|&#39;/g, "'").includes(footer));
	assert.ok(rendered.text.includes("123456"));
	assert.ok(rendered.text.includes(footer));
	assert.doesNotMatch(rendered.html + rendered.text, /unsubscribe/i);
});
