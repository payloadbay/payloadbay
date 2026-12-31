import { lookup as dnsLookup } from "node:dns/promises";
import { Agent as HttpAgent, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { AppError } from "../../contracts/src/errors.ts";
import { targetAddressAllowed, targetHostAllowed, targetNameListed, type TargetPolicy } from "../../contracts/src/address-policy.ts";
import { testReceiverAnswer, testReceiverPath } from "../../contracts/src/test-receiver.ts";
import { resolveBaseUrl } from "./base-url.ts";
import { readAllowedTargetHosts } from "./config.ts";

export const blockedTargetError = "target_blocked";

/**
 * Own agents, so `NODE_USE_ENV_PROXY` / `HTTP(S)_PROXY` (which only reconfigure the global agents) can never route a target request
 * through a proxy that would resolve the name itself and bypass the pinned address.
 */
const directAgents = { "http:": new HttpAgent(), "https:": new HttpsAgent() };

/** A refused target. Callers store only a generic failure label; the reason stays in the process log, so users cannot probe the network. */
export class BlockedTargetError extends Error {
	constructor() {
		super(blockedTargetError);
	}
}

/** Reads at most `limit` bytes of an answer and closes the connection, so an answer that never ends cannot fill the memory. */
export async function readLimited(response: Response, limit: number) {
	const reader = response.body?.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (reader && size < limit) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(value);
			size += value.byteLength;
		}
	} finally {
		await reader?.cancel().catch(() => {});
	}

	return Buffer.concat(chunks).subarray(0, limit);
}

export const isBlockedTarget = (error: unknown) => error instanceof BlockedTargetError;

const errorCodes: [RegExp, string][] = [
	[/^ECONNREFUSED$/, "delivery_connection_refused"],
	[/^(ECONNRESET|EPIPE|UND_ERR_SOCKET)$/, "delivery_connection_reset"],
	[/^(ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_FAIL)$/, "delivery_dns_failed"],
	[/^(ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/, "delivery_timeout"],
	[/^(EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|ENETDOWN)$/, "delivery_host_unreachable"],
	[/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_SSL/, "delivery_tls_failed"],
];

/**
 * A plain error code for a failed delivery: connection refused, reset, DNS, timeout, unreachable or TLS, so the
 * dashboard can say what happened. Anything else stays the generic `delivery_network_error`.
 */
export function deliveryErrorCode(failure: unknown, timedOut = false) {
	if (timedOut) return "delivery_timeout";
	const seen = new Set<unknown>();
	let current: unknown = failure;
	while (current && typeof current === "object" && !seen.has(current)) {
		seen.add(current);
		const { code, name } = current as { code?: unknown; name?: unknown };
		if (name === "TimeoutError") return "delivery_timeout";
		if (typeof code === "string") for (const [pattern, label] of errorCodes) if (pattern.test(code)) return label;
		current = (current as { cause?: unknown }).cause;
	}

	return "delivery_network_error";
}

export function logBlockedTarget(url: string | null | undefined) {
	let host = "unknown";
	try {
		host = new URL(url ?? "").host;
	} catch {
		// keep the placeholder
	}

	console.warn(`Refused a delivery target address (${blockedTargetError}) for host ${host}`);
}

/**
 * Whether destination and target URLs may point at private-network addresses (RFC 1918, CGNAT, loopback, unique-local).
 * Blocked unless `PAYLOADBAY_ALLOW_PRIVATE_TARGETS` is exactly `true`; unset, empty, `false` or anything else keeps them blocked, in
 * every deployment mode. Link-local, metadata, multicast and reserved addresses are refused even when it is `true`.
 */
export function allowPrivateTargets(env: Record<string, string | undefined> = process.env) {
	return env.PAYLOADBAY_ALLOW_PRIVATE_TARGETS?.trim().toLowerCase() === "true";
}

/** What this deployment allows for delivery targets: the private-network flag plus the allowlist. Same rules at save time and at connect time. */
export function targetPolicy(env: Record<string, string | undefined> = process.env): TargetPolicy {
	return { allowPrivate: allowPrivateTargets(env), allowed: readAllowedTargetHosts(env) };
}

const effectivePort = (url: URL) => (url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80);

/**
 * Whether a target URL is this instance's own test receiver. The whole normalized URL must equal the one address built from the
 * deployment's public URL: another host, port, scheme, path, a query string, a fragment or credentials never match. Nothing a user
 * saves can change it.
 */
export function isTestReceiver(url: URL, env: Record<string, string | undefined> = process.env) {
	try {
		return url.href === new URL(testReceiverPath, resolveBaseUrl(env)).href;
	} catch {
		return false;
	}
}

/** Create/update-time validation of a stored target URL (already parsed, so numeric host forms are normalized). No DNS here. */
export function assertTargetUrl(url: URL, label: string, policy: boolean | TargetPolicy = targetPolicy()) {
	if (isTestReceiver(url)) return;
	if (!targetHostAllowed(url.hostname, policy, effectivePort(url))) throw new AppError("invalid_target", 400, `The ${label} address is not allowed`);
}

type Resolver = (hostname: string) => Promise<{ address: string; family: number }[]>;

const systemResolver: Resolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

export type TargetFetchInit = {
	method: string;
	headers?: HeadersInit;
	body?: Uint8Array;
	signal?: AbortSignal;
};

export type TargetFetchOptions = {
	/** Replaces the deployment policy; a boolean is the private-network flag alone. */
	policy?: boolean | TargetPolicy;
	/** Replaceable for tests. */
	resolve?: Resolver;
};

/**
 * `fetch` for stored delivery and health URLs. The host is resolved once, every resolved address must pass the policy, and the
 * connection is made to those exact addresses (the socket never resolves the name again), so DNS rebinding between check and
 * connect cannot swap in an internal address. Redirects are never followed: a 3xx response is returned as is.
 *
 * The instance's own test receiver is answered right here, without a connection: that works behind any port mapping, proxy or
 * private address, and the address policy stays closed because no internal address is ever opened for it.
 */
export async function targetFetch(rawUrl: string | URL, init: TargetFetchInit, options: TargetFetchOptions = {}): Promise<Response> {
	const url = new URL(rawUrl);
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new BlockedTargetError();
	init.signal?.throwIfAborted();
	if (isTestReceiver(url)) return new Response(testReceiverAnswer, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
	const policy = options.policy ?? targetPolicy();
	const port = effectivePort(url);
	const hostname = url.hostname.replace(/^\[|\]$/g, "");
	if (!targetHostAllowed(hostname, policy, port)) throw new BlockedTargetError();
	const listed = targetNameListed(hostname, policy, port);
	const literal = isIP(hostname);
	const addresses = literal ? [{ address: hostname, family: literal }] : await (options.resolve ?? systemResolver)(hostname);
	if (!addresses.length || addresses.some(({ address }) => !targetAddressAllowed(address, policy, port, listed))) throw new BlockedTargetError();
	init.signal?.throwIfAborted();
	const headers = new Headers(init.headers);
	headers.delete("host");
	headers.set("accept-encoding", "identity");

	return new Promise<Response>((resolve, reject) => {
		const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(
			url,
			{
				method: init.method,
				agent: directAgents[url.protocol as "http:" | "https:"],
				headers: Object.fromEntries(headers),
				signal: init.signal,
				maxHeaderSize: 16384,
				lookup: (_host, lookupOptions, callback) => {
					if (lookupOptions.all) callback(null, addresses);
					else callback(null, addresses[0].address, addresses[0].family);
				},
			},
			(reply) => {
				const outputHeaders = new Headers();
				for (const [name, value] of Object.entries(reply.headers as IncomingHttpHeaders)) if (value !== undefined) for (const entry of Array.isArray(value) ? value : [value]) outputHeaders.append(name, entry);
				const empty = [204, 205, 304].includes(reply.statusCode!) || init.method === "HEAD";
				if (empty) reply.resume();
				resolve(new Response(empty ? null : (Readable.toWeb(reply) as unknown as ReadableStream<Uint8Array>), { status: reply.statusCode, headers: outputHeaders }));
			},
		);
		request.on("error", reject);
		request.end(init.body);
	});
}
