import { afterEach, beforeEach, expect, mock, test } from "bun:test";

const solve = mock(async () => ({ success: true, token: "token" }));
const reset = mock(() => {});
const remove = mock(() => {});
const created: { apiEndpoint?: string }[] = [];
const page: Record<string, unknown> = {};
const before = { window: globalThis.window, document: globalThis.document };

mock.module("cap-widget", () => ({
	default: class {
		widget = { remove };
		solve = solve;
		reset = reset;
		constructor(config: { apiEndpoint?: string }) {
			created.push(config);
		}
	},
}));

const { solveCaptcha } = await import("../../apps/web/src/app/lib/captcha.ts");

beforeEach(() => Object.assign(globalThis, { window: page, document: { querySelector: () => ({ nonce: "page-nonce" }) } }));
afterEach(() => Object.assign(globalThis, before));

test("the check loads its parts from its own server, stays isolated and hands out each token once", async () => {
	expect(await solveCaptcha("https://cap.example.test/key/")).toBe("token");
	expect(await solveCaptcha("https://cap.example.test/key/")).toBe("token");
	expect(created).toEqual([{ apiEndpoint: "https://cap.example.test/key/" }]);
	expect(reset).toHaveBeenCalledTimes(2);
	expect(page).toMatchObject({
		CAP_CUSTOM_WASM_URL: "https://cap.example.test/assets/cap_wasm_bg.wasm",
		CAP_CUSTOM_HASHWX_URL: "https://cap.example.test/assets/hashwx.wasm",
		CAP_PAKO_URL: "https://cap.example.test/assets/pako_inflate.min.js",
		CAP_ISOLATE: true,
		CAP_SCRIPT_NONCE: "page-nonce",
	});
});

test("a failed check starts over with a fresh widget the next time", async () => {
	solve.mockImplementationOnce(async () => {
		throw Error("network_error");
	});
	await expect(solveCaptcha("https://cap.example.test/key/")).rejects.toThrow("network_error");
	expect(await solveCaptcha("https://cap.example.test/key/")).toBe("token");
	expect(remove).toHaveBeenCalledTimes(1);
	expect(created).toHaveLength(2);
});
