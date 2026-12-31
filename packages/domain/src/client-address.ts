import { createHmac } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";

/** Header the authentication library reads. The auth handler always sets or removes it itself, so a visitor cannot supply it. */
export const clientKeyHeader = "x-payloadbay-client-key";

/** The first four groups of an IPv6 address: one connection usually owns at least a /64, so single addresses mean nothing. */
function ipv6Network(address: string) {
	const [head, tail] = address.split("%")[0].split("::");
	const start = head ? head.split(":") : [];
	const end = tail ? tail.split(":") : [];
	const groups = tail === undefined ? start : [...start, ...Array<string>(Math.max(0, 8 - start.length - end.length)).fill("0"), ...end];

	return groups
		.slice(0, 4)
		.map((group) => parseInt(group, 16).toString(16))
		.join(":");
}

/** The visitor's network from the header the operator's proxy sets. The last entry counts: a proxy appends what it saw, everything before it came from the visitor. */
export function clientNetwork(headers: Headers, headerName: string | undefined): string | undefined {
	if (!headerName) return undefined;
	const address = headers.get(headerName)?.split(",").at(-1)?.trim().toLowerCase();
	if (!address) return undefined;
	const mapped = address.startsWith("::ffff:") ? address.slice(7) : address;
	if (isIPv4(mapped)) return mapped;

	return isIPv6(address) ? ipv6Network(address) : undefined;
}

/**
 * A stand-in for the visitor's address, written as an IPv6 address because the authentication library accepts nothing else.
 * It is keyed with the auth secret, so request limits work without the database ever holding a real address.
 */
export function clientKey(headers: Headers, headerName: string | undefined, secret: string): string | undefined {
	const network = clientNetwork(headers, headerName);
	if (!network) return undefined;
	const digest = createHmac("sha256", secret).update(`client-address:${network}`).digest("hex");

	// The library compares /64 networks, so the digest fills exactly the first four groups after a fixed private prefix.
	return `fd${digest.slice(0, 2)}:${digest.slice(2, 6)}:${digest.slice(6, 10)}:${digest.slice(10, 14)}::1`;
}
