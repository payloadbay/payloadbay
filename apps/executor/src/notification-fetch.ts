import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { notificationUnsafeAddress, publicAddress } from "../../../packages/contracts/src/address-policy.ts";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

export { publicAddress };

/** Only deployment-controlled exact hostnames can opt notification adapters into private services. DNS is pinned to the connection. */
export async function notificationFetch(
	url: URL,
	init: {
		method: string;
		headers: Record<string, string>;
		body?: Buffer;
		signal: AbortSignal;
	},
	allowedHosts: readonly string[] = [],
) {
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw Error("invalid_target");
	init.signal.throwIfAborted();
	const hostname = url.hostname.replace(/^\[|\]$/g, "");
	const family = isIP(hostname);
	const addresses = family ? [{ address: hostname, family }] : await lookup(hostname, { all: true, verbatim: true });
	const explicitlyAllowed = allowedHosts.includes(hostname.toLowerCase());
	if (!addresses.length || addresses.some(({ address }) => notificationUnsafeAddress(address) || (!explicitlyAllowed && !publicAddress(address)))) throw Error("notification_target_blocked");
	init.signal.throwIfAborted();
	const headers: Record<string, string> = { ...init.headers, "accept-encoding": "identity" };
	delete headers.host;

	return new Promise<Response>((resolve, reject) => {
		const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(
			url,
			{
				method: init.method,
				headers,
				signal: init.signal,
				maxHeaderSize: 16384,
				lookup: (_host, options, callback) => {
					if (options.all) callback(null, addresses);
					else callback(null, addresses[0].address, addresses[0].family);
				},
			},
			async (reply) => {
				try {
					const chunks: Buffer[] = [];
					let bytes = 0;
					for await (const chunk of reply) {
						bytes += chunk.length;
						if (bytes > 1048576) throw Error("response_limit");
						chunks.push(chunk);
					}

					let body = Buffer.concat(chunks);
					const encoding = reply.headers["content-encoding"];
					if (encoding === "gzip") body = gunzipSync(body, { maxOutputLength: 1048576 });
					else if (encoding === "deflate") body = inflateSync(body, { maxOutputLength: 1048576 });
					else if (encoding === "br") body = brotliDecompressSync(body, { maxOutputLength: 1048576 });
					const outputHeaders = new Headers();
					for (const [name, value] of Object.entries(reply.headers)) if (value !== undefined && !["content-encoding", "content-length"].includes(name)) for (const entry of Array.isArray(value) ? value : [value]) outputHeaders.append(name, entry);
					resolve(new Response([204, 304].includes(reply.statusCode!) || init.method === "HEAD" ? null : Uint8Array.from(body), { status: reply.statusCode, headers: outputHeaders }));
				} catch (error) {
					reply.destroy();
					reject(error);
				}
			},
		);
		request.on("error", reject);
		request.end(init.body);
	});
}
