import { afterAll, beforeAll, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { parseAllowedTargetHosts, targetAddressAllowed, type TargetPolicy } from "../../packages/contracts/src/address-policy.ts";
import { readAllowedTargetHosts } from "../../packages/domain/src/config.ts";
import { assertTargetUrl, targetFetch, targetPolicy } from "../../packages/domain/src/target-fetch.ts";

const policy = (list: string, allowPrivate = false): TargetPolicy => ({ allowPrivate, allowed: parseAllowedTargetHosts(list) });

const allowed = (url: string, list: string, allowPrivate = false) => {
	try {
		assertTargetUrl(new URL(url), "destination", policy(list, allowPrivate));

		return true;
	} catch {
		return false;
	}
};

test("the allowlist parses names, addresses and networks with optional ports", () => {
	expect(parseAllowedTargetHosts(undefined)).toEqual([]);
	expect(parseAllowedTargetHosts(" , ")).toEqual([]);
	const entries = parseAllowedTargetHosts("App, billing.internal:8443, 192.168.1.20, 10.0.0.0/8:9000, [fd00::/8], [::1]:3000, fd12::1, receiver_1");
	expect(entries.map((entry) => (entry.kind === "name" ? `${entry.name}:${entry.port}` : `${entry.family}:${entry.port}`))).toEqual(["app:null", "billing.internal:8443", "ipv4:null", "ipv4:9000", "ipv6:null", "ipv6:3000", "ipv6:null", "receiver_1:null"]);
});

test("malformed entries are configuration errors that name the entry", () => {
	for (const entry of ["*.internal", "app:0", "app:70000", "app:http", "10.0.0.0/33", "10.0.0.0/x", "1.2.3/24", "fe80::1%eth0", "[fd00::/129]", "http://app", "a b", "0x7f.1", "999.1.1.1/8", "metadata.google.internal", "[::1", "app:80:90/8"]) {
		expect(() => parseAllowedTargetHosts("good.example, " + entry), entry).toThrow(entry.split(",")[0].slice(0, 6));
		expect(() => readAllowedTargetHosts({ PAYLOADBAY_ALLOWED_TARGET_HOSTS: "good.example, " + entry }), entry).toThrow("PAYLOADBAY_ALLOWED_TARGET_HOSTS is invalid");
	}

	expect(() => readAllowedTargetHosts({ PAYLOADBAY_ALLOWED_TARGET_HOSTS: "10.0.0.0/33" })).toThrow('"10.0.0.0/33" has an invalid network prefix');
	expect(readAllowedTargetHosts({ PAYLOADBAY_ALLOWED_TARGET_HOSTS: "app" })).toHaveLength(1);
	expect(targetPolicy({ PAYLOADBAY_ALLOWED_TARGET_HOSTS: "app", PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "true" })).toMatchObject({ allowPrivate: true });
});

test("save time: listed names, addresses and networks pass, matching on host and port", () => {
	expect(allowed("http://app/hook", "")).toBe(false);
	expect(allowed("http://app/hook", "app")).toBe(true);
	expect(allowed("http://APP./hook", "app")).toBe(true);
	expect(allowed("http://app:8080/hook", "app:8080")).toBe(true);
	expect(allowed("http://app:9090/hook", "app:8080")).toBe(false);
	expect(allowed("http://app/hook", "app:80")).toBe(true);
	expect(allowed("https://app/hook", "app:80")).toBe(false);
	expect(allowed("https://app/hook", "app:443")).toBe(true);
	expect(allowed("http://other/hook", "app")).toBe(false);
	expect(allowed("http://billing.internal/hook", "billing.internal")).toBe(true);
	expect(allowed("http://192.168.1.20:3000/", "192.168.1.20")).toBe(true);
	expect(allowed("http://192.168.1.21:3000/", "192.168.1.20")).toBe(false);
	expect(allowed("http://192.168.1.77/", "192.168.1.0/24")).toBe(true);
	expect(allowed("http://192.168.2.77/", "192.168.1.0/24")).toBe(false);
	expect(allowed("http://192.168.1.77:81/", "192.168.1.0/24:80")).toBe(false);
	expect(allowed("http://[fd00::5]/", "[fd00::/8]")).toBe(true);
	expect(allowed("http://[fd00::5]:8080/", "[fd00::/8]:80")).toBe(false);
	expect(allowed("http://[::ffff:192.168.1.5]/", "192.168.1.0/24")).toBe(true);
	expect(allowed("http://2130706433/", "127.0.0.1")).toBe(true);
	expect(allowed("http://0177.0.0.1/", "127.0.0.0/8")).toBe(true);
	expect(allowed("http://10.1.1.1/", "app")).toBe(false);
	expect(allowed("http://app/", "app", true)).toBe(true);
	expect(allowed("http://10.1.1.1/", "app", true)).toBe(true);
});

test("always-blocked ranges stay blocked even when listed", () => {
	for (const url of ["http://169.254.169.254/", "http://[fe80::1]/", "http://100.100.100.200/", "http://224.0.0.1/", "http://0.0.0.0/", "http://[::ffff:169.254.169.254]/", "http://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/", "http://[100::1]/", "http://[::ffff:0:7f00:1]/", "http://metadata.google.internal/"]) {
		expect(allowed(url, "169.254.0.0/16, 169.254.169.254, 100.100.100.200, 224.0.0.0/4, 0.0.0.0/8, fe80::/10, [fe80::1], 2001::/32, 100::/64, metadata.google.internal, ::ffff:0:0:0/96", true), url).toBe(false);
		expect(allowed(url, "169.254.0.0/16, fe80::/10", false), url).toBe(false);
	}

	for (const address of ["169.254.169.254", "fe80::1", "fe80::1%eth0", "::ffff:169.254.169.254", "64:ff9b::7f00:1"]) expect(targetAddressAllowed(address, policy("169.254.0.0/16, fe80::/10, 64:ff9b::/96"), null, true), address).toBe(false);
});

let server: Server;
let port: number;
const seen: string[] = [];

beforeAll(async () => {
	server = createServer((request, response) => {
		seen.push(request.url ?? "");
		response.writeHead(200).end("hello");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	port = (server.address() as AddressInfo).port;
});

afterAll(() => {
	server.close();
});

const resolver = (...answers: string[]) => {
	const calls: string[] = [];

	return { calls, resolve: async (hostname: string) => (calls.push(hostname), answers.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))) };
};

const fetchWith = (url: string, list: string, dns: ReturnType<typeof resolver>, allowPrivate = false) => targetFetch(url, { method: "GET", signal: AbortSignal.timeout(5000) }, { policy: policy(list, allowPrivate), resolve: dns.resolve });

test("connect time: a listed name may reach private addresses, pinned to the checked one", async () => {
	seen.length = 0;
	const dns = resolver("127.0.0.1");
	const response = await fetchWith(`http://app.example.test:${port}/ok`, `app.example.test:${port}`, dns);
	expect(response.status).toBe(200);
	expect(await response.text()).toBe("hello");
	expect(dns.calls).toEqual(["app.example.test"]);
	expect(seen).toEqual(["/ok"]);
});

test("connect time: a name that is not listed, or listed for another port, stays blocked", async () => {
	seen.length = 0;
	await expect(fetchWith(`http://other.example.test:${port}/`, "app.example.test", resolver("127.0.0.1"))).rejects.toThrow("target_blocked");
	await expect(fetchWith(`http://app.example.test:${port}/`, `app.example.test:${port + 1}`, resolver("127.0.0.1"))).rejects.toThrow("target_blocked");
	await expect(fetchWith(`http://127.0.0.1:${port}/`, "10.0.0.0/8", resolver())).rejects.toThrow("target_blocked");
	expect(seen).toHaveLength(0);
});

test("connect time: every resolved address of a listed name is judged, and always-blocked wins", async () => {
	seen.length = 0;
	for (const answers of [["169.254.169.254"], ["127.0.0.1", "169.254.169.254"], ["::ffff:169.254.169.254"], ["fe80::1"], ["100.100.100.200"], ["::ffff:0:7f00:1"], []]) {
		const dns = resolver(...answers);
		await expect(fetchWith(`http://app.example.test:${port}/`, "app.example.test, 169.254.0.0/16, fe80::/10", dns, true), answers.join()).rejects.toThrow("target_blocked");
		expect(dns.calls).toEqual(["app.example.test"]);
	}

	expect(seen).toHaveLength(0);
});

test("connect time: a listed network allows a name that resolves into it, and a literal address in it", async () => {
	seen.length = 0;
	expect((await fetchWith(`http://nas.example.test:${port}/net`, "127.0.0.0/8", resolver("127.0.0.1"))).status).toBe(200);
	expect((await fetchWith(`http://127.0.0.1:${port}/literal`, "127.0.0.1", resolver())).status).toBe(200);
	await expect(fetchWith(`http://nas.example.test:${port}/`, "127.0.0.0/8", resolver("127.0.0.1", "10.0.0.9"))).rejects.toThrow("target_blocked");
	expect(seen).toEqual(["/net", "/literal"]);
});

test("DNS rebinding with a listed name cannot reach a blocked address", async () => {
	seen.length = 0;
	let calls = 0;
	const rebinding = { calls: [] as string[], resolve: async () => (++calls === 1 ? [{ address: "127.0.0.1", family: 4 }] : [{ address: "169.254.169.254", family: 4 }]) };
	const response = await fetchWith(`http://rebind.example.test:${port}/pinned`, "rebind.example.test", rebinding);
	expect(response.status).toBe(200);
	await response.text();
	expect(calls).toBe(1);
	expect(seen).toEqual(["/pinned"]);
	calls = 1;
	await expect(fetchWith(`http://rebind.example.test:${port}/`, "rebind.example.test", rebinding)).rejects.toThrow("target_blocked");
	expect(seen).toHaveLength(1);
});

test("the private-network flag keeps working next to the allowlist", async () => {
	seen.length = 0;
	expect((await fetchWith(`http://anything.example.test:${port}/flag`, "unrelated", resolver("127.0.0.1"), true)).status).toBe(200);
	await expect(fetchWith(`http://anything.example.test:${port}/`, "unrelated", resolver("127.0.0.1"), true).then(() => fetchWith(`http://anything.example.test:${port}/`, "unrelated", resolver("169.254.169.254"), true))).rejects.toThrow("target_blocked");
});
