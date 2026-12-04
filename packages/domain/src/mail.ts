import nodemailer from "nodemailer";
import type { ServerConfig } from "./config.ts";

export type MailMessage = {
	to: string;
	subject: string;
	html: string;
	text: string;
};

type MailSettings = Pick<ServerConfig, "mail" | "smtp">;

/**
 * Sends one rendered message through the configured transport: the useSend HTTP API when it is configured, otherwise SMTP.
 * Errors never include the provider response or any credential; callers log a fixed, actionable message instead.
 */
export async function sendMail(config: MailSettings, message: MailMessage) {
	if (config.mail.transport === "usesend") {
		const response = await fetch(`${config.mail.baseUrl}/api/v1/emails`, {
			method: "POST",
			headers: { authorization: `Bearer ${config.mail.apiKey}`, "content-type": "application/json" },
			body: JSON.stringify({
				from: config.mail.from,
				to: message.to,
				subject: message.subject,
				html: message.html,
				text: message.text,
			}),
			signal: AbortSignal.timeout(10000),
		});
		if (!response.ok) throw new Error(`The email API rejected the message (${response.status})`);

		return;
	}

	const smtp = config.smtp;
	if (!smtp) throw new Error("SMTP is not configured");
	const transport = nodemailer.createTransport({
		host: smtp.host,
		port: smtp.port,
		secure: smtp.secure,
		auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
		requireTLS: Boolean(smtp.user) && !smtp.secure,
		connectionTimeout: 5000,
		socketTimeout: 10000,
	});
	try {
		await transport.sendMail({ from: smtp.from, ...message });
	} finally {
		transport.close();
	}
}

/**
 * Checks reachability without sending mail. SMTP verifies the connection and credentials. The useSend API documents no key
 * check endpoint, so only the server's reachability is verified; a wrong key surfaces when the first message is sent.
 */
export async function probeMail(config: MailSettings): Promise<"ready" | "unavailable"> {
	if (config.mail.transport === "usesend") {
		try {
			const response = await fetch(config.mail.baseUrl, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(3000) });

			return response.status < 500 ? "ready" : "unavailable";
		} catch {
			return "unavailable";
		}
	}

	if (!config.smtp) return "unavailable";
	const transport = nodemailer.createTransport({
		host: config.smtp.host,
		port: config.smtp.port,
		secure: config.smtp.secure,
		auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.password } : undefined,
		connectionTimeout: 3000,
		greetingTimeout: 3000,
		socketTimeout: 3000,
	});
	try {
		await transport.verify();

		return "ready";
	} catch {
		return "unavailable";
	} finally {
		transport.close();
	}
}
