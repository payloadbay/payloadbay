import { BlockList, isIP } from "node:net";

/**
 * Network address policy shared by every outbound transport that must not reach internal services (notification adapters,
 * destination delivery and target health checks). Pure and synchronous: callers resolve names themselves and pass each resolved address in.
 */

const privateAddresses = new BlockList();
for (const [address, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["192.31.196.0", 24],
	["192.52.193.0", 24],
	["192.88.99.0", 24],
	["192.175.48.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
] as const)
	privateAddresses.addSubnet(address, prefix, "ipv4");

const globallyRoutableV6 = new BlockList();
globallyRoutableV6.addSubnet("2000::", 3, "ipv6");
const specialV6 = new BlockList();
specialV6.addSubnet("2001::", 23, "ipv6");
specialV6.addSubnet("2001:db8::", 32, "ipv6");

/** Never reachable, whatever the operator allows: this-network, link-local (cloud metadata), multicast, reserved, translation prefixes and metadata hosts. */
const blockedV4 = new BlockList();
for (const [address, prefix] of [
	["0.0.0.0", 8],
	["169.254.0.0", 16],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
] as const)
	blockedV4.addSubnet(address, prefix, "ipv4");
blockedV4.addAddress("100.100.100.200", "ipv4");
const blockedV6 = new BlockList();
blockedV6.addSubnet("::", 96, "ipv6");
blockedV6.addSubnet("fe80::", 10, "ipv6");
blockedV6.addSubnet("fec0::", 10, "ipv6");
blockedV6.addSubnet("ff00::", 8, "ipv6");
blockedV6.addAddress("fd00:ec2::254", "ipv6");
blockedV6.addAddress("fd20:ce::254", "ipv6");
blockedV6.addSubnet("64:ff9b::", 96, "ipv6");
blockedV6.addSubnet("64:ff9b:1::", 48, "ipv6");
blockedV6.addSubnet("2002::", 16, "ipv6");
// SIIT (::ffff:0:a.b.c.d), Teredo and the discard prefix can all carry or translate to internal IPv4 addresses.
blockedV6.addSubnet("::ffff:0:0:0", 96, "ipv6");
blockedV6.addSubnet("2001::", 32, "ipv6");
blockedV6.addSubnet("100::", 64, "ipv6");

const loopbackV4 = new BlockList();
loopbackV4.addSubnet("127.0.0.0", 8, "ipv4");
const loopbackV6 = new BlockList();
loopbackV6.addAddress("::1", "ipv6");

/** The IPv4 address carried by an IPv4-mapped IPv6 address (`::ffff:a.b.c.d` or `::ffff:7f00:1`), otherwise null. */
export function mappedIPv4(address: string) {
	if (isIP(address) !== 6 || address.includes("%")) return null;
	let text = address.toLowerCase();
	const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
	if (dotted) {
		const [a, b, c, d] = dotted[1].split(".").map(Number);
		text = text.slice(0, dotted.index) + ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16);
	}

	const [head, tail] = text.split("::");
	const front = head ? head.split(":") : [];
	const back = tail ? tail.split(":") : [];
	const groups = tail === undefined ? front : [...front, ...Array<string>(8 - front.length - back.length).fill("0"), ...back];
	if (groups.length !== 8 || groups.slice(0, 5).some((group) => parseInt(group, 16) !== 0) || parseInt(groups[5], 16) !== 0xffff) return null;
	const high = parseInt(groups[6], 16);
	const low = parseInt(groups[7], 16);

	return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/** An address on the public internet. Everything private, reserved, special-purpose, mapped or unparsable is not. */
export function publicAddress(address: string) {
	const family = isIP(address);

	return family === 4 ? !privateAddresses.check(address, "ipv4") : family === 6 && globallyRoutableV6.check(address, "ipv6") && !specialV6.check(address, "ipv6");
}

/** Addresses no deployment setting may unlock: metadata and link-local ranges, multicast, reserved and unspecified space. Unparsable input counts as blocked. */
export function alwaysBlockedAddress(address: string): boolean {
	const family = isIP(address);
	// A scoped address (`fe80::1%eth0`) is link-local by construction and BlockList cannot match it, so it never passes.
	if (!family || address.includes("%")) return true;
	const mapped = mappedIPv4(address);
	if (mapped) return alwaysBlockedAddress(mapped);

	if (family === 4) return blockedV4.check(address, "ipv4");

	return !loopbackV6.check(address, "ipv6") && blockedV6.check(address, "ipv6");
}

/** Loopback, including a loopback address carried inside an IPv4-mapped IPv6 address. */
export function loopbackAddress(address: string) {
	const mapped = mappedIPv4(address);
	if (mapped) return loopbackAddress(mapped);

	if (isIP(address) === 4) return loopbackV4.check(address, "ipv4");

	return isIP(address) === 6 && loopbackV6.check(address, "ipv6");
}

/** Notification transport rule: no loopback, link-local, metadata, mapped or reserved address, ever. */
export function notificationUnsafeAddress(address: string) {
	return alwaysBlockedAddress(address) || loopbackAddress(address) || mappedIPv4(address) !== null;
}

/** One `PAYLOADBAY_ALLOWED_TARGET_HOSTS` entry: an exact host name, or an address or network, with an optional port. */
export type AllowedTargetHost =
	| { kind: "name"; name: string; port: number | null }
	| {
			kind: "net";
			list: BlockList;
			family: "ipv4" | "ipv6";
			port: number | null;
	  };

/** What a deployment allows for delivery targets beyond the public internet. */
export type TargetPolicy = { allowPrivate: boolean; allowed: readonly AllowedTargetHost[] };

const nameShape = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/;

function parsePort(text: string, entry: string) {
	if (!/^\d{1,5}$/.test(text) || Number(text) < 1 || Number(text) > 65535) throw Error(`"${entry}" has an invalid port`);

	return Number(text);
}

function parseNetwork(text: string, port: number | null, entry: string): AllowedTargetHost {
	const [address, prefixText, ...extra] = text.split("/");
	const family = isIP(address);
	if (!family || extra.length || address.includes("%")) throw Error(`"${entry}" is not a valid address or network`);
	const list = new BlockList();
	const type = family === 4 ? "ipv4" : "ipv6";
	if (prefixText === undefined) list.addAddress(address, type);
	else {
		const prefix = /^\d{1,3}$/.test(prefixText) ? Number(prefixText) : NaN;
		if (!(prefix >= 0 && prefix <= (family === 4 ? 32 : 128))) throw Error(`"${entry}" has an invalid network prefix`);
		list.addSubnet(address, prefix, type);
	}

	return {
		kind: "net",
		list,
		family: type,
		port,
	};
}

/**
 * Parses a comma-separated allowlist of delivery target hosts. Each entry is an exact host name (`app`, `billing.internal`), an IP
 * address or a CIDR network (`192.168.1.0/24`, `[fd00::/8]`), with an optional `:port` (IPv6 in brackets when a port follows).
 * No port means any port. Anything else throws an error whose message names the entry, so a typo is never silently ignored.
 */
export function parseAllowedTargetHosts(value: string | undefined): AllowedTargetHost[] {
	const entries: AllowedTargetHost[] = [];
	for (const raw of (value ?? "").split(",")) {
		const entry = raw.trim();
		if (!entry) continue;
		const bracket = /^\[([^\]]+)\](?::(.*))?$/.exec(entry);
		if (bracket) {
			entries.push(parseNetwork(bracket[1], bracket[2] === undefined ? null : parsePort(bracket[2], entry), entry));
			continue;
		}

		const colons = entry.split(":").length - 1;
		if (colons > 1) {
			entries.push(parseNetwork(entry, null, entry));
			continue;
		}

		const [hostPart, portText] = colons ? [entry.slice(0, entry.indexOf(":")), entry.slice(entry.indexOf(":") + 1)] : [entry, undefined];
		const port = portText === undefined ? null : parsePort(portText, entry);
		const host = hostPart.toLowerCase().replace(/\.$/, "");
		if (isIP(host) === 4 || host.includes("/")) entries.push(parseNetwork(host, port, entry));
		else if (host && nameShape.test(host) && !/^(0x[0-9a-f]*|\d+)(\.(0x[0-9a-f]*|\d+))*$/.test(host) && !alwaysBlockedNames.has(host)) entries.push({ kind: "name", name: host, port });
		else throw Error(`"${entry}" is not a valid host name, address or network`);
	}

	return entries;
}

const policyOf = (policy: boolean | TargetPolicy): TargetPolicy => (typeof policy === "boolean" ? { allowPrivate: policy, allowed: [] } : policy);

const portMatches = (entry: AllowedTargetHost, port: number | null) => entry.port === null || entry.port === port;

function listedAddress(policy: TargetPolicy, address: string, port: number | null) {
	const family = isIP(address) === 4 ? "ipv4" : "ipv6";

	return policy.allowed.some((entry) => entry.kind === "net" && entry.family === family && portMatches(entry, port) && entry.list.check(address, family));
}

function listedName(policy: TargetPolicy, host: string, port: number | null) {
	return policy.allowed.some((entry) => entry.kind === "name" && entry.name === host && portMatches(entry, port));
}

/**
 * Connect-time rule for one resolved address of a target. Public addresses always pass; private ones pass when the deployment
 * allows private targets, when the address is on the allowlist, or when the target's host name is on the allowlist (`viaListedName`).
 * The always-blocked set never passes, whatever is listed.
 */
export function targetAddressAllowed(address: string, policyInput: boolean | TargetPolicy, port: number | null = null, viaListedName = false): boolean {
	const policy = policyOf(policyInput);
	if (!isIP(address) || address.includes("%") || alwaysBlockedAddress(address)) return false;
	const mapped = mappedIPv4(address);
	if (mapped) return targetAddressAllowed(mapped, policy, port, viaListedName);

	return policy.allowPrivate || publicAddress(address) || viaListedName || listedAddress(policy, address, port);
}

const alwaysBlockedNames = new Set(["metadata.google.internal", "metadata.goog", "instance-data", "instance-data.ec2.internal", "metadata.azure.internal"]);

/** Whether a target host name is on the allowlist for this port, so every address it resolves to is judged as listed. */
export function targetNameListed(hostname: string, policyInput: boolean | TargetPolicy, port: number | null = null) {
	const host = hostname
		.replace(/^\[|\]$/g, "")
		.replace(/\.$/, "")
		.toLowerCase();

	return !isIP(host) && !alwaysBlockedNames.has(host) && listedName(policyOf(policyInput), host, port);
}

/**
 * Create-time check of a URL host, with no DNS. Literal IPs are judged by `targetAddressAllowed`; names are judged by the allowlist,
 * then by shape. `new URL` has already normalized decimal, octal and hex IPv4 forms (`2130706433`, `0177.1`, `0x7f.1`) to dotted decimal.
 * Resolving names is the connect-time check's job, because DNS can change after saving.
 */
export function targetHostAllowed(hostname: string, policyInput: boolean | TargetPolicy, port: number | null = null) {
	const policy = policyOf(policyInput);
	const host = hostname
		.replace(/^\[|\]$/g, "")
		.replace(/\.$/, "")
		.toLowerCase();
	if (!host) return false;
	if (isIP(host)) return targetAddressAllowed(host, policy, port);
	if (alwaysBlockedNames.has(host)) return false;
	if (policy.allowPrivate || listedName(policy, host, port)) return true;

	return !(host === "localhost" || !host.includes(".") || [".localhost", ".local", ".internal", ".localdomain", ".home.arpa", ".lan", ".intranet", ".corp"].some((suffix) => host.endsWith(suffix)));
}
