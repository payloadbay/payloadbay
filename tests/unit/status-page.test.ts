import { expect, test } from "bun:test";
import { hostedStatusUrl, statusUrlFor } from "../../apps/web/src/app/lib/status-page.ts";

test("the hosted service links its status page", () => {
	expect(statusUrlFor({ PAYLOADBAY_DEPLOYMENT_MODE: "hosted" })).toBe(hostedStatusUrl);
});

test("self-hosted instances and an unset mode show no status link", () => {
	expect(statusUrlFor({ PAYLOADBAY_DEPLOYMENT_MODE: "self-hosted" })).toBeUndefined();
	expect(statusUrlFor({})).toBeUndefined();
	expect(statusUrlFor({ PAYLOADBAY_DEPLOYMENT_MODE: "  " })).toBeUndefined();
});
