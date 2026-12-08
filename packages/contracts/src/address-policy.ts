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

/**
 * Target transport rule. Public addresses are always allowed; private-network addresses (RFC 1918, CGNAT, loopback, unique-local,
 * and IPv4-mapped forms of those) only when `allowPrivate` is set; the always-blocked set never is.
 */
export function targetAddressAllowed(address: string, allowPrivate: boolean) {
	if (!isIP(address) || address.includes("%") || alwaysBlockedAddress(address)) return false;
	const mapped = mappedIPv4(address);
	if (mapped) return targetAddressAllowed(mapped, allowPrivate);

	return allowPrivate || publicAddress(address);
}

const alwaysBlockedNames = new Set(["metadata.google.internal", "metadata.goog", "instance-data", "instance-data.ec2.internal", "metadata.azure.internal"]);

/**
 * Create-time check of a URL host, with no DNS. Literal IPs are judged by `targetAddressAllowed`; names are judged by shape.
 * `new URL` has already normalized decimal, octal and hex IPv4 forms (`2130706433`, `0177.1`, `0x7f.1`) to dotted decimal.
 * Resolving names is the connect-time check's job, because DNS can change after saving.
 */
export function targetHostAllowed(hostname: string, allowPrivate: boolean) {
	const host = hostname
		.replace(/^\[|\]$/g, "")
		.replace(/\.$/, "")
		.toLowerCase();
	if (!host) return false;
	if (isIP(host)) return targetAddressAllowed(host, allowPrivate);
	if (alwaysBlockedNames.has(host)) return false;
	if (allowPrivate) return true;

	return !(host === "localhost" || !host.includes(".") || [".localhost", ".local", ".internal", ".localdomain", ".home.arpa", ".lan", ".intranet", ".corp"].some((suffix) => host.endsWith(suffix)));
}
