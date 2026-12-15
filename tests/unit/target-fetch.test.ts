import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { alwaysBlockedAddress, mappedIPv4, notificationUnsafeAddress, publicAddress, targetAddressAllowed, targetHostAllowed } from "../../packages/contracts/src/address-policy.ts";
import { allowPrivateTargets, assertTargetUrl, deliveryErrorCode, isTestReceiver, targetFetch } from "../../packages/domain/src/target-fetch.ts";

const privateV4 = ["10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.254", "192.168.1.1", "100.64.0.1", "127.0.0.1", "127.1.2.3", "198.18.0.1"];
const specialPublic = ["192.88.99.1", "192.31.196.1", "192.52.193.1", "192.175.48.1"];
const blockedV4 = ["0.0.0.0", "0.1.2.3", "169.254.169.254", "169.254.0.1", "100.100.100.200", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255"];
const publicV4 = ["8.8.8.8", "1.1.1.1", "172.15.255.255", "172.32.0.1", "93.184.216.34"];

test("IPv4 ranges: private only with the flag, metadata and reserved never", () => {
	for (const address of publicV4) {
		expect(targetAddressAllowed(address, false)).toBe(true);
		expect(targetAddressAllowed(address, true)).toBe(true);
	}

	for (const address of privateV4) {
		expect(targetAddressAllowed(address, false)).toBe(false);
		expect(targetAddressAllowed(address, true)).toBe(true);
	}

	for (const address of blockedV4) {
		expect(alwaysBlockedAddress(address)).toBe(true);
		expect(targetAddressAllowed(address, true)).toBe(false);
	}
});

test("IPv6 ranges: private only with the flag, link-local, metadata and translation never", () => {
	for (const address of ["2606:4700:4700::1111", "2a00:1450:4001::200e"]) {
		expect(targetAddressAllowed(address, false)).toBe(true);
		expect(publicAddress(address)).toBe(true);
	}

	for (const address of ["::1", "fc00::1", "fd12:3456::1", "2001:db8::1"]) {
		expect(targetAddressAllowed(address, false)).toBe(false);
		expect(targetAddressAllowed(address, true)).toBe(true);
	}

	for (const address of ["fe80::1%eth0", "fe80::1%1", "2606:4700::1%eth0", "::ffff:0:7f00:1", "::ffff:0:a9fe:a9fe", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "100::1", "::", "fe80::1", "febf::1", "ff02::1", "fd00:ec2::254", "fd20:ce::254", "64:ff9b::7f00:1", "2002:7f00:1::1", "not-an-ip"]) {
		expect(alwaysBlockedAddress(address)).toBe(true);
		expect(targetAddressAllowed(address, true)).toBe(false);
	}
});

test("IPv4-mapped IPv6 is judged by the address it carries", () => {
	expect(mappedIPv4("::ffff:127.0.0.1")).toBe("127.0.0.1");
	expect(mappedIPv4("::ffff:7f00:1")).toBe("127.0.0.1");
	expect(mappedIPv4("0:0:0:0:0:ffff:a9fe:a9fe")).toBe("169.254.169.254");
	expect(mappedIPv4("2606:4700::1")).toBeNull();
	expect(mappedIPv4("8.8.8.8")).toBeNull();
	expect(targetAddressAllowed("::ffff:8.8.8.8", false)).toBe(true);
	expect(targetAddressAllowed("::ffff:10.0.0.1", false)).toBe(false);
	expect(targetAddressAllowed("::ffff:10.0.0.1", true)).toBe(true);
	expect(targetAddressAllowed("::ffff:169.254.169.254", true)).toBe(false);
	expect(targetAddressAllowed("::ffff:a9fe:a9fe", true)).toBe(false);
	expect(notificationUnsafeAddress("::ffff:8.8.8.8")).toBe(true);
});

test("create-time check normalizes decimal, octal and hex IPv4 forms and brackets IPv6", () => {
	for (const value of ["http://2130706433/", "http://0177.0.0.1/", "http://0x7f.1/", "http://127.1/", "http://017700000001/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://[::ffff:7f00:1]/", "http://10.1.2.3:8080/", "http://3232235777/", "http://localhost/", "http://LOCALHOST./", "http://api.localhost/", "http://printer.local/", "http://db.internal/", "http://executor:8080/", "http://postgres/"])
		expect(() => assertTargetUrl(new URL(value), "destination", false), value).toThrow("The destination address is not allowed");
	for (const value of ["http://169.254.169.254/latest/meta-data", "http://2852039166/", "http://0xa9fea9fe/", "http://[fe80::1]/", "http://[fd00:ec2::254]/", "http://[::ffff:169.254.169.254]/", "http://metadata.google.internal/", "http://100.100.100.200/"]) for (const allow of [false, true]) expect(() => assertTargetUrl(new URL(value), "destination", allow), value).toThrow();
	for (const value of ["https://example.com/hook", "https://8.8.8.8/", "https://hooks.example.org:8443/x", "http://[2606:4700:4700::1111]/"]) expect(() => assertTargetUrl(new URL(value), "destination", false), value).not.toThrow();
	for (const value of ["http://10.1.2.3/", "http://localhost:3000/", "http://executor:8080/", "http://127.0.0.1/"]) expect(() => assertTargetUrl(new URL(value), "destination", true), value).not.toThrow();
	expect(targetHostAllowed("", true)).toBe(false);
});

test("private targets are blocked everywhere unless the flag is exactly true", () => {
	for (const env of [{}, { PAYLOADBAY_DEPLOYMENT_MODE: "hosted" }, { PAYLOADBAY_DEPLOYMENT_MODE: "self-hosted" }, { PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "" }, { PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "false" }, { PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "yes" }, { PAYLOADBAY_DEPLOYMENT_MODE: "self-hosted", PAYLOADBAY_ALLOW_PRIVATE_TARGETS: "1" }]) expect(allowPrivateTargets(env)).toBe(false);
	for (const value of ["true", " TRUE "]) expect(allowPrivateTargets({ PAYLOADBAY_DEPLOYMENT_MODE: "hosted", PAYLOADBAY_ALLOW_PRIVATE_TARGETS: value })).toBe(true);
});

let server: Server;
let port: number;
const seen: { url?: string; host?: string }[] = [];

beforeAll(async () => {
	server = createServer((request, response) => {
		seen.push({ url: request.url, host: request.headers.host });
		if (request.url === "/redirect") response.writeHead(302, { location: "http://169.254.169.254/latest/meta-data" }).end();
		else response.writeHead(200, { "content-type": "text/plain" }).end("hello");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	port = (server.address() as AddressInfo).port;
});

afterAll(() => {
	server.close();
});

const signal = () => AbortSignal.timeout(5000);

const resolver = (...answers: string[]) => {
	const calls: string[] = [];

	return { calls, resolve: async (hostname: string) => (calls.push(hostname), answers.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))) };
};

test("connect time refuses literal private targets unless allowed, and metadata always", async () => {
	seen.length = 0;
	await expect(targetFetch(`http://127.0.0.1:${port}/`, { method: "GET", signal: signal() }, { policy: false })).rejects.toThrow("target_blocked");
	await expect(targetFetch(`http://[::ffff:127.0.0.1]:${port}/`, { method: "GET", signal: signal() }, { policy: false })).rejects.toThrow("target_blocked");
	await expect(targetFetch(`http://169.254.169.254/`, { method: "GET", signal: signal() }, { policy: true })).rejects.toThrow("target_blocked");
	await expect(targetFetch(`ftp://example.com/`, { method: "GET", signal: signal() }, { policy: true })).rejects.toThrow("target_blocked");
	await expect(targetFetch(`http://user:pw@example.com/`, { method: "GET", signal: signal() }, { policy: true })).rejects.toThrow("target_blocked");
	expect(seen).toHaveLength(0);
	const response = await targetFetch(
		`http://127.0.0.1:${port}/ok`,
		{
			method: "POST",
			headers: { "x-test": "1", host: "ignored.example" },
			body: Buffer.from("x"),
			signal: signal(),
		},
		{ policy: true },
	);
	expect(response.status).toBe(200);
	expect(await response.text()).toBe("hello");
	expect(seen[0].host).toBe(`127.0.0.1:${port}`);
});

test("every resolved address is checked, so a name with one private answer is refused", async () => {
	for (const answers of [["10.0.0.5"], ["93.184.216.34", "10.0.0.5"], ["::1"], ["2606:4700::1", "169.254.169.254"], ["::ffff:127.0.0.1"], []]) {
		seen.length = 0;
		const dns = resolver(...answers);
		await expect(targetFetch(`http://mixed.example.com:${port}/`, { method: "GET", signal: signal() }, { policy: false, resolve: dns.resolve })).rejects.toThrow("target_blocked");
		expect(dns.calls).toEqual(["mixed.example.com"]);
		expect(seen).toHaveLength(0);
	}

	await expect(targetFetch(`http://meta.example.com/`, { method: "GET", signal: signal() }, { policy: true, resolve: resolver("169.254.169.254").resolve })).rejects.toThrow("target_blocked");
});

test("DNS rebinding cannot swap the checked address: the connection never resolves the name again", async () => {
	// First answer is the one that is checked. A later lookup would return an internal address, but the socket must use the checked one.
	seen.length = 0;
	let calls = 0;

	const rebinding = async () => (++calls === 1 ? [{ address: "127.0.0.1", family: 4 }] : [{ address: "169.254.169.254", family: 4 }]);

	const response = await targetFetch(`http://rebind.example.com:${port}/pinned`, { method: "GET", signal: signal() }, { policy: true, resolve: rebinding });
	expect(response.status).toBe(200);
	expect(calls).toBe(1);
	expect(seen).toEqual([{ url: "/pinned", host: `rebind.example.com:${port}` }]);

	// The name itself does not resolve in the system resolver; only the pinned address can have been used.
	await response.text();
	await expect(targetFetch(`http://rebind.invalid:${port}/`, { method: "GET", signal: signal() }, { policy: true })).rejects.toThrow();
});

test("redirects are returned, never followed, so a redirect to a private address is not requested", async () => {
	seen.length = 0;
	const dns = resolver("127.0.0.1");
	const response = await targetFetch(`http://redirector.example.com:${port}/redirect`, { method: "GET", signal: signal() }, { policy: true, resolve: dns.resolve });
	expect(response.status).toBe(302);
	expect(response.headers.get("location")).toBe("http://169.254.169.254/latest/meta-data");
	await response.body?.cancel();
	expect(dns.calls).toEqual(["redirector.example.com"]);
	expect(seen.map((entry) => entry.url)).toEqual(["/redirect"]);
});

test("a caller abort stops the request", async () => {
	await expect(targetFetch(`http://127.0.0.1:${port}/`, { method: "GET", signal: AbortSignal.abort() }, { policy: true })).rejects.toThrow();
});

test("special-purpose IPv4 ranges are not public", () => {
	for (const address of specialPublic) {
		expect(publicAddress(address)).toBe(false);
		expect(targetAddressAllowed(address, false)).toBe(false);
	}
});

test("an environment proxy cannot take over a target request", async () => {
	const proxied: string[] = [];
	const proxy = createServer((request, response) => {
		proxied.push(request.url ?? "");
		response.writeHead(200).end("via proxy");
	});
	await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
	const proxyPort = (proxy.address() as AddressInfo).port;
	const script = `
		import http from "node:http";
		const { targetFetch } = await import(${JSON.stringify(new URL("../../packages/domain/src/target-fetch.ts", import.meta.url).href)});
		const control = await new Promise((resolve) => http.get("http://control.example.test:${port}/control", (reply) => { reply.resume(); resolve(reply.statusCode); }).on("error", () => resolve("error")));
		const response = await targetFetch("http://pinned.example.test:${port}/direct", { method: "GET" }, { policy: true, resolve: async () => [{ address: "127.0.0.1", family: 4 }] });
		console.log(JSON.stringify({ control, direct: response.status, text: await response.text() }));
	`;
	const child = spawn("node", ["--import", "tsx", "--input-type=module", "-e", script], {
		env: {
			...process.env,
			NODE_USE_ENV_PROXY: "1",
			HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
			http_proxy: `http://127.0.0.1:${proxyPort}`,
			NO_PROXY: "",
			no_proxy: "",
		},
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => (stdout += chunk));
	child.stderr.on("data", (chunk) => (stderr += chunk));
	const code = await new Promise((resolve) => child.on("close", resolve));
	proxy.close();
	expect(code, stderr).toBe(0);
	const output = JSON.parse(stdout.trim().split("\n").pop()!);
	expect(output.direct).toBe(200);
	expect(output.text).toBe("hello");
	expect(
		proxied.some((url) => url.includes("/control")),
		"the proxy setting is active for ordinary requests",
	).toBe(true);
	expect(proxied.some((url) => url.includes("/direct"))).toBe(false);
});

test("delivery failures get a plain error code from the socket error or its cause", () => {
	const coded = (code: string) => Object.assign(new Error(code), { code });

	expect(deliveryErrorCode(coded("ECONNREFUSED"))).toBe("delivery_connection_refused");
	expect(deliveryErrorCode(new Error("fetch failed", { cause: coded("ENOTFOUND") }))).toBe("delivery_dns_failed");
	expect(deliveryErrorCode(coded("ECONNRESET"))).toBe("delivery_connection_reset");
	expect(deliveryErrorCode(coded("DEPTH_ZERO_SELF_SIGNED_CERT"))).toBe("delivery_tls_failed");
	expect(deliveryErrorCode(coded("EHOSTUNREACH"))).toBe("delivery_host_unreachable");
	expect(deliveryErrorCode(Object.assign(new Error("timed out"), { name: "TimeoutError" }))).toBe("delivery_timeout");
	expect(deliveryErrorCode(new Error("aborted"), true)).toBe("delivery_timeout");
	expect(deliveryErrorCode(new Error("something else"))).toBe("delivery_network_error");
});

test("only the instance's exact test receiver address is exempt from the private address rules", async () => {
	const env = { PUBLIC_URL: "http://localhost:8080/" };
	expect(isTestReceiver(new URL("http://localhost:8080/api/test-receiver"), env)).toBe(true);
	expect(isTestReceiver(new URL("HTTP://LOCALHOST:8080/x/../api/test-receiver"), env)).toBe(true);
	for (const value of [
		"https://localhost:8080/api/test-receiver",
		"http://localhost/api/test-receiver",
		"http://localhost:8081/api/test-receiver",
		"http://127.0.0.1:8080/api/test-receiver",
		"http://localhost.:8080/api/test-receiver",
		"http://localhost:8080/api/test-receiver/",
		"http://localhost:8080/api/test-receiver/../v1/me",
		"http://localhost:8080/api/Test-Receiver",
		"http://localhost:8080/api/test-receiver?to=http://10.0.0.1",
		"http://localhost:8080/api/test-receiver#x",
		"http://user:pw@localhost:8080/api/test-receiver",
		"http://localhost:8080/api%2Ftest-receiver",
	])
		expect(isTestReceiver(new URL(value), env), value).toBe(false);
	expect(isTestReceiver(new URL("http://localhost:8080/api/test-receiver"), { PUBLIC_URL: "http://" })).toBe(false);

	const previous = process.env.PUBLIC_URL;
	process.env.PUBLIC_URL = "http://localhost:9";
	try {
		// Nothing listens there and no name is resolved: the answer comes without a connection.
		const dns = async () => Promise.reject(Error("resolved"));

		const url = "http://localhost:9/api/test-receiver";
		expect(() => assertTargetUrl(new URL(url), "delivery", false)).not.toThrow();
		const response = await targetFetch(url, { method: "POST", body: Buffer.from("private") }, { policy: false, resolve: dns });
		expect(response.status).toBe(200);
		expect(await response.text()).not.toContain("private");
		await expect(targetFetch(url, { method: "POST", signal: AbortSignal.abort() }, { policy: false, resolve: dns })).rejects.toThrow();
		await expect(targetFetch(url + "?x", { method: "POST" }, { policy: false, resolve: dns })).rejects.toThrow("target_blocked");
	} finally {
		if (previous === undefined) delete process.env.PUBLIC_URL;
		else process.env.PUBLIC_URL = previous;
	}
});
