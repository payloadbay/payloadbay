import { z } from "zod";

export const smtpSchema = z
	.object({
		host: z.string().min(1),
		port: z.number().int().min(1).max(65535),
		secure: z.boolean(),
		user: z.string().min(1).optional(),
		password: z.string().min(1).optional(),
		from: z.string().min(1),
	})
	.superRefine((value, ctx) => {
		if (Boolean(value.user) !== Boolean(value.password)) ctx.addIssue({ code: "custom", message: "SMTP authentication requires user and password" });
	});

/** Hosted-mail alternative to SMTP: the useSend HTTP API. The base URL is operator-owned configuration, never a built-in default. */
export const usesendSchema = z.object({
	baseUrl: z.string().refine((value) => {
		try {
			const url = new URL(value);

			return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
		} catch {
			return false;
		}
	}),
	apiKey: z.string().min(1),
	from: z.string().min(1),
});

export type UsesendConfig = z.infer<typeof usesendSchema>;

export type SmtpConfig = z.infer<typeof smtpSchema>;
