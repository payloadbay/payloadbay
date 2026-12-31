import { expect, test } from "bun:test";
import { readCaptchaConfig, readCaptchaUrl, readLegalLinks } from "../../packages/domain/src/config.ts";

test("the security check needs both its address and its secret, or neither", () => {
	expect(readCaptchaConfig({})).toBeUndefined();
	expect(readCaptchaConfig({ PAYLOADBAY_CAPTCHA_URL: " ", PAYLOADBAY_CAPTCHA_SECRET: "" })).toBeUndefined();
	expect(readCaptchaConfig({ PAYLOADBAY_CAPTCHA_URL: "https://cap.example.test/key", PAYLOADBAY_CAPTCHA_SECRET: "secret" })).toEqual({ url: "https://cap.example.test/key/", secret: "secret" });
	expect(() => readCaptchaConfig({ PAYLOADBAY_CAPTCHA_URL: "https://cap.example.test/key" })).toThrow("must be set together");
	expect(() => readCaptchaConfig({ PAYLOADBAY_CAPTCHA_SECRET: "secret" })).toThrow("must be set together");
	expect(() => readCaptchaConfig({ PAYLOADBAY_CAPTCHA_URL: "cap.example.test", PAYLOADBAY_CAPTCHA_SECRET: "secret" })).toThrow("must be set together");
	expect(readCaptchaUrl({ PAYLOADBAY_CAPTCHA_URL: "javascript:alert(1)" })).toBeUndefined();
});

test("only web addresses become terms and privacy links", () => {
	expect(readLegalLinks({})).toEqual({ termsUrl: undefined, privacyUrl: undefined });
	expect(readLegalLinks({ PAYLOADBAY_TERMS_URL: " https://example.test/terms ", PAYLOADBAY_PRIVACY_URL: "javascript:alert(1)" })).toEqual({ termsUrl: "https://example.test/terms", privacyUrl: undefined });
});
