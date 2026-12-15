import { selectVerificationMail, type FixtureMail } from "./mail-selection";
import { rolePermissions } from "../../packages/domain/src/authorization.ts";
import { expect, test, type Page, type APIRequestContext } from "@playwright/test";

const origin = () => String(test.info().project.use.baseURL);

export const commandHeaders = () => ({ origin: origin(), "x-payloadbay-csrf": "1" });

async function mailSnapshot(request: APIRequestContext) {
	const messages = await (await request.get(process.env.PAB_TEST_MAIL_URL + "/api/v1/messages")).json();

	return new Set<string>((messages.messages as FixtureMail[]).map((message) => message.ID));
}

async function verifyNextCode(page: Page, email: string, before: ReadonlySet<string>) {
	let id = "";
	await expect
		.poll(async () => {
			const messages = await (await page.request.get(process.env.PAB_TEST_MAIL_URL + "/api/v1/messages")).json();
			id = selectVerificationMail(messages.messages, email, before)?.ID ?? "";

			return id;
		})
		.not.toBe("");
	const message = await (await page.request.get(process.env.PAB_TEST_MAIL_URL + "/api/v1/message/" + id)).json();
	const otp = message.Text.match(/\b\d{6}\b/)?.[0];
	expect(otp).toBeTruthy();
	const verified = await page.request.post("/api/auth/sign-in/email-otp", { headers: { origin: origin() }, data: { email, otp } });
	expect(verified.status()).toBe(200);
}

export async function signInBrowser(page: Page, email: string) {
	const before = await mailSnapshot(page.request);
	const requested = await page.request.post("/api/auth/email-otp/send-verification-otp", { headers: { origin: origin() }, data: { email, type: "sign-in" } });
	expect(requested.status()).toBe(200);
	await verifyNextCode(page, email, before);
}

/** Invite `email` to a place, accept the invitation with a browser session of its own and return that session's page. */
export async function joinBrowserUser(page: Page, scope: { type: string; id: string }, email: string, role: "owner" | "viewer") {
	const before = await mailSnapshot(page.request);
	const invited = await page.request.post("/api/v1/invitations", { headers: commandHeaders(), data: { scope, email, grants: [{ scope, role, permissions: rolePermissions[role] }] } });
	expect(invited.status()).toBe(200);
	const token = ((await invited.json()).url as string).match(/[A-Za-z0-9_-]{43}/)![0];
	// The invitation goes to the same address as the sign-in code, so it has to arrive before the code is looked up.
	await expect
		.poll(async () => {
			const messages = await (await page.request.get(process.env.PAB_TEST_MAIL_URL + "/api/v1/messages")).json();

			return Boolean(selectVerificationMail(messages.messages, email, before));
		})
		.toBe(true);
	const context = await page.context().browser()!.newContext({ baseURL: origin() });
	const other = await context.newPage();
	await signInBrowser(other, email);
	expect((await other.request.post("/api/v1/invitations/accept", { headers: commandHeaders(), data: { token } })).status()).toBe(200);

	return other;
}

export async function ensureBrowserOwner(page: Page) {
	const configured = (await (await page.request.get("/api/v1/bootstrap")).json()).configured;
	if (configured) {
		await signInBrowser(page, "browser@example.test");

		return;
	}

	const before = await mailSnapshot(page.request);
	const secret = process.env.PAYLOADBAY_BOOTSTRAP_SECRET;
	const response = await page.request.post("/api/v1/bootstrap", {
		headers: commandHeaders(),
		data: {
			action: "request-code",
			secret,
			email: "browser@example.test",
			name: "Browser owner",
		},
	});
	expect(response.status()).toBe(200);
	await verifyNextCode(page, "browser@example.test", before);
	expect((await page.request.post("/api/v1/bootstrap", { headers: commandHeaders(), data: { action: "complete", secret } })).status()).toBe(200);
}

/** Until the instance has an owner every page redirects to /setup; tests of other pages need a set-up instance and no session. */
export async function ensureBrowserInstallation(page: Page) {
	const configured = (await (await page.request.get("/api/v1/bootstrap")).json()).configured;
	if (configured) return;
	await ensureBrowserOwner(page);
	await page.context().clearCookies();
}

/** The first accessible organization is test context, never an authorization grant. */
export async function browserOrganization(page: Page) {
	const response = await page.request.get("/api/v1/organizations");
	expect(response.status()).toBe(200);
	const organizations = await response.json();
	expect(organizations.length).toBeGreaterThan(0);

	return organizations[0].id as string;
}

type RouteResult = {
	id: string;
	name: string;
	slug: string;
	config_version: number;
	ingress_key: string;
	groupId: string;
};

/**
 * Create a route through the API. Every route delivers to a target group, so this creates the group first; pass
 * `deliveryUrl` to give it one HTTP target that is also its health check.
 */
export async function createRoute(
	page: Page,
	projectId: string,
	data: {
		name: string;
		slug: string;
		deliveryUrl?: string;
		priority?: 0 | 50;
	},
	headers: Record<string, string> = commandHeaders(),
): Promise<RouteResult> {
	const { deliveryUrl, ...route } = data;
	const group = await (await page.request.post("/api/v1/projects/" + projectId + "/target-groups", { headers, data: { name: route.slug + " receivers" } })).json();
	if (deliveryUrl) {
		const target = await page.request.post("/api/v1/target-groups/" + group.id + "/targets", { headers, data: { name: route.slug + " receiver", deliveryUrl, healthUrl: deliveryUrl } });
		expect(target.ok()).toBe(true);
	}

	const response = await page.request.post("/api/v1/projects/" + projectId + "/endpoints", { headers, data: { ...route, groupId: group.id } });
	expect(response.ok()).toBe(true);

	return response.json();
}
