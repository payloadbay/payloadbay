import { expect, test } from "bun:test";
import { clientKey, clientNetwork } from "../../packages/domain/src/client-address.ts";

const headers = (value: string) => new Headers({ "x-forwarded-for": value });

test("the address is read only from the configured header and only its last entry counts", () => {
	expect(clientNetwork(headers("203.0.113.7"), undefined)).toBeUndefined();
	expect(clientNetwork(new Headers(), "x-forwarded-for")).toBeUndefined();
	expect(clientNetwork(headers("203.0.113.7"), "x-forwarded-for")).toBe("203.0.113.7");
	expect(clientNetwork(headers("198.51.100.1, 203.0.113.7"), "x-forwarded-for")).toBe("203.0.113.7");
	expect(clientNetwork(headers("::ffff:203.0.113.7"), "x-forwarded-for")).toBe("203.0.113.7");
	expect(clientNetwork(headers("not an address"), "x-forwarded-for")).toBeUndefined();
});

test("addresses of one IPv6 connection count as one visitor", () => {
	const network = (value: string) => clientNetwork(headers(value), "x-forwarded-for");

	expect(network("2001:db8:1:2:aaaa::1")).toBe(network("2001:0DB8:0001:0002:bbbb:cccc:dddd:eeee"));
	expect(network("2001:db8:1:2::1")).not.toBe(network("2001:db8:1:3::1"));
	expect(network("2001:db8::1")).toBe("2001:db8:0:0");
	expect(network("::1")).toBe("0:0:0:0");
});

test("the stored key hides the address, stays the same per visitor and is itself an address", () => {
	const key = clientKey(headers("203.0.113.7"), "x-forwarded-for", "secret");
	expect(key).toMatch(/^fd[0-9a-f]{2}(?::[0-9a-f]{4}){3}::1$/);
	expect(clientKey(headers("203.0.113.7"), "x-forwarded-for", "secret")).toBe(key);
	expect(clientKey(headers("203.0.113.8"), "x-forwarded-for", "secret")).not.toBe(key);
	expect(clientKey(headers("203.0.113.7"), "x-forwarded-for", "other")).not.toBe(key);
	expect(clientKey(headers("nonsense"), "x-forwarded-for", "secret")).toBeUndefined();
});
