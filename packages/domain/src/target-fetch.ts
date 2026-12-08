import { lookup as dnsLookup } from "node:dns/promises";
import { Agent as HttpAgent, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { AppError } from "../../contracts/src/errors.ts";
import { targetAddressAllowed, targetHostAllowed } from "../../contracts/src/address-policy.ts";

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

export const isBlockedTarget = (error: unknown) => error instanceof BlockedTargetError;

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

/** Create/update-time validation of a stored target URL (already parsed, so numeric host forms are normalized). No DNS here. */
export function assertTargetUrl(url: URL, label: string, allowPrivate = allowPrivateTargets()) {
	if (!targetHostAllowed(url.hostname, allowPrivate)) throw new AppError("invalid_target", 400, `The ${label} address is not allowed`);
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
	allowPrivate?: boolean;
	/** Replaceable for tests. */
	resolve?: Resolver;
};

/**
 * `fetch` for stored delivery and health URLs. The host is resolved once, every resolved address must pass the policy, and the
 * connection is made to those exact addresses (the socket never resolves the name again), so DNS rebinding between check and
 * connect cannot swap in an internal address. Redirects are never followed: a 3xx response is returned as is.
 */
export async function targetFetch(rawUrl: string | URL, init: TargetFetchInit, options: TargetFetchOptions = {}): Promise<Response> {
	const url = new URL(rawUrl);
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new BlockedTargetError();
	const allowPrivate = options.allowPrivate ?? allowPrivateTargets();
	init.signal?.throwIfAborted();
	const hostname = url.hostname.replace(/^\[|\]$/g, "");
	if (!targetHostAllowed(hostname, allowPrivate)) throw new BlockedTargetError();
	const literal = isIP(hostname);
	const addresses = literal ? [{ address: hostname, family: literal }] : await (options.resolve ?? systemResolver)(hostname);
	if (!addresses.length || addresses.some(({ address }) => !targetAddressAllowed(address, allowPrivate))) throw new BlockedTargetError();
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
