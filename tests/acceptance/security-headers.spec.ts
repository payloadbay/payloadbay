import { test, expect } from "../helpers/browser-test.ts";
import { resetBrowserData } from "../helpers/browser-data.ts";
import { ensureBrowserOwner } from "../helpers/browser-auth.ts";

test.beforeEach(resetBrowserData);

const policyHeader = (headers: Record<string, string>) => headers["content-security-policy"] ?? headers["content-security-policy-report-only"] ?? "";

test("pages and API responses carry the security headers", async ({ page, baseURL }) => {
	const response = await page.goto("/login");
	const headers = response!.headers();
	expect(headers["x-content-type-options"]).toBe("nosniff");
	expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
	expect(headers["x-frame-options"]).toBe("DENY");
	expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
	expect(headers["permissions-policy"]).toContain("camera=()");
	expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
	expect(policyHeader(headers)).toMatch(/script-src [^;]*'nonce-[A-Za-z0-9+/=]+'/);
	if (baseURL?.startsWith("https://")) expect(headers["strict-transport-security"]).toContain("max-age=");
	else expect(headers["strict-transport-security"]).toBeUndefined();

	const api = await page.request.get("/api/v1/onboarding");
	expect(api.headers()["x-content-type-options"]).toBe("nosniff");
	expect(api.headers()["x-frame-options"]).toBe("DENY");
	expect(api.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
	expect(api.headers()["content-security-policy"]).not.toContain("script-src");
});

test("the main pages load without content security policy violations", async ({ page }) => {
	const violations: string[] = [];
	await page.exposeFunction("reportViolation", (text: string) => violations.push(text));
	await page.addInitScript(() => {
		document.addEventListener("securitypolicyviolation", (event) => void (window as unknown as { reportViolation: (text: string) => void }).reportViolation(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}`));
	});
	page.on("console", (message) => {
		if (/content security policy/i.test(message.text())) violations.push(message.text());
	});
	await page.goto("/login");
	await expect(page.getByRole("heading").first()).toBeVisible();
	await ensureBrowserOwner(page);
	for (const path of ["/", "/account", "/organizations", "/admin/notification-channels", "/docs/api"]) {
		await page.goto(path);
		await page.waitForLoadState("networkidle");
	}

	expect(violations).toEqual([]);
});
