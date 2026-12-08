import { test, expect } from "../helpers/browser-test.ts";
import type { Page } from "@playwright/test";
import { resetBrowserData } from "../helpers/browser-data.ts";
import { ensureBrowserOwner } from "../helpers/browser-auth.ts";

test.beforeEach(resetBrowserData);

test("pages and API responses carry the security headers", async ({ page, baseURL }) => {
	const response = await page.goto("/login");
	const headers = response!.headers();
	expect(headers["x-content-type-options"]).toBe("nosniff");
	expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
	expect(headers["x-frame-options"]).toBe("DENY");
	expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
	expect(headers["permissions-policy"]).toContain("camera=()");
	expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
	expect(headers["content-security-policy"]).toMatch(/script-src [^;]*'nonce-[A-Za-z0-9+/=]+'/);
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
	await page.exposeFunction("reportViolation", (text: string) => violations.push(page.url() + " " + text));
	await page.addInitScript(() => {
		document.addEventListener("securitypolicyviolation", (event) => void (window as unknown as { reportViolation: (text: string) => void }).reportViolation(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}`));
	});
	page.on("console", (message) => {
		if (/content security policy/i.test(message.text())) violations.push(page.url() + " " + message.text());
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

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

async function recordViolations(page: Page) {
	const violations: string[] = [];
	await page.exposeFunction("reportViolation", (text: string) => violations.push(text));
	await page.addInitScript(() => {
		document.addEventListener("securitypolicyviolation", (event) => void (window as unknown as { reportViolation: (text: string) => void }).reportViolation(`${event.violatedDirective} ${event.blockedURI}`));
	});

	return violations;
}

test("the email preview shows a remote image and other pages still block remote images", async ({ page }) => {
	const violations = await recordViolations(page);
	await page.route("https://images.example.test/**", (route) => route.fulfill({ contentType: "image/png", body: pixel }));
	await page.route("**/api/v1/notification-channels/preview", (route) => route.fulfill({ json: { decision: { kind: "email" }, logs: [], email: { html: "<p>Hello</p><img id='logo' alt='logo' src='https://images.example.test/logo.png'>", text: "Hello" } } }));
	await ensureBrowserOwner(page);
	const channels = (await (await page.request.get("/api/v1/notification-channels")).json()) as { id: string; builtin: boolean; kind: string }[];
	const builtin = channels.find((channel) => channel.builtin && channel.kind === "email");
	expect(builtin).toBeDefined();
	await page.goto("/admin/notification-channels/" + builtin!.id);
	const frame = page.frameLocator("iframe[title='Notification email preview']");
	await expect(frame.locator("#logo")).toBeVisible();
	await expect.poll(() => frame.locator("#logo").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
	expect(violations).toEqual([]);

	await page.goto("/account");
	await page.evaluate(() => {
		const image = document.createElement("img");
		image.src = "https://images.example.test/other.png";
		document.body.append(image);
	});
	await expect.poll(() => violations.length).toBeGreaterThan(0);
	expect(violations[0]).toContain("img-src");
});
