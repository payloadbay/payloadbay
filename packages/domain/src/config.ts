import { z } from "zod";
import { installationPolicySettings, executorRuntimes, executorRuntimeSchema, hardenedExecutorRuntimes, type ExecutorRuntime } from "../../contracts/src/installation.ts";
import type { OAuthClient } from "../../contracts/src/oauth.ts";
import { smtpSchema, usesendSchema, type SmtpConfig, type UsesendConfig } from "../../contracts/src/config.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { parseAllowedTargetHosts, type AllowedTargetHost } from "../../contracts/src/address-policy.ts";
import { createHash } from "node:crypto";
import { resolveBaseUrl } from "./base-url.ts";

export const deploymentModes = ["hosted", "self-hosted"] as const;

export type DeploymentMode = (typeof deploymentModes)[number];

/**
 * Who operates the instance relative to its organizations. `hosted` (the default, so a missing setting can never widen access) keeps
 * instance operators out of customer organizations and customer-identifying data. `self-hosted` lets instance grants cascade to
 * every organization, workspace and project. Anything else is a configuration error rather than a silent fallback.
 */
export function readDeploymentMode(env: Record<string, string | undefined>): DeploymentMode {
	const value = env.PAYLOADBAY_DEPLOYMENT_MODE?.trim();
	if (!value) return "hosted";
	if (!(deploymentModes as readonly string[]).includes(value)) throw new AppError("configuration_required", 503, "Server configuration requires attention");

	return value as DeploymentMode;
}

/**
 * Reads the executor container runtime. Empty means ordinary Docker (`runc`); anything outside the allowlist is a configuration
 * error, so a typo can never silently select a different runtime than the operator intended.
 */
export function readExecutorRuntime(env: Record<string, string | undefined>): ExecutorRuntime {
	const value = env.PAYLOADBAY_EXECUTOR_RUNTIME?.trim();
	if (!value) return "runc";
	if (!(executorRuntimes as readonly string[]).includes(value)) throw new AppError("configuration_required", 503, "Server configuration requires attention");

	return value as ExecutorRuntime;
}

export type ExecutorIsolation = "hardened" | "standard" | "degraded" | "not_applicable";

/**
 * Isolation posture for a configured runtime. A hosted instance runs other people's scripts, so it requires a hardened runtime and
 * reports `degraded` (and refuses to execute) on ordinary Docker. A self-hosted instance accepts `standard` because its operator
 * trusts the publishers. This reflects configuration only, never host attestation.
 */
export function executorIsolation(input: { deploymentMode?: DeploymentMode; executorMode?: ExecutorRuntime | null; executorEnabled?: boolean }): ExecutorIsolation {
	if (input.executorEnabled === false || !input.executorMode) return "not_applicable";
	if (hardenedExecutorRuntimes.includes(input.executorMode)) return "hardened";

	return input.deploymentMode === "hosted" ? "degraded" : "standard";
}

export type MailConfig = ({ transport: "usesend" } & UsesendConfig) | { transport: "smtp"; from: string };

/**
 * Mail is sent through the useSend HTTP API when USESEND_API_KEY is set, otherwise through SMTP. useSend wins when both are
 * present so a hosted deployment cannot silently fall back to an unrelated SMTP account.
 */
export function readConfig(env: Record<string, string | undefined>) {
	if (env.SMTP_SECURE !== undefined && !["true", "false"].includes(env.SMTP_SECURE)) throw Error("SMTP TLS configuration is invalid");
	const from = env.EMAIL_FROM || env.SMTP_FROM;
	const oauth: Record<string, OAuthClient> = {};
	if (env.USESEND_API_KEY) {
		const usesend = usesendSchema.safeParse({ baseUrl: env.USESEND_BASE_URL?.replace(/\/+$/, ""), apiKey: env.USESEND_API_KEY, from });
		if (!usesend.success) throw new Error("useSend configuration is incomplete or invalid");

		return { smtp: undefined as SmtpConfig | undefined, mail: { transport: "usesend", ...usesend.data } as MailConfig, oauth };
	}

	const smtp = smtpSchema.safeParse({
		host: env.SMTP_HOST,
		port: Number(env.SMTP_PORT),
		secure: env.SMTP_SECURE === "true",
		user: env.SMTP_USER || undefined,
		password: env.SMTP_PASSWORD || undefined,
		from,
	});
	if (!smtp.success) throw new Error("SMTP configuration is incomplete or invalid");

	return { smtp: smtp.data as SmtpConfig | undefined, mail: { transport: "smtp", from: smtp.data.from } as MailConfig, oauth };
}

const httpUrl = z.string().refine((value) => {
	try {
		return ["http:", "https:"].includes(new URL(value).protocol);
	} catch {
		return false;
	}
});
const serverSchema = z
	.object({
		databaseUrl: z.string().refine((value) => {
			try {
				return ["postgres:", "postgresql:"].includes(new URL(value).protocol);
			} catch {
				return false;
			}
		}),
		publicUrl: httpUrl,
		authSecret: z.string().min(32),
		encryptionKey: z.string().min(32),
		bootstrapSecret: z.string().min(32),
		executorToken: z.string().min(32),
		executorUrl: httpUrl,
		executorMode: executorRuntimeSchema,
		executorEnabled: z.boolean(),
		deploymentMode: z.enum(deploymentModes),
	})
	.extend(installationPolicySettings.shape);

/** Without an executor there is nothing to authenticate, so the unused secrets derive from the auth secret instead of being required. */
function derivedSecret(authSecret: string | undefined, purpose: string) {
	return authSecret ? createHash("sha256").update(`payloadbay:${purpose}:${authSecret}`).digest("hex") : undefined;
}

let parsedHosts: { text: string; entries: AllowedTargetHost[] } | undefined;

/** The entries of `PAYLOADBAY_ALLOWED_TARGET_HOSTS`. A malformed list is a configuration error that names the entry, never silently ignored. */
export function readAllowedTargetHosts(env: Record<string, string | undefined>) {
	const text = env.PAYLOADBAY_ALLOWED_TARGET_HOSTS ?? "";
	if (parsedHosts?.text === text) return parsedHosts.entries;
	try {
		parsedHosts = { text, entries: parseAllowedTargetHosts(text) };
	} catch (error) {
		throw new AppError("configuration_required", 503, `PAYLOADBAY_ALLOWED_TARGET_HOSTS is invalid: ${(error as Error).message}. Use comma-separated host names, IP addresses or CIDR networks, each with an optional :port.`);
	}

	return parsedHosts.entries;
}

const billingSchema = z.object({
	apiKey: z.string().min(1),
	webhookSecret: z.string().min(16),
	apiUrl: httpUrl,
	products: z.object({ starter: z.string().min(1), business: z.string().min(1) }).refine((products) => products.starter !== products.business),
	/** One-time products for extra events, priced per plan. Without them none are sold. */
	eventPacks: z.object({ starter: z.string().min(1), business: z.string().min(1) }).optional(),
	/** Shown to customers next to their subscription. */
	supportEmail: z.email(),
});

export type BillingConfig = z.infer<typeof billingSchema>;

/** Selling hosted plans is off unless an API key is set. A half configured shop is an error, so no customer pays without getting a plan. */
export function readBillingConfig(env: Record<string, string | undefined>): BillingConfig | undefined {
	const apiKey = env.CREEM_API_KEY?.trim();
	if (!apiKey) return undefined;
	const packs = { starter: env.CREEM_PRODUCT_EVENTS_STARTER?.trim() || undefined, business: env.CREEM_PRODUCT_EVENTS_BUSINESS?.trim() || undefined };
	const parsed = billingSchema.safeParse({
		apiKey,
		webhookSecret: env.CREEM_WEBHOOK_SECRET?.trim(),
		// Test keys only work on the test host, so the key alone decides whether real money moves.
		apiUrl: env.CREEM_API_URL?.trim().replace(/\/+$/, "") || (apiKey.startsWith("creem_test_") ? "https://test-api.creem.io" : "https://api.creem.io"),
		products: { starter: env.CREEM_PRODUCT_STARTER?.trim(), business: env.CREEM_PRODUCT_BUSINESS?.trim() },
		eventPacks: packs.starter || packs.business ? packs : undefined,
		supportEmail: env.PAYLOADBAY_SUPPORT_EMAIL?.trim(),
	});
	if (!parsed.success) throw new AppError("configuration_required", 503, "CREEM_API_KEY is set, so CREEM_WEBHOOK_SECRET, CREEM_PRODUCT_STARTER, CREEM_PRODUCT_BUSINESS and PAYLOADBAY_SUPPORT_EMAIL are required too. CREEM_PRODUCT_EVENTS_STARTER and CREEM_PRODUCT_EVENTS_BUSINESS only work together");

	return parsed.data;
}

const captchaSchema = z.object({ url: httpUrl, secret: z.string().min(1) });

export type CaptchaConfig = z.infer<typeof captchaSchema>;

/** The Cap site key address, with the trailing slash its widget and check both build on. */
export function readCaptchaUrl(env: Record<string, string | undefined>) {
	const url = env.PAYLOADBAY_CAPTCHA_URL?.trim();

	return url && httpUrl.safeParse(url).success ? url.replace(/\/*$/, "/") : undefined;
}

/** The security check before sign-in codes is off unless it is configured. Half of it would lock everybody out or protect nothing, so that is an error. */
export function readCaptchaConfig(env: Record<string, string | undefined>): CaptchaConfig | undefined {
	const secret = env.PAYLOADBAY_CAPTCHA_SECRET?.trim();
	if (!env.PAYLOADBAY_CAPTCHA_URL?.trim() && !secret) return undefined;
	const parsed = captchaSchema.safeParse({ url: readCaptchaUrl(env), secret });
	if (!parsed.success) throw new AppError("configuration_required", 503, "PAYLOADBAY_CAPTCHA_URL and PAYLOADBAY_CAPTCHA_SECRET must be set together");

	return parsed.data;
}

function readClientIpHeader(env: Record<string, string | undefined>) {
	const name = env.PAYLOADBAY_CLIENT_IP_HEADER?.trim().toLowerCase();
	if (!name) return undefined;
	if (!/^[a-z0-9-]{1,64}$/.test(name)) throw new AppError("configuration_required", 503, "PAYLOADBAY_CLIENT_IP_HEADER must be a header name, such as x-forwarded-for");

	return name;
}

/** The operator's own terms and privacy policy, shown at sign-in. Nothing is shown unless they are set. */
export function readLegalLinks(env: Record<string, string | undefined>) {
	const link = (value: string | undefined) => (value?.trim() && httpUrl.safeParse(value.trim()).success ? value.trim() : undefined);

	return { termsUrl: link(env.PAYLOADBAY_TERMS_URL), privacyUrl: link(env.PAYLOADBAY_PRIVACY_URL) };
}

export function readServerConfig(env: Record<string, string | undefined>) {
	let publicUrl: string;
	try {
		publicUrl = resolveBaseUrl(env).href.replace(/\/$/, "");
	} catch {
		throw new AppError("configuration_required", 503, "Server configuration requires attention");
	}

	if (env.PAYLOADBAY_EXECUTOR !== undefined && !["enabled", "disabled"].includes(env.PAYLOADBAY_EXECUTOR)) throw new AppError("configuration_required", 503, "Server configuration requires attention");
	const executorEnabled = env.PAYLOADBAY_EXECUTOR !== "disabled";
	readAllowedTargetHosts(env);
	const parsed = serverSchema.safeParse({
		databaseUrl: env.DATABASE_URL,
		publicUrl,
		authSecret: env.BETTER_AUTH_SECRET,
		encryptionKey: env.PAYLOADBAY_ENCRYPTION_KEY,
		bootstrapSecret: env.PAYLOADBAY_BOOTSTRAP_SECRET,
		executorToken: executorEnabled ? env.PAYLOADBAY_EXECUTOR_TOKEN : derivedSecret(env.BETTER_AUTH_SECRET, "executor-token"),
		executorUrl: env.EXECUTOR_URL ?? "http://executor:8080",
		executorMode: readExecutorRuntime(env),
		executorEnabled,
		deploymentMode: readDeploymentMode(env),
	});
	if (!parsed.success) throw new AppError("configuration_required", 503, "Server configuration requires attention");

	return {
		...parsed.data,
		...readConfig(env),
		billing: readBillingConfig(env),
		captcha: readCaptchaConfig(env),
		clientIpHeader: readClientIpHeader(env),
	};
}

export type ServerConfig = ReturnType<typeof readServerConfig>;

export function publicConfiguration(config: ServerConfig) {
	return {
		smtpConfigured: true,
		oauthProviders: Object.keys(config.oauth),
		executorMode: config.executorMode,
		limits: { body: config.bodyLimit, headers: config.headerLimit },
	};
}
