import { expect, test } from "bun:test";
import { newNonce, pagePolicy, showsEmailPreview, permissionsPolicy, resolveFrameAncestors, securityHeaders } from "../../apps/web/src/security-headers.ts";

test("every response carries the enforced baseline and denies framing by default", () => {
	const headers = securityHeaders({ publicUrl: "http://localhost:3000" });
	expect(headers["X-Content-Type-Options"]).toBe("nosniff");
	expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
	expect(headers["Cross-Origin-Opener-Policy"]).toBe("same-origin");
	expect(headers["X-Frame-Options"]).toBe("DENY");
	expect(headers["Content-Security-Policy"]).toBe("frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");
	expect(headers["Permissions-Policy"]).toBe(permissionsPolicy);
	for (const feature of ["camera", "microphone", "geolocation", "payment", "usb"]) expect(permissionsPolicy).toContain(`${feature}=()`);
});

test("Strict-Transport-Security is sent only for an https public URL", () => {
	expect(securityHeaders({ publicUrl: "http://localhost:3000" })["Strict-Transport-Security"]).toBeUndefined();
	expect(securityHeaders({ publicUrl: "https://hooks.example.com/" })["Strict-Transport-Security"]).toBe("max-age=31536000");
});

test("frame ancestors accept self and explicit origins and fall back to none for anything else", () => {
	expect(resolveFrameAncestors(undefined)).toEqual(["'none'"]);
	expect(resolveFrameAncestors("")).toEqual(["'none'"]);
	expect(resolveFrameAncestors("'self'")).toEqual(["'self'"]);
	expect(resolveFrameAncestors("https://a.example.com, https://*.example.org:8443 https://a.example.com")).toEqual(["https://a.example.com", "https://*.example.org:8443"]);
	expect(resolveFrameAncestors("*")).toEqual(["'none'"]);
	expect(resolveFrameAncestors("https://a.example.com; script-src *")).toEqual(["'none'"]);
	expect(resolveFrameAncestors("'none' https://a.example.com")).toEqual(["'none'"]);
});

test("framing headers follow the configured ancestors", () => {
	const self = securityHeaders({ publicUrl: "https://x.example", frameAncestors: "'self'" });
	expect(self["X-Frame-Options"]).toBe("SAMEORIGIN");
	expect(self["Content-Security-Policy"]).toContain("frame-ancestors 'self'");
	const origin = securityHeaders({ publicUrl: "https://x.example", frameAncestors: "https://portal.example.com" });
	expect(origin["X-Frame-Options"]).toBeUndefined();
	expect(origin["Content-Security-Policy"]).toContain("frame-ancestors https://portal.example.com;");
});

test("the page policy is nonce based and allows the editor worker, data images and same-origin connections only", () => {
	const nonce = newNonce();
	expect(newNonce()).not.toBe(nonce);
	const policy = pagePolicy(nonce, {});
	expect(policy).toContain(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval';`);
	expect(policy).not.toContain("'unsafe-eval'");
	for (const directive of ["default-src 'self'", "connect-src 'self'", "worker-src 'self' blob:", "img-src 'self' data: blob:", "frame-ancestors 'none'", "object-src 'none'"]) expect(policy).toContain(directive);
	expect(pagePolicy(nonce, { development: true })).toContain("'unsafe-eval'");
	expect(policy).toContain("connect-src 'self';");
	expect(pagePolicy(nonce, { captchaUrl: "https://cap.example.test/key/" })).toContain("connect-src 'self' https://cap.example.test;");
	expect(pagePolicy(nonce, { frameAncestors: "'self'" })).toContain("frame-ancestors 'self'");
	const page = securityHeaders({ publicUrl: "http://localhost", nonce });
	expect(page["Content-Security-Policy"]).toBe(policy);
});

test("remote images are allowed only on the email preview pages", () => {
	const nonce = newNonce();
	expect(pagePolicy(nonce, {})).toContain("img-src 'self' data: blob:;");
	expect(pagePolicy(nonce, { remoteImages: true })).toContain("img-src 'self' data: blob: https:;");
	expect(securityHeaders({ publicUrl: "http://localhost", nonce, remoteImages: true })["Content-Security-Policy"]).toContain("blob: https:;");
	expect(showsEmailPreview("/admin/notification-channels")).toBe(true);
	expect(showsEmailPreview("/admin/notification-channels/abc")).toBe(true);
	expect(showsEmailPreview("/admin/notification-channelsx")).toBe(false);
	expect(showsEmailPreview("/account")).toBe(false);
});
