import { addFlowStep, chooseOption } from "../helpers/select-option.ts";
import { test, expect } from "../helpers/browser-test.ts";
import { browserOrganization, createRoute, ensureBrowserInstallation } from "../helpers/browser-auth.ts";
import { resetBrowserData } from "../helpers/browser-data.ts";
import type { Locator, Page } from "@playwright/test";

test.beforeEach(resetBrowserData);
// Every test starts from a reset database, so Playwright may split the tests of this file across CI shards.
test.describe.configure({ mode: "parallel" });

/** Opens a row's actions menu (labelled "Actions for <name>" and similar) and picks one item. */
async function rowAction(page: Page, menu: string, item: string) {
	await page.getByRole("button", { name: menu, exact: true }).click();
	await page.getByRole("menu", { name: menu, exact: true }).getByRole("menuitem", { name: item }).click();
}

/** Closes open toasts; on a phone they sit over the buttons at the bottom of the page. */
async function closeToasts(page: Page) {
	const toasts = page.getByRole("region", { name: /notifications?\.$/ }).getByRole("alertdialog");
	// Use the keyboard: the close button can sit under page content while the stack animates.
	// Retry, because a toast from the last action can arrive after the first count.
	await expect(async () => {
		for (let open = await toasts.count(); open > 0; open--) {
			await toasts.first().getByRole("button", { name: "Close", exact: true }).focus();
			await page.keyboard.press("Enter");
		}

		await expect(toasts).toHaveCount(0, { timeout: 1000 });
	}).toPass();
}

/** Clicks a button that a toast may cover on a phone, closing toasts that arrive in the meantime. */
async function clickPastToasts(page: Page, button: Locator) {
	await expect(async () => {
		await closeToasts(page);
		await button.click({ timeout: 2000 });
	}).toPass();
}

test("U60 setup explains service errors and retry recovers", async ({ page }) => {
	let unavailable = true;
	await page.route("**/api/v1/bootstrap", async (route) => {
		if (unavailable) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "Service unavailable" } }) });
		else await route.continue();
	});
	await page.goto("/setup");
	await expect(page.getByRole("heading", { name: "Setup can’t start yet", exact: true })).toBeVisible();
	await expect(page.getByText("Check the server configuration", { exact: true })).toBeVisible();
	await expect(page.getByText("Database", { exact: true })).toBeVisible();
	await expect(page.getByText("Email", { exact: true })).toBeVisible();
	unavailable = false;
	await page.getByRole("button", { name: "Try again", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Set up Payload Bay", exact: true })).toBeVisible();
	await expect(page.getByLabel("Setup secret", { exact: true })).toBeVisible();
	await expect(page.getByLabel("Your name")).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Setup can’t start yet", exact: true })).toHaveCount(0);
});

test("U60b setup walks secret, owner and email one step at a time and returns to the secret on rejection", async ({ page }) => {
	await page.route("**/api/v1/bootstrap", async (route) => {
		if (route.request().method() === "POST") await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: { code: "invalid_setup_secret", message: "Setup credentials are invalid", correlationId: "c1" } }) });
		else await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ configured: false }) });
	});
	await page.goto("/setup");
	await expect(page.getByLabel("Your name")).toHaveCount(0);
	await expect(page.getByLabel("Email address")).toHaveCount(0);
	await page.getByLabel("Setup secret", { exact: true }).fill("wrong");
	await page.getByRole("button", { name: "Continue", exact: true }).click();
	await expect(page.getByLabel("Setup secret", { exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await expect(page.getByLabel("Setup secret", { exact: true })).toHaveValue("wrong");
	await page.getByRole("button", { name: "Continue", exact: true }).click();
	await page.getByLabel("Your name").fill("Browser owner");
	await page.getByLabel("Email address").fill("browser@example.test");
	await page.getByRole("button", { name: "Send verification code", exact: true }).click();
	await expect(page.getByLabel("Setup secret", { exact: true })).toBeVisible();
	await expect(page.getByText("This doesn't match the setup secret.")).toBeVisible();
	await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("U61 setup and login use real SMTP codes", async ({ page, request }) => {
	await page.clock.install();
	const mailUrl = process.env.PAB_TEST_MAIL_URL;
	expect(mailUrl).toBeTruthy();

	async function code(after = 0) {
		let id = "";
		await expect
			.poll(async () => {
				const data = await (await request.get(mailUrl + "/api/v1/messages")).json();
				if (data.total > after) id = data.messages[0].ID;

				return data.total;
			})
			.toBeGreaterThan(after);
		const message = await (await request.get(mailUrl + "/api/v1/message/" + id)).json();
		const otp = message.Text.match(/\b\d{6}\b/)?.[0];
		expect(otp).toBeTruthy();

		return otp!;
	}

	await page.goto("/setup");
	await page.getByLabel("Setup secret", { exact: true }).fill(process.env.PAYLOADBAY_BOOTSTRAP_SECRET!);
	await page.getByRole("button", { name: "Continue", exact: true }).click();
	await page.getByLabel("Your name").fill("Browser owner");
	await page.getByLabel("Email address").fill("browser@example.test");
	await page.getByRole("button", { name: "Send verification code", exact: true }).click();
	await expect(page.getByText(/Resend in \d+s/)).toBeVisible();
	await page.getByLabel("Verification code").fill(await code());
	await page.getByRole("button", { name: "Finish setup", exact: true }).click();
	await expect(page).toHaveURL(/\/$/);
	const me = await page.request.get("/api/v1/me");
	expect(me.status()).toBe(200);
	expect((await me.json()).user.email).toBe("browser@example.test");
	const pool = (await import("../../packages/domain/src/db.ts")).database(process.env.DATABASE_URL!);
	try {
		await pool.query("UPDATE payloadbay.auth_request_window SET window_started_at=clock_timestamp()-interval '31 seconds' WHERE key LIKE 'otp-cooldown:%'");
	} finally {
		await pool.end();
	}

	await page.clock.fastForward(31_000);
	// A signed-in browser skips the sign-in form; a fresh one signs in with a new code.
	await page.goto("/login");
	await expect(page).toHaveURL(/\/$/);
	await page.context().clearCookies();
	await page.goto("/login");
	await expect(page.getByRole("heading", { name: "Sign in to Payload Bay" })).toBeVisible();
	await page.getByLabel("Email address").fill("browser@example.test");
	await page.getByRole("button", { name: "Send sign-in code", exact: true }).click();
	await page.getByLabel("Sign-in code").fill(await code(1));
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await expect(page).toHaveURL(/\/$/);
	expect((await page.request.get("/api/v1/me")).status()).toBe(200);
});

test("U62 dashboard hides projects outside inherited access", async ({ page }) => {
	const { ensureBrowserOwner, signInBrowser, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const me = await (await page.request.get("/api/v1/me")).json();
	const headers = commandHeaders();
	const workspaceResponse = await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Browser workspace", slug: "browser-workspace" } });
	expect(workspaceResponse.status()).toBe(200);
	const workspace = await workspaceResponse.json();

	const create = async (name: string, slug: string) => {
		const response = await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name, slug } });
		expect(response.status()).toBe(200);

		return response.json();
	};

	const visible = await create("Visible project", "visible");
	await create("Hidden project", "hidden");
	const { database } = await import("../../packages/domain/src/db.ts");
	const { createAuth } = await import("../../packages/domain/src/auth-runtime.ts");
	const { readServerConfig } = await import("../../packages/domain/src/config.ts");
	const pool = database(process.env.DATABASE_URL!);
	const service = createAuth(pool, readServerConfig(process.env));
	try {
		const user = (await service.api.createUser({ body: { email: "viewer@example.test", name: "Project viewer" } })).user;
		await pool.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,$2)", [me.instanceId, user.id]);
		await pool.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES($1,'project',$2,'viewer',ARRAY['metadata.read'])", [user.id, visible.id]);
	} finally {
		await service.close();
		await pool.end();
	}

	await signInBrowser(page, "viewer@example.test");
	await page.goto("/");
	await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
	await expect(page.getByRole("list", { name: "Projects", exact: true }).getByRole("listitem").filter({ hasText: "Visible project" })).toBeVisible();
	await expect(page.getByText("Hidden project", { exact: true })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "New workspace" })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "New project" })).toHaveCount(0);

	await page.goto("/projects/" + visible.id + "/members");
	await expect(page.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Invite member" }), "viewers see the member list read only").toHaveCount(0);
	await page.goto("/projects/00000000-0000-4000-8000-000000000000/members");
	await expect(page.getByText("Project not found", { exact: true })).toBeVisible();
});

test("U63 member editing preserves presets and customized rights", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const me = await (await page.request.get("/api/v1/me")).json();
	const { database } = await import("../../packages/domain/src/db.ts");
	const { createAuth } = await import("../../packages/domain/src/auth-runtime.ts");
	const { readServerConfig } = await import("../../packages/domain/src/config.ts");
	const pool = database(process.env.DATABASE_URL!);
	const service = createAuth(pool, readServerConfig(process.env));
	let memberId = "";
	try {
		const member = (await service.api.createUser({ body: { email: "member@example.test", name: "Editable member" } })).user;
		memberId = member.id;
		await pool.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,$2)", [me.instanceId, memberId]);
		await pool.query("INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions) VALUES($1,'instance',$2,'viewer',ARRAY['metadata.read','notifications.read'])", [memberId, me.instanceId]);
	} finally {
		await service.close();
		await pool.end();
	}

	await page.goto("/admin/members");
	await expect(page.getByRole("heading", { name: "Instance members" })).toBeVisible();
	await rowAction(page, "Actions for Editable member", "Edit permissions");
	await expect(page.getByRole("dialog", { name: /^Permissions for / })).toBeVisible();
	await chooseOption(page.getByRole("button", { name: new RegExp("Role preset") }), "admin");
	await page
		.getByRole("dialog", { name: /^Permissions for / })
		.getByRole("button", { name: "Cancel", exact: true })
		.click();
	await expect(page.getByRole("dialog", { name: /^Permissions for / })).toHaveCount(0);
	const unchanged = await (await page.request.get("/api/v1/members?scopeType=instance&scopeId=" + me.instanceId)).json();
	expect(unchanged.find((member: { user_id: string }) => member.user_id === memberId).role_preset).toBe("viewer");
	await rowAction(page, "Actions for Editable member", "Edit permissions");
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog", { name: /^Permissions for / })).toHaveCount(0);
	await rowAction(page, "Actions for Editable member", "Edit permissions");
	await chooseOption(page.getByRole("button", { name: new RegExp("Role preset") }), "operator");
	await expect(page.getByRole("checkbox", { name: "Read event payloads", exact: true })).toBeChecked();
	await page.getByText("Read event payloads", { exact: true }).click();
	await expect(page.getByRole("checkbox", { name: "Read event payloads", exact: true })).not.toBeChecked();
	await page.getByText("Read audit history", { exact: true }).click();
	await expect(page.getByRole("checkbox", { name: "Read audit history", exact: true })).toBeChecked();
	await expect(page.getByLabel("Role preset")).toContainText("Custom");
	await page.getByRole("button", { name: "Save permissions" }).click();
	await expect(page.getByRole("dialog", { name: /^Permissions for / })).toHaveCount(0);
	const members = await (await page.request.get("/api/v1/members?scopeType=instance&scopeId=" + me.instanceId)).json();
	const member = members.find((m: { user_id: string }) => m.user_id === memberId);
	expect(member.role_preset).toBe("custom");
	expect(member.permissions).toContain("audit.read");
	expect(member.permissions).not.toContain("payload.read");
	expect(member.version).toBe(2);
});

test("U64 local theme fonts and icons render without remote requests", async ({ page }) => {
	const remote: string[] = [];
	page.on("request", (r) => {
		if (!["127.0.0.1", "localhost"].includes(new URL(r.url()).hostname)) remote.push(r.url());
	});
	await ensureBrowserInstallation(page);
	await page.goto("/login");
	await expect(page.getByRole("heading", { name: "Sign in to Payload Bay" })).toBeVisible();
	const theme = await page.evaluate(async () => {
		await document.fonts.ready;
		const dark = getComputedStyle(document.body).backgroundColor;
		document.documentElement.setAttribute("data-theme", "light");
		const light = getComputedStyle(document.body).backgroundColor;

		return {
			dark,
			light,
			font: getComputedStyle(document.body).fontFamily,
			loaded: document.fonts.check('16px "Inter Variable"'),
			accent: getComputedStyle(document.documentElement).getPropertyValue("--accent"),
		};
	});
	expect(theme.font).toContain("Inter Variable");
	expect(theme.loaded).toBe(true);
	expect(theme.accent).toContain("oklch");
	expect(theme.dark).not.toBe(theme.light);
	expect(remote).toEqual([]);
});

test("U261 project dashboard creates a route that delivers to a target group", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Delivery workspace", slug: "delivery-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Delivery project", slug: "delivery-project" } })).json();
	await page.goto("/projects/" + project.id);
	await expect(page.getByRole("heading", { name: "Delivery project", exact: true }), "Project detail must be available").toBeVisible();
	// Without a destination the checklist starts there and the route step waits for it.
	await expect(page.getByRole("button", { name: "Create route", exact: true }), "a route needs a destination to deliver to").toBeDisabled();
	const group = await (await page.request.post("/api/v1/projects/" + project.id + "/target-groups", { headers, data: { name: "Application" } })).json();
	await page.reload();
	await page.getByRole("button", { name: "New route", exact: true }).click();
	const routeDialog = page.getByRole("dialog", { name: "New route", exact: true });
	await routeDialog.getByLabel("Name", { exact: true }).fill("Stripe");
	await expect(routeDialog).toContainText("Application");
	await routeDialog.getByRole("button", { name: "Create route", exact: true }).click();
	await expect(page).toHaveURL(new RegExp("/projects/" + project.id + "/routes/[0-9a-f-]+$"));
	await expect(page.getByRole("heading", { name: "Stripe", exact: true })).toBeVisible();
	await page.goto("/projects/" + project.id);
	await expect(page.getByRole("grid", { name: "Routes", exact: true }).getByRole("row", { name: /Stripe/ })).toContainText("Application");
	const routes = await (await page.request.get("/api/v1/projects/" + project.id + "/endpoints")).json();
	expect(routes).toHaveLength(1);
	expect(routes[0].forward_group_id).toBe(group.id);
});

test("U80 route editor separates ingress and processing bodies", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Editor workspace", slug: "editor-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Editor project", slug: "editor-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Editable route", slug: "editable" }, headers);
	for (const [stage, body] of [
		["ingress", "export async function POST(ctx: IngressContext): Promise<IngressDecision> { return ctx.respondOnly({ status: 200, body: 'ok' }); }"],
		["processing", "export default async function processEvent(ctx: ProcessingContext): Promise<ProcessingDecision> { return ctx.complete(); }"],
	])
		expect((await page.request.patch("/api/v1/endpoints/" + route.id + "/drafts/" + stage, { headers: { ...headers, "if-match": JSON.stringify("1") }, data: { body } })).status()).toBe(200);
	// The old Scripts link lands on the Flow, where each script is a Script file step in its own lane.
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=code");
	await expect(page.getByRole("heading", { name: "Flow", exact: true })).toBeVisible();
	await expect(page.getByText("This route was written as scripts", { exact: true })).toBeVisible();
	const ingressStep = page.getByLabel("Step: Ingress script", { exact: true });
	await expect(ingressStep, "Each lane shows its own Script file step").toBeVisible();
	await ingressStep.click();
	await expect(page.getByRole("region", { name: "Settings of Ingress script", exact: true })).toBeVisible();
	await expect(page.locator(".monaco-editor .view-lines").first()).toContainText("async function POST(ctx: IngressContext)");
	await expect(page.getByRole("textbox", { name: "Ingress code", exact: true })).toBeAttached();
	await page.getByLabel("Step: Processing script", { exact: true }).click();
	await expect(page.locator(".monaco-editor .view-lines").first()).toContainText("async function processEvent(ctx: ProcessingContext)");
	await expect(page.getByRole("textbox", { name: "Processing code", exact: true })).toBeAttached();
	await expect(page.getByRole("textbox", { name: "Ingress code", exact: true })).toHaveCount(0);
});

test("the flow editor adds a Code step, wires it in with the mouse and publishes the result", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Flow workspace", slug: "flow-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Flow project", slug: "flow-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Flow route", slug: "flow-route" }, headers);
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=flow");
	await expect(page.getByRole("heading", { name: "Flow", exact: true })).toBeVisible();
	const canvas = page.getByTestId("flow-canvas");
	for (const step of ["Webhook received", "Respond", "Event accepted", "Deliver"]) await expect(canvas.getByLabel("Step: " + step, { exact: true })).toBeVisible();
	await expect(page.getByText("v1 is current", { exact: true })).toBeVisible();

	// A step added with nothing selected is placed loose; the problem list says so until it is wired in.
	await addFlowStep(page, "Code");
	const problems = page.getByRole("region", { name: "Flow problems", exact: true });
	await expect(problems).toContainText("Code");

	const handle = (node: string, kind: "source" | "target", port?: string) => canvas.locator(`.react-flow__handle.${kind}[data-nodeid="${node}"]` + (port ? `[data-handleid="${port}"]` : ""));

	const drag = async (from: Locator, to: Locator) => {
		await canvas.scrollIntoViewIfNeeded();
		const start = (await from.boundingBox())!;
		const end = (await to.boundingBox())!;
		await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
		await page.mouse.down();
		await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
		await page.mouse.up();
	};

	await drag(handle("webhook", "source", "next"), handle("code", "target"));
	await drag(handle("code", "source", "next"), handle("respond", "target"));
	await expect(problems).toHaveCount(0);
	await expect(canvas.getByRole("group", { name: "Next of Code leads to Respond", exact: true })).toBeAttached();
	await page.getByRole("button", { name: "Save flow", exact: true }).click();
	await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
	await expect(page.getByText("1 change not published", { exact: true })).toBeVisible();
	const flow = await (await page.request.get("/api/v1/endpoints/" + route.id + "/flow")).json();
	expect(flow.definition.edges).toEqual(
		expect.arrayContaining([
			{ from: "webhook", port: "next", to: "code" },
			{ from: "code", port: "next", to: "respond" },
		]),
	);
	const draft = await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/ingress")).json();
	expect(draft.body).toContain("ctx.request is the incoming request");

	// The generated code names the lines each step occupies.
	await page.getByRole("tab", { name: "Generated code", exact: true }).click();
	await expect(page.getByRole("button", { name: /^Code · lines/ })).toBeVisible();
	await page.getByRole("tab", { name: "Canvas", exact: true }).click();

	await page.getByRole("link", { name: "Review and publish", exact: true }).click();
	await page.getByRole("button", { name: "Publish as v2…", exact: true }).click();
	await page.getByRole("alertdialog", { name: "Publish v2?", exact: true }).getByRole("button", { name: "Publish v2", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: /^Published/ })).toBeVisible({ timeout: 20000 });
	// The version keeps the flow it was made from; the list carries metadata only, one version carries its code and flow.
	const publications: { id: string; active: boolean }[] = await (await page.request.get("/api/v1/endpoints/" + route.id + "/publications")).json();
	const current = publications.find((publication) => publication.active)!;
	const version = await (await page.request.get("/api/v1/endpoints/" + route.id + "/publications?id=" + current.id)).json();
	expect(version.flow_definition.nodes.map((node: { id: string }) => node.id)).toContain("code");

	// On a phone the palette and the canvas fit without sideways scrolling.
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=flow");
	await expect(canvas).toBeVisible();
	await expect(page.getByRole("group", { name: "Add step", exact: true })).toBeVisible();
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
	await page.screenshot({ path: test.info().outputPath("flow-editor-mobile.png"), fullPage: true });
});

test("U75 a Script file step starts from the default script and edits stay with their route", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Template workspace", slug: "template-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Template project", slug: "template-project" } })).json();

	const create = async (slug: string) => createRoute(page, project.id, { name: slug, slug }, headers);

	const first = await create("first");
	const second = await create("second");
	await page.goto("/projects/" + project.id + "/routes/" + first.id + "?section=flow");
	await addFlowStep(page, "Script file");
	const code = page.getByRole("textbox", { name: "Ingress code", exact: true });
	await code.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.keyboard.insertText('export async function POST(ctx: IngressContext): Promise<IngressDecision> { return ctx.respondOnly({status:200,body:"my custom copy"}); }');
	await page.getByRole("button", { name: "Save flow", exact: true }).click();
	await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
	await expect(page.getByText("1 change not published", { exact: true })).toBeVisible();
	const saved = await (await page.request.get("/api/v1/endpoints/" + first.id + "/drafts/ingress")).json();
	expect(saved.body).toContain("my custom copy");
	expect(saved.body).not.toContain("ctx.accept(");
	await page.goto("/projects/" + project.id + "/routes/" + second.id + "?section=flow");
	await addFlowStep(page, "Script file");
	await expect(page.getByRole("textbox", { name: "Ingress code", exact: true })).toBeAttached();
	await page.getByRole("button", { name: "Save flow", exact: true }).click();
	await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
	await expect(page.getByText("1 change not published", { exact: true })).toBeVisible();
	const another = await (await page.request.get("/api/v1/endpoints/" + second.id + "/drafts/ingress")).json();
	expect(another.body, "A new Script file step starts from the default script, untouched by the other route's edits").toContain("export async function POST(ctx: IngressContext)");
	expect(another.body).toContain("ctx.accept(");
	expect(another.body).not.toContain("my custom copy");
});

test("U265 route editor binds an encrypted signing secret version", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Secret workspace", slug: "secret-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Secret project", slug: "secret-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Signed route", slug: "signed" }, headers);
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=flow");
	// Adding after the selected webhook inserts the step between it and Respond.
	await page.getByLabel("Step: Webhook received", { exact: true }).click();
	await addFlowStep(page, "Verify signature");
	const settings = page.getByRole("region", { name: "Settings of Verify signature", exact: true });
	await chooseOption(settings.getByRole("button", { name: /Provider/ }), "hmac");
	await settings.getByLabel("Secret name", { exact: true }).fill("SIGNING_SECRET");
	await expect(settings.getByText("Not set for this route yet")).toBeVisible();
	await page.getByRole("button", { name: "Save flow", exact: true }).click();
	await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
	const compiled = await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/ingress")).json();
	expect(compiled.body).toContain('secrets["SIGNING_SECRET"]');
	await page.getByRole("link", { name: "Secrets", exact: true }).click();
	await expect(page.getByRole("button", { name: "New secret", exact: true }), "Secret version controls must be available").toBeVisible();
	await page.getByRole("button", { name: "New secret", exact: true }).click();
	await expect(page.getByLabel("Secret key")).toHaveValue("");
	await page.getByLabel("Secret key").fill("SIGNING_SECRET");
	await page.getByLabel("Secret value").fill("fixture-private-signing-key");
	await page.getByRole("dialog", { name: "New secret", exact: true }).getByRole("button", { name: "Create secret", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "New secret", exact: true })).toHaveCount(0);
	const signingSecret = page.getByRole("grid", { name: "Secret inventory", exact: true }).getByRole("row", { name: /SIGNING_SECRET/ });
	await expect(signingSecret).toContainText("Ingress");
	await expect(signingSecret).toContainText("Processing");
	await expect(signingSecret).toContainText("v1");
	// Secret changes save into the draft at once; publishing stays a separate step.
	await expect(page.getByRole("alertdialog", { name: "Saved to the draft" })).toBeVisible();
	await expect(page.getByText(/^1 unpublished change · /)).toBeVisible();
	const draft = await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/ingress")).json();
	const versions = await (await page.request.get("/api/v1/secrets?scopeType=project&scopeId=" + project.id)).json();
	expect(draft.secret_bindings.SIGNING_SECRET).toBe(versions[0].id);
	expect(JSON.stringify(draft)).not.toContain("fixture-private-signing-key");
	expect(JSON.stringify(versions)).not.toContain("fixture-private-signing-key");
});

test("U116a the delivery alert opens a Needs attention list with the events it counts", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Alert workspace", slug: "alert-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Alert project", slug: "alert-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Alert route", slug: "alert" }, headers);
	const published = await page.request.post("/api/v1/endpoints/" + route.id + "/publications", { headers, data: { expectedVersion: route.config_version, draftVersions: { ingress: 1, processing: 1 } } });
	const publication = await published.json();
	const { database } = await import("../../packages/domain/src/db.ts");
	const pool = database(process.env.DATABASE_URL!);
	try {
		// One delivered after a failed attempt, one that ended failed.
		for (const [state, statuses] of [
			["succeeded", [500, 204]],
			["failed_terminal", [500]],
		] as const) {
			const event = (await pool.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,accepted_body,headers,content_type) VALUES($1,$2,$3,$3,'{}','text/plain') RETURNING id", [route.id, publication.id, Buffer.from(state)])).rows[0].id;
			const execution = (await pool.query('INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id,state,final_result) VALUES($1,$2,$3,$4,\'{"kind":"complete"}\') RETURNING id', [event, route.id, publication.id, state])).rows[0].id;
			await pool.query("INSERT INTO payloadbay.managed_operation(execution_id,operation_id,input_digest,generation) VALUES($1,'primary','fixture',1)", [execution]);
			for (const [index, status] of statuses.entries()) await pool.query("INSERT INTO payloadbay.delivery_attempt(execution_id,operation_id,execution_attempt,generation,started_at,ended_at,status_code) VALUES($1,'primary',$2,1,now()-interval '2 seconds',now()-interval '1 second',$3)", [execution, index + 1, status]);
		}
	} finally {
		await pool.end();
	}

	// On a phone the alert's actions wrap onto their own row inside the alert, above the metric cards.
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/");
	await expect(page.getByText("1 of 2 events failed in the last 24 hours.", { exact: true })).toBeVisible();
	const alertActions = page.locator("[data-slot='problem-alert-actions']").first();
	const alertBox = await alertActions.locator("..").boundingBox();
	const actionsBox = await alertActions.boundingBox();
	expect(alertBox && actionsBox && actionsBox.y + actionsBox.height <= alertBox.y + alertBox.height + 1, "the alert's actions stay inside the alert").toBe(true);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.getByRole("link", { name: "Review failed events", exact: true }).click();
	await expect(page).toHaveURL(/\/events\?tab=attention&range=24h/);
	await expect(page.getByRole("tab", { name: /Needs attention/ })).toHaveAttribute("aria-selected", "true");
	await expect(page.getByRole("tab", { name: "Needs attention 1", exact: true })).toBeVisible();
	await expect(page.getByRole("grid", { name: "Stored events", exact: true }).getByRole("row").filter({ hasText: "Alert route" })).toHaveCount(1);
});

test("U116 event inspector displays HTML payload as escaped text", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Inspector workspace", slug: "inspector-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Inspector project", slug: "inspector-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Inspector route", slug: "inspector" }, headers);
	const published = await page.request.post("/api/v1/endpoints/" + route.id + "/publications", { headers, data: { expectedVersion: route.config_version, draftVersions: { ingress: 1, processing: 1 } } });
	expect(published.status()).toBe(200);
	const publication = await published.json();
	const body = '<script>globalThis.PAYLOADBAY_ATTACKED=true</script><img src="x" onerror="globalThis.PAYLOADBAY_ATTACKED=true">';
	const { database } = await import("../../packages/domain/src/db.ts");
	const pool = database(process.env.DATABASE_URL!);
	try {
		const event = (await pool.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,accepted_body,headers,content_type) VALUES($1,$2,$3,$3,'{}','text/html') RETURNING id", [route.id, publication.id, Buffer.from(body)])).rows[0].id;
		const execution = (await pool.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id,state,final_result) VALUES($1,$2,$3,'succeeded','{\"kind\":\"complete\"}') RETURNING id", [event, route.id, publication.id])).rows[0].id;
		await pool.query("UPDATE payloadbay.execution SET attempt_number=2 WHERE id=$1", [execution]);
		await pool.query("INSERT INTO payloadbay.processing_attempt(execution_id,attempt_number,generation,state,started_at,ended_at,result) VALUES($1,1,1,'retry_wait',now()-interval '2 seconds',now()-interval '1 second','{\"kind\":\"retry\",\"reason\":\"Synthetic processing failure\"}'),($1,2,2,'succeeded',now()-interval '1 second',now(),'{\"kind\":\"complete\"}')", [execution]);
		await pool.query("INSERT INTO payloadbay.managed_operation(execution_id,operation_id,input_digest,generation) VALUES($1,'primary','fixture',1)", [execution]);
		await pool.query("INSERT INTO payloadbay.delivery_attempt(execution_id,operation_id,execution_attempt,generation,started_at,ended_at,status_code,response_body) VALUES($1,'primary',1,1,now()-interval '1 second',now(),503,$2),($1,'primary',2,1,now(),now(),204,''::bytea)", [execution, Buffer.from("Receiver is offline")]);
	} finally {
		await pool.end();
	}

	await page.goto(`/events?workspace=${workspace.id}&project=${project.id}&route=${route.id}&version=${publication.id}`);
	const storedEvents = page.getByRole("list", { name: "Stored events", exact: true });
	await expect(storedEvents, "Event inspection screen must exist").toBeVisible();
	await storedEvents.getByRole("link").first().click();
	const inspector = page.getByRole("region", { name: "Event", exact: true });
	await inspector.getByRole("tab", { name: "Ingress", exact: true }).click();
	await expect(page.getByLabel("Original request body", { exact: true })).toHaveText(body);
	await expect(page.locator('img[src="x"]')).toHaveCount(0);
	expect(await page.evaluate(() => Boolean((globalThis as typeof globalThis & { PAYLOADBAY_ATTACKED?: boolean }).PAYLOADBAY_ATTACKED))).toBe(false);
	await inspector.getByRole("tab", { name: "Processing", exact: true }).click();
	await expect(page.getByLabel("Selected processing attempt")).toContainText("Completed");
	await page.getByRole("button", { name: /Processing attempt/ }).click();
	await page.getByRole("option", { name: /Attempt 1/ }).click();
	await expect(page.getByLabel("Selected processing attempt")).toContainText("Synthetic processing failure");
	await expect(page.getByRole("listbox")).toBeHidden();
	await page.screenshot({ path: test.info().outputPath("processing-attempt-mobile.png"), animations: "disabled" });
	await inspector.getByRole("tab", { name: "Outgoing", exact: true }).click();
	const deliveryAttempts = page.getByRole("list", { name: "Delivery attempts", exact: true });
	await expect(page.getByLabel("Selected delivery attempt")).toContainText("HTTP 204");
	await expect(deliveryAttempts.getByRole("button", { name: /HTTP 204/ })).toHaveAttribute("aria-pressed", "true");
	await deliveryAttempts.getByRole("button", { name: /HTTP 503/ }).click();
	await expect(page.getByLabel("Delivery response body", { exact: true })).toHaveText("Receiver is offline");
	await inspector.getByRole("tab", { name: "Ingress", exact: true }).click();
	await inspector.getByRole("tab", { name: "Outgoing", exact: true }).click();
	await expect(page.getByLabel("Selected delivery attempt")).toContainText("HTTP 503");
	await deliveryAttempts.getByRole("button", { name: /HTTP 204/ }).click();
	await expect(page.getByLabel("Selected delivery attempt")).toContainText("HTTP 204");
	const bounds = await inspector.boundingBox();
	expect(bounds!.x).toBeGreaterThanOrEqual(0);
	expect(bounds!.width).toBeLessThanOrEqual(390);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.screenshot({ path: test.info().outputPath("attempt-inspector-mobile.png") });
	await page.getByRole("link", { name: "Back to events", exact: true }).click();
	await expect(inspector).toHaveCount(0);
	const filters = page.getByRole("dialog", { name: "Filters", exact: true });
	await page.getByRole("button", { name: "Filters", exact: true }).click();
	await filters.getByRole("group", { name: "Delivery", exact: true }).getByText("Failed", { exact: true }).click();
	await page.keyboard.press("Escape");
	// Valid filters with no matching event are an empty result, never a validation error.
	await expect(page.getByRole("heading", { name: "No events match these filters", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Filters", exact: true }).click();
	await filters.getByRole("group", { name: "Delivery", exact: true }).getByText("Failed", { exact: true }).click();
	await page.keyboard.press("Escape");
	await expect(storedEvents).toBeVisible();
	const entry = (await (await page.request.get("/api/v1/projects/" + project.id + "/events")).json()).items[0];
	const originalHistory = await (await page.request.get("/api/v1/events/" + entry.id)).json();
	const before = originalHistory.executions.length;
	// The mobile event cards carry their own selection checkbox.
	const selectRow = storedEvents.getByRole("listitem").filter({ hasText: "Inspector route" }).getByRole("checkbox");
	const selectionBar = page.getByRole("toolbar", { name: "Selection", exact: true });
	await selectRow.press("Space");
	await expect(selectRow).toBeChecked();
	await expect(selectionBar).toContainText("1 selected");
	await selectionBar.getByRole("button", { name: "Replay 1 event…", exact: true }).click();
	const replayDialog = page.getByRole("dialog", { name: "Replay 1 event", exact: true });
	await expect(replayDialog).toContainText("Inspector route ×1");
	await replayDialog.getByText("Current version of each route", { exact: true }).click();
	await expect(replayDialog.getByRole("radio", { name: /Current version of each route/ })).toBeChecked();
	await replayDialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(replayDialog).not.toBeVisible();
	expect((await (await page.request.get("/api/v1/events/" + entry.id)).json()).executions).toHaveLength(before);
	await selectionBar.getByRole("button", { name: "Replay 1 event…", exact: true }).click();
	await page.keyboard.press("Escape");
	await expect(replayDialog).not.toBeVisible();
	await selectionBar.getByRole("button", { name: "Replay 1 event…", exact: true }).click();
	await replayDialog.getByRole("button", { name: "Replay 1 event", exact: true }).click();
	await expect(replayDialog).not.toBeVisible();
	await expect.poll(async () => (await (await page.request.get("/api/v1/events/" + entry.id)).json()).executions.length).toBe(before + 1);
	// U158: successful replay creates a separate execution without changing the original.
	const replayedHistory = await (await page.request.get("/api/v1/events/" + entry.id)).json();
	expect(replayedHistory.executions.find((execution: { id: string }) => execution.id === originalHistory.executions[0].id)).toEqual(originalHistory.executions[0]);
	expect(replayedHistory.executions[0].replay_of_id).toBe(originalHistory.executions[0].id);
	expect(replayedHistory.executions[0].state).toBe("queued");
	expect(replayedHistory.attempts).toEqual(originalHistory.attempts);
	await storedEvents.getByRole("link").first().click();
	await inspector.getByRole("tab", { name: "Processing", exact: true }).click();
	const runs = inspector.getByRole("list", { name: "Runs", exact: true });
	await expect(runs).toContainText("Completed");
	await expect(runs).toContainText("Replay");
	await expect(runs).toContainText("Queued");
	await inspector.getByRole("button", { name: "Replay…", exact: true }).click();
	await page.getByRole("dialog", { name: "Replay event", exact: true }).getByRole("button", { name: "Replay event", exact: true }).click();
	await expect.poll(async () => (await (await page.request.get("/api/v1/events/" + entry.id)).json()).executions.length).toBe(before + 2);
	await page.getByRole("link", { name: "Back to events", exact: true }).click();
	await expect(inspector).toHaveCount(0);
	// The checkbox input is visually hidden; a pointer click lands on its visible control.
	await selectRow.locator('xpath=ancestor::*[@data-slot="checkbox"][1]').click();
	await expect(selectRow).toBeChecked();
	await expect(selectionBar).toContainText("1 selected");
	await selectionBar.getByRole("button", { name: "Clear", exact: true }).click();
	await expect(selectionBar).toHaveCount(0);
	await page.getByRole("button", { name: "Filters", exact: true }).click();
	await filters.getByRole("group", { name: "Delivery", exact: true }).getByText("Delivered", { exact: true }).click();
	await page.keyboard.press("Escape");
	await expect(storedEvents.getByRole("link")).toHaveCount(1);
});

test("U275 stored event appears through authenticated live updates", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Live workspace", slug: "live-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Live project", slug: "live-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Live route", slug: "live" }, headers);
	const published = await page.request.post("/api/v1/endpoints/" + route.id + "/publications", { headers, data: { expectedVersion: route.config_version, draftVersions: { ingress: 1, processing: 1 } } });
	expect(published.status()).toBe(200);
	const publication = await published.json();
	await page.goto("/projects/" + project.id + "/events");
	await expect(page.getByText("No events yet", { exact: true })).toBeVisible();
	const { database } = await import("../../packages/domain/src/db.ts");
	const { appendChange } = await import("../../packages/domain/src/changes.ts");
	const pool = database(process.env.DATABASE_URL!);
	try {
		const db = await pool.connect();
		try {
			await db.query("BEGIN");
			const event = (await db.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,accepted_body,headers,content_type) VALUES($1,$2,$3,$3,'{}','text/plain') RETURNING id", [route.id, publication.id, Buffer.from("live fixture")])).rows[0].id;
			await appendChange(db, { scope: { type: "project", id: project.id }, kind: "event.accepted", resourceId: event });
			await db.query("COMMIT");
		} finally {
			db.release();
		}
	} finally {
		await pool.end();
	}

	await expect(page.getByRole("grid", { name: "Stored events" }), "Committed events must appear without manual refresh").toBeVisible({ timeout: 6000 });
	await expect(page.getByRole("grid", { name: "Stored events" }).getByRole("row").filter({ hasText: "Live route" })).toHaveCount(1);
});

test("U276 administrator opens and personally dismisses runtime advice", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.goto("/");
	await expect(page.getByRole("button", { name: "Inbox", exact: true }), "Notification inbox must be available").toBeVisible();
	await page.getByRole("button", { name: "Inbox", exact: true }).click();
	await page.getByRole("button", { name: "Scripts run under gVisor (runsc) containment", exact: true }).click();
	await expect(page.getByText(/configured to start with a hardened container runtime/)).toBeVisible();
	await page.getByRole("button", { name: "Dismiss notification Scripts run under gVisor (runsc) containment", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "Inbox", exact: true }).getByText("No active notifications.", { exact: true })).toBeVisible();
	await page.reload();
	await page.getByRole("button", { name: "Inbox", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "Inbox", exact: true }).getByText("No active notifications.", { exact: true })).toBeVisible();
});

test("U292a shared helpers preserve immutable revisions when edited and copied", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Code workspace", slug: "code-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Code project", slug: "code-project" } })).json();
	await page.goto("/code/project/" + project.id);
	await expect(page.getByRole("heading", { name: "Shared code", exact: true }), "Code management page must be available").toBeVisible();
	await page.getByRole("button", { name: "New", exact: true }).click();
	await page.getByRole("menuitem", { name: "New helper", exact: true }).click();
	await page.getByLabel("Helper name", { exact: true }).fill("Messages");
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	const code = page.getByRole("textbox", { name: "Shared helper code", exact: true });
	await code.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.evaluate(() => navigator.clipboard.writeText('export function message(){return "shared";}'));
	await page.keyboard.press("ControlOrMeta+V");
	await expect(page.locator(".monaco-editor .view-lines")).toContainText("shared");
	await page.getByRole("button", { name: "Save as v1", exact: true }).click();
	await expect(page.getByText("Saved as v1", { exact: true })).toBeVisible();
	const helperFile = page.getByRole("region", { name: "Helpers", exact: true }).getByRole("button", { name: /Messages/ });
	await expect(helperFile).toBeVisible();
	await expect(page.getByRole("button", { name: "Save as v2", exact: true })).toBeVisible();
	await code.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.evaluate(() => navigator.clipboard.writeText('export function message(){return "shared v2";}'));
	await page.keyboard.press("ControlOrMeta+V");
	await expect(page.locator(".monaco-editor .view-lines")).toContainText("shared v2");
	await page.keyboard.press("ControlOrMeta+s");
	await expect(page.getByText("Saved as v2", { exact: true })).toBeVisible();
	const helperVersions = await (await page.request.get("/api/v1/shared-code?scopeType=project&scopeId=" + project.id)).json();
	const newestHelper = await (await page.request.get("/api/v1/shared-code/" + helperVersions[0].id)).json();
	expect(newestHelper.source).toContain("shared v2");
	await page.getByRole("button", { name: "Actions for Messages", exact: true }).click();
	await page.getByRole("menuitem", { name: "Copy to Code project", exact: true }).click();
	await expect.poll(async () => (await (await page.request.get("/api/v1/shared-code?scopeType=project&scopeId=" + project.id)).json())[0].originRevisionId).toBe(newestHelper.id);
	const copiedHelpers = await (await page.request.get("/api/v1/shared-code?scopeType=project&scopeId=" + project.id)).json();
	const copiedSource = await (await page.request.get("/api/v1/shared-code/" + copiedHelpers[0].id)).json();
	expect(copiedSource.source).toBe(newestHelper.source);
	expect((await (await page.request.get("/api/v1/shared-code/" + newestHelper.id)).json()).source).toBe(newestHelper.source);
});

test("U292b middleware editing and ordering preserve their saved configuration", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Middleware controls", slug: "middleware-controls" } })).json();
	await page.goto("/code/project/" + project.id);

	await page.getByRole("button", { name: "New", exact: true }).click();
	await page.getByRole("menuitem", { name: "New middleware", exact: true }).click();
	await page.getByLabel("Middleware name", { exact: true }).fill("Project policy");
	await chooseOption(page.getByRole("button", { name: /Stage/ }), "ingress");
	await chooseOption(page.getByRole("button", { name: /Stage/ }), "processing");
	await page.getByRole("textbox", { name: "Position", exact: true }).fill("5");
	await page.getByRole("textbox", { name: "Position", exact: true }).press("Tab");
	await page.getByRole("textbox", { name: "Position", exact: true }).fill("0");
	await page.getByRole("textbox", { name: "Position", exact: true }).press("Tab");
	await chooseOption(page.getByRole("button", { name: /If it fails/ }), "optional");
	await chooseOption(page.getByRole("button", { name: /If it fails/ }), "required-fail");
	await chooseOption(page.getByRole("button", { name: /Child overrides/ }), "forbidden");
	await expect(page.locator(".monaco-editor .view-lines").first()).toContainText("ProcessingMiddlewareContext");
	await page.getByRole("button", { name: "Create middleware", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Project policy", exact: true })).toBeVisible();
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	const bindings = await (await page.request.get("/api/v1/middleware?scopeType=project&scopeId=" + project.id)).json();
	expect(bindings).toHaveLength(1);
	expect(bindings[0].scope.id).toBe(project.id);
	expect(bindings[0].stage).toBe("processing");
	expect(bindings[0].overridePolicy).toBe("forbidden");
	expect(bindings[0].requiredAction).toBe("fail");
	const secondResponse = await page.request.post("/api/v1/middleware", {
		headers,
		data: {
			scope: { type: "project", id: project.id },
			stage: "processing",
			name: "Second policy",
			body: "return ctx.continue();",
			position: 1,
			failurePolicy: "required",
			overridePolicy: "allowed",
		},
	});
	expect(secondResponse.ok()).toBe(true);
	await page.reload();
	const processingFiles = page.getByRole("region", { name: "Processing middleware", exact: true });
	await processingFiles
		.getByRole("button", { name: /Second policy/ })
		.last()
		.click();
	await expect(page.getByRole("heading", { name: "Second policy", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Move Second policy up", exact: true }).click();
	await expect.poll(async () => (await (await page.request.get("/api/v1/middleware?scopeType=project&scopeId=" + project.id)).json())[0].name).toBe("Second policy");
	await page.getByRole("button", { name: "Move Second policy down", exact: true }).click();
	await expect.poll(async () => (await (await page.request.get("/api/v1/middleware?scopeType=project&scopeId=" + project.id)).json())[0].name).toBe("Project policy");
	await processingFiles
		.getByRole("button", { name: /Project policy/ })
		.last()
		.click();
	await expect(page.getByRole("heading", { name: "Project policy", exact: true })).toBeVisible();
	await page.getByLabel("Middleware name", { exact: true }).fill("Updated project policy");
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await expect.poll(async () => (await (await page.request.get("/api/v1/middleware?scopeType=project&scopeId=" + project.id)).json())[0].name).toBe("Updated project policy");
});

test("U83 route editor binds helper version and supports editable file imports", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Import workspace", slug: "import-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Import project", slug: "import-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Imported route", slug: "imported" }, headers);
	const created = await page.request.post("/api/v1/shared-code", { headers, data: { scope: { type: "project", id: project.id }, name: "Messages", source: 'export function message(){return "from shared helper";}\nexport function unused(){return "not imported";}' } });
	expect(created.status()).toBe(200);
	const helper = await created.json();
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=code");
	await expect(page.getByRole("link", { name: "Helper imports", exact: true })).toHaveCount(0);
	await addFlowStep(page, "Script file");
	const code = page.getByRole("textbox", { name: "Ingress code", exact: true });
	await page.getByRole("button", { name: "Import helper", exact: true }).click();
	const picker = page.getByRole("dialog", { name: "Import helper", exact: true });
	await picker.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(picker).not.toBeVisible();
	await expect(page.locator(".monaco-editor .view-lines").first()).not.toContainText("@shared/Messages");
	await page.getByRole("button", { name: "Import helper", exact: true }).click();
	await picker.getByRole("button", { name: /Helper revision/ }).click();
	await page.getByRole("option", { name: /Messages/ }).click();
	await picker.getByRole("button", { name: /Helper exports/ }).click();
	await page.getByRole("option", { name: "unused", exact: true }).click();
	await page.keyboard.press("Escape");
	await picker.getByRole("button", { name: "Insert import", exact: true }).click();
	await expect(picker).not.toBeVisible();
	await expect(page.locator(".monaco-editor .view-lines").first()).toContainText('import { message } from "@shared/Messages"');

	await code.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.keyboard.insertText('import { message } from "@shared/');
	await page.keyboard.press("ControlOrMeta+Space");
	await expect(
		page
			.getByRole("listbox", { name: "Suggest" })
			.getByRole("option", { name: /@shared\/Messages/ })
			.first(),
	).toBeVisible();
	await page.keyboard.press("Escape");
	await code.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.keyboard.insertText('import {  } from "@shared/Messages";');
	await page.keyboard.press("ControlOrMeta+Home");
	for (let index = 0; index < 9; index++) await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ControlOrMeta+Space");
	await expect(
		page
			.getByRole("listbox", { name: "Suggest" })
			.getByRole("option", { name: /^message\b/ })
			.first(),
	).toBeVisible();
	await page.keyboard.press("Escape");
	await code.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.keyboard.insertText('import { message } from "@shared/Messages";\nexport async function POST(ctx: IngressContext): Promise<IngressDecision> { return ctx.respondOnly({status:200,body:message()}); }\nexport async function GET(ctx: IngressContext): Promise<IngressDecision> { return ctx.respondOnly({status:200,body:"ready"}); }');
	await page.getByRole("link", { name: "Review and publish", exact: true }).click();
	await page.getByRole("button", { name: "Publish as v2…", exact: true }).click();
	await page.getByRole("alertdialog", { name: "Publish v2?", exact: true }).getByRole("button", { name: "Publish v2", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "Published v2", exact: true })).toBeVisible({ timeout: 20000 });
	const endpoint = await (await page.request.get("/api/v1/endpoints/" + route.id)).json();
	const response = await page.request.post(endpoint.ingressUrl, { data: "fixture" });
	expect(response.status()).toBe(200);
	expect(await response.text()).toBe("from shared helper");
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/ingress")).json()).shared_bindings.Messages).toBe(helper.id);
	await page.getByRole("complementary", { name: "Dashboard navigation sidebar", exact: true }).getByRole("link", { name: "Playground", exact: true }).click();
	await chooseOption(page.getByRole("button", { name: new RegExp("HTTP method") }), "GET");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await expect(page.getByText("200 OK", { exact: true })).toBeVisible();
	await expect(page.getByText("ready", { exact: true })).toBeVisible();
});

test("U293 project navigation opens scoped code management", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Navigation workspace", slug: "navigation-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Navigation project", slug: "navigation-project" } })).json();
	await page.goto("/projects/" + project.id);
	await page.getByRole("complementary", { name: "Dashboard navigation sidebar", exact: true }).getByRole("link", { name: "Shared code", exact: true }).click();
	await expect(page).toHaveURL(new RegExp("/code/project/" + project.id + "$"));
	await expect(page.getByRole("heading", { name: "Shared code", exact: true })).toBeVisible();
});

test("U296 project member navigation uses project scope", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Member workspace", slug: "member-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Member project", slug: "member-project" } })).json();
	await page.goto("/projects/" + project.id);
	await page.getByRole("complementary", { name: "Dashboard navigation sidebar", exact: true }).getByRole("link", { name: "Members", exact: true }).click();
	await expect(page).toHaveURL(new RegExp("/projects/" + project.id + "/members$"));
	await expect(page.getByRole("heading", { name: "Members", exact: true }), "Project member page must exist").toBeVisible();
	await expect(page.getByRole("rowheader", { name: /Browser owner/ })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Instance members", exact: true })).toHaveCount(0);
	await page.getByRole("navigation", { name: "Breadcrumbs", exact: true }).locator(`a[href="/projects/${project.id}"]`).click();
	await expect(page.getByRole("heading", { name: "Member project", exact: true })).toBeVisible();
});

test("U299 action feedback appears in toasts instead of inline boxes", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Toast workspace", slug: "toast-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Toast project", slug: "toast-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Toast route", slug: "toast-route" }, headers);
	await page.goto("/projects/" + project.id + "/routes/" + route.id);
	await page.getByRole("button", { name: "Pause delivery", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "Delivery paused", exact: true }), "Completed delivery commands use a toast").toBeVisible();
	await expect(page.locator("main").getByRole("status", { name: "Delivery paused" })).toHaveCount(0);
	// The header and the paused notice both offer Resume; the notice's button resumes too.
	await expect(page.getByRole("button", { name: "Resume delivery", exact: true })).toHaveCount(2);
	await page.getByRole("button", { name: "Resume delivery", exact: true }).last().click();
	await expect(page.getByRole("alertdialog", { name: "Delivery resumed", exact: true })).toHaveCount(1);
});

test("U300 route editor tests unsaved ingress with synthetic fixture", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Test workspace", slug: "test-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Test project", slug: "test-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Test route", slug: "test-route" }, headers);
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=flow");
	await addFlowStep(page, "Script file");
	const code = page.getByRole("textbox", { name: "Ingress code", exact: true });
	await code.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.keyboard.insertText('export async function PATCH(ctx: IngressContext): Promise<IngressDecision> { ctx.log.info("Fixture processed"); ctx.log.warn("Review warning"); return ctx.respondOnly({status:200,body:"synthetic:"+new TextDecoder().decode(ctx.request.body)+":"+ctx.request.headers["x-review"]+":"+(ctx.secrets.MODE === "synthetic" ? "configured" : "missing")}); }');
	await page.getByRole("link", { name: "Flow test", exact: true }).click();
	await chooseOption(page.getByRole("button", { name: /Method$/ }), "PATCH");
	await chooseOption(page.getByRole("button", { name: new RegExp("Body format") }), "plaintext");
	for (const [tab, label, value] of [
		["Body", "Body", "hello"],
		["Headers", "Headers", '{"x-review":"review"}'],
		["Secrets", "Synthetic secrets", '{"MODE":"synthetic"}'],
	]) {
		await page.getByRole("tab", { name: tab, exact: true }).click();
		const editor = page.getByRole("textbox", { name: label, exact: true });
		await editor.focus();
		await page.keyboard.press("ControlOrMeta+A");
		await page.evaluate((text) => navigator.clipboard.writeText(text), value);
		await page.keyboard.press("ControlOrMeta+V");
	}

	await chooseOption(page.getByRole("button", { name: new RegExp("Ingress decision") }), "respondOnly");
	await page.getByRole("combobox", { name: "HTTP status", exact: true }).fill("200");
	await page.getByLabel("Response body contains", { exact: true }).fill("synthetic:hello");
	await page.getByRole("button", { name: "Run test", exact: true }).click();
	await expect(page.getByLabel("Synthetic test result", { exact: true })).toContainText("synthetic:hello:review:configured", { timeout: 20000 });
	await expect(page.getByLabel("Synthetic test result", { exact: true })).toContainText("Passed · 3 of 3 checks");
	await expect(page.locator('[data-slot="toast"]').filter({ hasText: "Synthetic test completed" })).toHaveCount(0);
	await chooseOption(page.getByRole("button", { name: new RegExp("Log level") }), "warn");
	await expect(page.getByLabel("Synthetic test result", { exact: true })).toContainText("Review warning");
	await expect(page.getByLabel("Synthetic test result", { exact: true })).not.toContainText("Fixture processed");
	await page.getByRole("textbox", { name: "Search execution logs", exact: true }).fill("not-a-matching-message");
	await expect(page.getByText("No logs match these filters.", { exact: true })).toBeVisible();
	await page.getByRole("textbox", { name: "Search execution logs", exact: true }).clear();
	await chooseOption(page.getByRole("button", { name: /Script$/ }), "processing");
	await page.getByRole("button", { name: "Run test", exact: true }).click();
	await expect(page.getByLabel("Synthetic test result", { exact: true })).toContainText("complete", { timeout: 20000 });
	const saved = await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/ingress")).json();
	expect(saved.version).toBe(1);
	expect(saved.body).not.toContain("synthetic:");
	const events = await (await page.request.get("/api/v1/projects/" + project.id + "/events")).json();
	expect(events.items).toHaveLength(0);

	const beforeUnload = page.waitForEvent("dialog");
	const cancelledReload = page.reload({ timeout: 3000 }).then(
		() => null,
		(error: Error) => error,
	);
	const prompt = await beforeUnload;
	expect(prompt.type()).toBe("beforeunload");
	await prompt.dismiss();
	await cancelledReload;
	await expect(page).toHaveURL(new RegExp("/projects/" + project.id + "/routes/" + route.id));
	await page.getByRole("button", { name: "Search or jump to", exact: true }).click();
	const search = page.getByRole("dialog", { name: "Search pages and resources", exact: true });
	await search.getByRole("searchbox", { name: "Search pages and resources", exact: true }).fill("Test project");
	await search.getByRole("menuitem").filter({ hasText: "Project · Test workspace" }).click();
	await expect(page.getByRole("heading", { name: "Discard unsaved changes?", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Keep editing", exact: true }).click();
	await expect(page).toHaveURL(new RegExp("/projects/" + project.id + "/routes/" + route.id));
	await page.getByRole("navigation", { name: "Breadcrumbs", exact: true }).locator(`a[href="/projects/${project.id}"]`).click();
	await expect(page.getByRole("heading", { name: "Discard unsaved changes?", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Keep editing", exact: true }).click();
	await page.getByRole("navigation", { name: "Breadcrumbs", exact: true }).locator(`a[href="/projects/${project.id}"]`).click();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("heading", { name: "Discard unsaved changes?", exact: true })).toHaveCount(0);
	await page.getByRole("navigation", { name: "Breadcrumbs", exact: true }).locator(`a[href="/projects/${project.id}"]`).click();
	await page.getByRole("button", { name: "Discard changes", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Test project", exact: true })).toBeVisible();
	const unchangedDraft = await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/ingress")).json();
	expect(unchangedDraft).toEqual(saved);
});

test("U301 code creation follows workspace and project page scope", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Scope workspace", slug: "scope-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Scope project", slug: "scope-project" } })).json();
	await page.goto("/code/project/" + project.id);
	await expect(page.getByLabel("Code scope", { exact: true })).toHaveCount(0);
	await expect(page.getByRole("navigation", { name: "Breadcrumbs", exact: true }).getByRole("link", { name: "Scope project", exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "No shared code in Scope project", exact: true })).toBeVisible();
	await page.goto("/code/workspace/" + workspace.id);
	await expect(page.getByRole("heading", { name: "No shared code in Scope workspace", exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: /^New helper/ })).toBeVisible();
	await expect(page.getByLabel("Code scope", { exact: true })).toHaveCount(0);
	await page.goto("/code/project/" + project.id);
	await expect(page.getByRole("button", { name: /^New helper/ })).toBeVisible();
});

test("U302 repeated saves retain a clear saved state without redundant toasts", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Repeat workspace", slug: "repeat-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Repeat project", slug: "repeat-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Repeat route", slug: "repeat-route" }, headers);
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=flow");
	await page.getByRole("button", { name: "Save flow", exact: true }).click();
	await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
	await expect(page.getByText(/not published$/)).toHaveCount(0);
	await page.getByRole("button", { name: "Save flow", exact: true }).click();
	await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
	await expect(page.getByText(/not published$/)).toHaveCount(0);
	await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("a flow save conflict keeps edits and the next save uses the latest version", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Conflict workspace", slug: "conflict-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Conflict project", slug: "conflict-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Conflict route", slug: "conflict-route" }, headers);
	let conflicts = 1;
	await page.route("**/api/v1/endpoints/" + route.id + "/flow", async (request) => {
		if (request.request().method() === "PUT" && conflicts-- > 0) await request.fulfill({ status: 409, json: { error: { code: "version_conflict", message: "Synthetic concurrent edit", correlationId: "fixture" } } });
		else await request.continue();
	});
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=flow");
	await addFlowStep(page, "Script file");
	const code = page.getByRole("textbox", { name: "Ingress code", exact: true });
	await code.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.keyboard.insertText('export async function POST(ctx: IngressContext): Promise<IngressDecision> { return ctx.respondOnly({status:200,body:"kept edit"}); }');
	await page.getByRole("button", { name: "Save flow", exact: true }).click();
	const toast = page.getByRole("alertdialog", { name: "Couldn't save the flow", exact: true });
	await expect(toast).toContainText("Synthetic concurrent edit");
	await expect(toast.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
	await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
	await closeToasts(page);
	await page.getByRole("button", { name: "Save flow", exact: true }).click();
	await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
	const saved = await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/ingress")).json();
	expect(saved.body).toContain("kept edit");
});

test("publishing reports success when the history refresh fails afterwards", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Publish workspace", slug: "publish-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Publish project", slug: "publish-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Publish route", slug: "publish-route" }, headers);
	expect((await page.request.patch("/api/v1/endpoints/" + route.id + "/drafts/ingress", { headers: { ...headers, "if-match": JSON.stringify("1") }, data: { body: "export async function POST(ctx: IngressContext): Promise<IngressDecision> { return ctx.respondOnly({ status: 200, body: 'ok' }); }" } })).status()).toBe(200);
	let failHistory = false;
	await page.route("**/api/v1/endpoints/" + route.id + "/publications", async (request) => {
		if (request.request().method() === "GET" && failHistory) await request.fulfill({ status: 500, json: { error: { code: "unavailable", message: "Synthetic history outage", correlationId: "fixture" } } });
		else await request.continue();
	});
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=code");
	await page.getByRole("link", { name: "Review and publish", exact: true }).click();
	failHistory = true;
	await page.getByRole("button", { name: "Publish as v2…", exact: true }).click();
	await page.getByRole("alertdialog", { name: "Publish v2?", exact: true }).getByRole("button", { name: "Publish v2", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: /^Published/ })).toBeVisible({ timeout: 20000 });
	await expect(page.getByRole("alertdialog", { name: "Couldn't publish", exact: true })).toHaveCount(0);
});

test("U131 inherited middleware shows provenance and copies a local override", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Policy workspace", slug: "policy-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Policy project", slug: "policy-project" } })).json();
	const parentResponse = await page.request.post("/api/v1/middleware", {
		headers,
		data: {
			scope: { type: "workspace", id: workspace.id },
			stage: "processing",
			name: "Parent policy",
			body: "return ctx.continue({event:{metadata:{parent:true}}});",
			position: 0,
			failurePolicy: "required",
			overridePolicy: "allowed",
		},
	});
	expect(parentResponse.status()).toBe(200);
	const parent = await parentResponse.json();
	const locked = await page.request.post("/api/v1/middleware", {
		headers,
		data: {
			scope: { type: "workspace", id: workspace.id },
			stage: "processing",
			name: "Locked policy",
			body: "return ctx.continue();",
			position: 1,
			failurePolicy: "required",
			overridePolicy: "forbidden",
		},
	});
	expect(locked.status()).toBe(200);
	await page.goto("/code/project/" + project.id);
	const processingFiles = page.getByRole("region", { name: "Processing middleware", exact: true });
	const inherited = processingFiles.getByRole("button", { name: /Parent policy/ });
	await expect(inherited, "Inherited scope must be visible").toContainText("Policy workspace");
	await expect(inherited.getByLabel("Inherited", { exact: true })).toBeVisible();
	await processingFiles.getByRole("button", { name: /Locked policy/ }).click();
	await expect(page.getByRole("heading", { name: "Locked policy", exact: true })).toBeVisible();
	// The header chip and the settings panel both say so.
	await expect(page.getByText("Read-only", { exact: true }).first()).toBeVisible();
	// A tooltip trigger wraps the disabled button to explain why.
	await expect(page.locator('button[data-slot="button"]', { hasText: "Fork to edit" })).toBeDisabled();
	await inherited.click();
	await expect(page.getByRole("heading", { name: "Parent policy", exact: true })).toBeVisible();
	await expect(page.getByLabel("Middleware name", { exact: true })).toHaveCount(0);
	await page.locator('button[data-slot="button"]', { hasText: "Fork to edit" }).click();
	await page.getByLabel("Middleware name", { exact: true }).fill("Local policy");
	await page.getByRole("button", { name: "Save copy", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Local policy", exact: true })).toBeVisible({ timeout: 20000 });
	await expect(page.getByText("Saved", { exact: true })).toBeVisible();
	const bindings = await (await page.request.get("/api/v1/middleware?scopeType=project&scopeId=" + project.id)).json();
	const local = bindings.find((binding: any) => binding.name === "Local policy");
	expect(local.scope.id).toBe(project.id);
	expect(local.originBindingId).toBe(parent.id);
	const unchanged = await (await page.request.get("/api/v1/middleware/" + parent.id)).json();
	expect(unchanged.version).toBe(1);
	expect(unchanged.body).toContain("parent:true");
});

test("U305 project dashboard configures explicit route failure notifications", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Rules workspace", slug: "rules-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Rules project", slug: "rules-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Stripe route", slug: "stripe" }, headers);
	await page.goto("/projects/" + project.id);
	await expect(page.getByRole("link", { name: "Notification rules", exact: true }), "Project notification configuration must be discoverable").toBeVisible();
	await page.getByRole("button", { name: "Inbox", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Dismiss notification Scripts run under gVisor (runsc) containment", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "Inbox", exact: true }).getByText("No active notifications.", { exact: true })).toBeVisible();
	await page.keyboard.press("Escape");
	await page.getByRole("link", { name: "Notification rules", exact: true }).click();
	const table = page.getByRole("grid", { name: "Notification rules", exact: true });
	await expect(table.getByText("5 operations fail within 15 minutes", { exact: true }), "A new project starts with one rule").toBeVisible();
	await expect(page.getByRole("heading", { name: "Recommended rule", exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "New rule", exact: true }).click();
	const ruleDialog = page.getByRole("dialog", { name: "New notification rule", exact: true });
	const enabled = ruleDialog.getByRole("switch", { name: "Active", exact: true });
	await expect(enabled).toBeChecked();
	await chooseOption(ruleDialog.getByRole("button", { name: /Route/ }), route.id);
	await ruleDialog.getByRole("textbox", { name: "Failed operations", exact: true }).fill("3");
	await chooseOption(ruleDialog.getByRole("button", { name: /Time window/ }), "600");
	await chooseOption(ruleDialog.getByRole("button", { name: /Repeat at most every/ }), "900");
	await ruleDialog.getByRole("radio", { name: "Error", exact: true }).click();
	await chooseOption(ruleDialog.getByRole("button", { name: /Resolve/ }), "manual");
	await ruleDialog.getByRole("button", { name: "Create rule", exact: true }).click();
	await expect(ruleDialog).toHaveCount(0);

	const createdRule = async () => {
		const rules = await (await page.request.get("/api/v1/projects/" + project.id + "/notification-rules")).json();
		expect(rules).toHaveLength(2);

		return rules.find((item: { endpointId: string | null }) => item.endpointId === route.id);
	};

	let rule = await createdRule();
	expect(rule.count).toBe(3);
	expect(rule.windowSeconds).toBe(600);
	expect(rule.cooldownSeconds).toBe(900);
	expect(rule.severity).toBe("critical");
	expect(rule.recoveryPolicy).toBe("manual");
	expect(rule.enabled).toBe(true);

	const editRule = async () => {
		await table.getByRole("button", { name: /^Actions for 3 operations/ }).click();
		await page.getByRole("menuitem", { name: "Edit rule", exact: true }).click();
	};

	const editDialog = page.getByRole("dialog", { name: "Edit notification rule", exact: true });
	await editRule();
	await expect(editDialog.getByRole("textbox", { name: "Failed operations", exact: true })).toHaveValue("3");
	await expect(editDialog.getByRole("radio", { name: "Error", exact: true })).toBeChecked();
	await editDialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await editRule();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await editRule();
	await editDialog.getByText("Active", { exact: true }).click();
	await expect(editDialog.getByRole("switch", { name: "Active", exact: true })).not.toBeChecked();
	await editDialog.getByRole("button", { name: "Save rule", exact: true }).click();
	await expect(editDialog).toHaveCount(0);
	rule = await createdRule();
	expect(rule.enabled).toBe(false);
	expect(rule.version).toBe(2);
});

test("U307 route editor pauses and resumes delivery with versioned commands", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Pause workspace", slug: "pause-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Pause project", slug: "pause-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Pause route", slug: "pause-route" }, headers);
	await page.goto("/projects/" + project.id + "/routes/" + route.id);
	await expect(page.getByRole("button", { name: "Pause delivery", exact: true }), "Delivery controls must be available").toBeVisible();
	await page.getByRole("button", { name: "Pause delivery", exact: true }).click();
	await expect(page.getByLabel("Delivery state", { exact: true })).toContainText("Delivery paused · requests are still received");
	await expect(page.getByRole("alertdialog", { name: "Delivery paused", exact: true })).toBeVisible();
	let stored = await (await page.request.get("/api/v1/endpoints/" + route.id)).json();
	expect(stored.paused).toBe(true);
	expect(stored.version).toBe(route.config_version + 1);
	// The header button; the paused notice below repeats it.
	await page.getByRole("button", { name: "Resume delivery", exact: true }).first().click();
	await expect(page.getByLabel("Delivery state", { exact: true })).not.toContainText("Delivery paused");
	await expect(page.getByRole("alertdialog", { name: "Delivery resumed", exact: true })).toBeVisible();
	stored = await (await page.request.get("/api/v1/endpoints/" + route.id)).json();
	expect(stored.paused).toBe(false);
	expect(stored.version).toBe(route.config_version + 2);
});

test("account registers a passkey, signs in with it and removes it", async ({ page, context }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const client = await context.newCDPSession(page);
	await client.send("WebAuthn.enable");
	await client.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			transport: "internal",
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	await page.goto("/account");
	await page.getByRole("button", { name: "Add passkey", exact: true }).click();
	const addPasskey = page.getByRole("dialog", { name: "Add passkey", exact: true });
	await addPasskey.getByLabel("Passkey name").fill("Review device");
	await addPasskey.getByRole("button", { name: "Add passkey", exact: true }).click();
	await expect(addPasskey).toHaveCount(0);
	await expect(page.getByRole("list", { name: "Your passkeys" })).toContainText("Review device");
	await page.getByRole("button", { name: "Account menu" }).click();
	await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
	await expect(page).toHaveURL(/\/login$/);
	// The virtual authenticator answers the email field's passkey autofill at once, so sign-in can finish before the button is pressed.
	await page
		.getByRole("button", { name: "Sign in with a passkey", exact: true })
		.click({ timeout: 3000 })
		.catch(() => undefined);
	await expect(page).toHaveURL(/\/$/);
	await page.goto("/account");
	await page.getByRole("button", { name: "Actions for Review device", exact: true }).click();
	await page.getByRole("menuitem", { name: "Remove passkey", exact: true }).click();
	const removePasskey = page.getByRole("alertdialog", { name: "Remove Review device?", exact: true });
	await removePasskey.getByRole("button", { name: "Remove passkey", exact: true }).click();
	await expect(removePasskey).toHaveCount(0);
	await expect(page.getByText("No passkeys registered yet.", { exact: true })).toBeVisible();
});

test("project invitations remain pending until the recipient signs in and accepts", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Invitation workspace", slug: "invitation-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Invited project", slug: "invited-project" } })).json();
	await page.goto("/projects/" + project.id + "/members");
	await page.getByRole("button", { name: "Invite member", exact: true }).click();
	const inviteDialog = page.getByRole("dialog", { name: "Invite to Invited project", exact: true });
	await inviteDialog.getByLabel("Email address").fill("invited-reviewer@example.test");
	await inviteDialog.getByRole("button", { name: "Send invitation", exact: true }).click();
	await expect(inviteDialog).toHaveCount(0);
	await page.getByRole("tab", { name: /^Invited/ }).click();
	await expect(page.getByRole("grid", { name: "Pending invitations" })).toContainText("invited-reviewer@example.test");
	let invitationUrl = "";
	await expect
		.poll(async () => {
			const rows = await (await page.request.get(process.env.PAB_TEST_MAIL_URL + "/api/v1/messages")).json();
			for (const item of rows.messages) {
				// The subject names who invited and to which place.
				if (!/\binvited (you )?to Invited project on Payload Bay$/.test(item.Subject)) continue;
				const message = await (await page.request.get(process.env.PAB_TEST_MAIL_URL + "/api/v1/message/" + item.ID)).json();
				invitationUrl = message.Text.match(/https?:\/\/[^\s]+\/invitations\/[A-Za-z0-9_-]+/)?.[0] ?? "";
			}

			return Boolean(invitationUrl);
		})
		.toBe(true);
	await page.goto(invitationUrl);
	await expect(page.getByText("This invitation is for invited-reviewer@example.test", { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Accept and open Invited project", exact: true })).toHaveCount(0);
	const { selectVerificationMail } = await import("../helpers/mail-selection.ts");
	const mailBefore = new Set<string>(((await (await page.request.get(process.env.PAB_TEST_MAIL_URL + "/api/v1/messages")).json()).messages as { ID: string }[]).map((message) => message.ID));
	await page.getByRole("button", { name: "Switch to invited-reviewer@example.test", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Check your email", exact: true })).toBeVisible();
	await expect(page.getByText("invited-reviewer@example.test", { exact: true })).toBeVisible();
	// The emailed code signs in on the invitation page itself, which then offers to accept without another visit.
	let codeMail = "";
	await expect
		.poll(async () => {
			codeMail = selectVerificationMail((await (await page.request.get(process.env.PAB_TEST_MAIL_URL + "/api/v1/messages")).json()).messages, "invited-reviewer@example.test", mailBefore)?.ID ?? "";

			return codeMail;
		})
		.not.toBe("");
	const otp = (await (await page.request.get(process.env.PAB_TEST_MAIL_URL + "/api/v1/message/" + codeMail)).json()).Text.match(/\b\d{6}\b/)?.[0];
	expect(otp).toBeTruthy();
	await page.getByLabel("Sign-in code").fill(otp!);
	await page.getByRole("button", { name: "Accept and open Invited project", exact: true }).click();
	await expect(page).toHaveURL(new RegExp("/projects/" + project.id + "$"));
	const invited = await (await page.request.get("/api/v1/me")).json();
	expect(invited.permissions).toEqual([]);
	const visible = await (await page.request.get("/api/v1/projects")).json();
	expect(visible.map((item: { id: string }) => item.id)).toEqual([project.id]);
});

test("workspace notification rules and personal email preferences use separate controls", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers: commandHeaders(), data: { parentId: await browserOrganization(page), name: "Alert workspace", slug: "alert-workspace" } })).json();
	await page.goto("/workspaces/" + workspace.id + "/notifications");
	await page.getByRole("button", { name: "New rule", exact: true }).click();
	const ruleDialog = page.getByRole("dialog", { name: "New notification rule", exact: true });
	await expect(ruleDialog.getByRole("button", { name: /Route/ })).toHaveCount(0);
	await expect(ruleDialog.getByRole("switch", { name: "Active", exact: true })).toBeChecked();
	await ruleDialog.getByText("Email", { exact: true }).click();
	await expect(ruleDialog.getByRole("checkbox", { name: /^Email/ })).not.toBeChecked();
	await ruleDialog.getByRole("button", { name: "Create rule", exact: true }).click();
	await expect(ruleDialog).toHaveCount(0);
	const rules = await (await page.request.get("/api/v1/workspaces/" + workspace.id + "/notification-rules")).json();
	expect(rules).toHaveLength(1);
	expect(rules[0].workspaceId).toBe(workspace.id);
	expect(rules[0].projectId).toBeNull();
	const project = await (await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId: workspace.id, name: "Alert project", slug: "alert-project" } })).json();
	const projectRule = await page.request.post("/api/v1/projects/" + project.id + "/notification-rules", { headers: commandHeaders(), data: { count: 2, windowSeconds: 120, enabled: true } });
	expect(projectRule.status()).toBe(200);
	const { id: projectRuleId } = await projectRule.json();
	const channelResponse = await page.request.post("/api/v1/notification-channels", { headers: commandHeaders(), data: { name: "Custom email alerts", kind: "email", source: "export default async function notify(ctx: NotificationContext) { return ctx.email(ctx.message); }" } });
	expect(channelResponse.status()).toBe(200);
	const channel = await channelResponse.json();
	await page.goto("/account/notifications");
	const email = page.getByRole("switch", { name: "Email for Alert workspace: 1 operation fails within 5 minutes", exact: true });
	await expect(email).not.toBeChecked();
	await page.locator("label").filter({ has: email }).click();
	await expect(email).toBeChecked();
	const preferences = await (await page.request.get("/api/v1/workspaces/" + workspace.id + "/notification-subscriptions")).json();
	expect(preferences[0].smtpEnabled).toBe(true);
	const custom = page.getByRole("switch", { name: "Custom email alerts for Alert project: 2 operations fail within 2 minutes", exact: true });
	await expect(custom).not.toBeChecked();
	await page.locator("label").filter({ has: custom }).click();
	await expect(custom).toBeChecked();

	const projectPreference = async () => {
		const preferences = await (await page.request.get("/api/v1/projects/" + project.id + "/notification-subscriptions")).json();

		return preferences.find((item: { id: string }) => item.id === projectRuleId);
	};

	const subscribed = await projectPreference();
	expect(subscribed.channels).toContain(channel.id);
	expect(subscribed.channelVersions[channel.id]).toBe(1);
	await page.reload();
	await expect(custom).toBeChecked();
	await page.locator("label").filter({ has: custom }).click();
	await expect(custom).not.toBeChecked();
	expect((await projectPreference()).channels).not.toContain(channel.id);
});

test("overview and mobile hierarchy preserve context while search opens resources", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const organizationId = await browserOrganization(page);
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: organizationId, name: "Design workspace", slug: "design-workspace" } })).json();
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Design project", slug: "design-project" } })).json();
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/");
	await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
	const chart = page.getByRole("img", { name: /24-hour traffic/ });
	await expect(chart).toBeVisible();
	await expect(page.getByText("Traffic per hour", { exact: true })).toBeVisible();
	await page.setViewportSize({ width: 320, height: 740 });
	const tick = chart.locator(".recharts-cartesian-axis-tick-value").first();
	await expect(tick).toBeVisible();
	await expect(tick).toHaveCSS("font-size", "10px");
	expect((await tick.boundingBox())!.height).toBeGreaterThanOrEqual(10);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
	const searchButton = page.getByRole("button", { name: "Search or jump to", exact: true });
	await searchButton.click();
	await expect(page.getByRole("dialog", { name: "Search pages and resources" })).toBeVisible();
	await page.keyboard.press("Escape");
	await page.setViewportSize({ width: 390, height: 844 });
	await page.screenshot({ path: test.info().outputPath("overview-mobile.png"), fullPage: true });
	const toggleBeforeScroll = await page.getByRole("button", { name: "Toggle navigation" }).boundingBox();
	await page.evaluate(() => window.scrollTo(0, 350));
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
	expect((await page.getByRole("button", { name: "Toggle navigation" }).boundingBox())!.y).toBeCloseTo(toggleBeforeScroll!.y, 0);

	await page.getByRole("button", { name: "Toggle navigation" }).click();
	const drawer = page.getByRole("dialog", { name: "Dashboard navigation", exact: true });
	await expect(drawer).toBeVisible();
	const globalRows = drawer.getByRole("navigation", { name: "Organization navigation", exact: true }).getByRole("link");
	await expect(globalRows.nth(0)).toContainText("Overview");
	await expect(globalRows.nth(1)).toContainText("Projects");
	await expect(globalRows.nth(2)).toContainText("Workspaces");
	await expect(globalRows.nth(3)).toContainText("Events");
	await expect(drawer.getByRole("region", { name: "Access", exact: true }).getByRole("link", { name: "Members", exact: true })).toBeVisible();
	await expect(drawer.getByRole("button", { name: "Search or jump to", exact: true })).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(drawer).toHaveCount(0);
	await searchButton.click();
	const command = page.getByRole("dialog", { name: "Search pages and resources" });
	await expect(command).toBeVisible();
	const query = command.getByRole("searchbox", { name: "Search pages and resources", exact: true });
	await query.fill("not a real resource");
	await command.getByRole("button", { name: "Clear search", exact: true }).click();
	await expect(query).toHaveValue("");
	await query.fill("Design project");
	await command.getByRole("menuitem").filter({ hasText: "Project · Design workspace" }).click();
	await expect(page).toHaveURL(new RegExp("/projects/" + project.id + "$"));
	const breadcrumbs = page.getByRole("navigation", { name: "Breadcrumbs", exact: true });
	await expect(breadcrumbs).toContainText("Design project");
	const breadcrumbBounds = (await breadcrumbs.boundingBox())!;
	const currentCrumbBounds = (await breadcrumbs.getByText("Design project", { exact: true }).boundingBox())!;
	expect(currentCrumbBounds.x + currentCrumbBounds.width).toBeLessThanOrEqual(breadcrumbBounds.x + breadcrumbBounds.width);
	expect(currentCrumbBounds.height).toBeLessThanOrEqual(24);
	await expect(page.getByRole("navigation", { name: "Parent scopes", exact: true }).getByRole("link", { name: "Design workspace", exact: true })).toBeVisible();
	await page.screenshot({ path: test.info().outputPath("project-mobile.png"), fullPage: true, animations: "disabled" });
	await page.getByRole("button", { name: "Toggle navigation" }).click();
	await expect(drawer.getByRole("navigation", { name: "Organization navigation", exact: true })).toHaveCount(0);
	await expect(drawer.getByRole("link", { name: "Members", exact: true })).toBeVisible();
	await page.setViewportSize({ width: 390, height: 460 });
	await expect.poll(async () => (await drawer.boundingBox())!.height).toBeLessThanOrEqual(460);
	await page.setViewportSize({ width: 390, height: 844 });
	await expect.poll(async () => (await drawer.boundingBox())!.height).toBeGreaterThan(700);
	await page.screenshot({ path: test.info().outputPath("project-navigation-mobile.png") });

	await expect(drawer.getByRole("link", { name: "Notification rules", exact: true })).toBeVisible();
	await drawer.getByRole("link", { name: "Up to Design workspace", exact: true }).click();
	await expect(page).toHaveURL(new RegExp("/workspaces/" + workspace.id + "$"));
	await expect(drawer).toHaveCount(0);
	await page.getByRole("button", { name: "Toggle navigation" }).click();
	await expect(drawer.getByRole("navigation", { name: "Workspace navigation", exact: true })).toBeVisible();
	await drawer.getByRole("link", { name: /^Up to / }).click();
	await expect(page).toHaveURL(new RegExp("/organizations/" + organizationId + "$"));
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(searchButton).toBeVisible();
	await page.screenshot({ path: test.info().outputPath("navigation-desktop.png"), animations: "disabled" });
	await searchButton.click();
	await expect(page.getByRole("dialog", { name: "Search pages and resources" })).toBeVisible();
	await page.keyboard.press("Escape");
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/workspaces");
	await page.getByRole("button", { name: "New workspace", exact: true }).click();
	const create = page.getByRole("dialog", { name: "New workspace", exact: true });
	await expect(create.getByRole("heading", { name: "New workspace" })).toBeVisible();
	const bounds = await create.boundingBox();
	expect(bounds!.x).toBeGreaterThanOrEqual(0);
	expect(bounds!.width).toBeLessThanOrEqual(390);
	await create.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(create).toHaveCount(0);
	await page.getByRole("button", { name: "Toggle navigation" }).click();
	await drawer.getByRole("button", { name: "Account menu" }).click();
	await expect(page.getByRole("menuitem", { name: "Instance members" })).toHaveCount(0);
	// Signing out loses nothing, so it is a plain item, not a danger one.
	await expect(page.getByRole("menuitem", { name: "Sign out" })).toHaveClass(/menu-item--default/);
});

test("instance notification modules remain forkable while enterprise customization is hidden", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/admin/notification-channels");
	await expect(page.getByRole("heading", { name: "Notification channels", exact: true })).toBeVisible();
	// The mobile list folds kind, version and origin into one line.
	await expect(page.getByText("Email · Built-in · Built-in template", { exact: true })).toBeVisible();
	await page
		.getByRole("button", { name: /^Actions for / })
		.first()
		.click();
	await page.getByRole("menuitem", { name: "View and fork" }).click();
	await expect(page.getByText("Built-in", { exact: true })).toBeVisible();
	await page.locator('button[data-slot="button"]', { hasText: "Fork to edit" }).click();
	await page.getByRole("tab", { name: "Settings", exact: true }).click();
	await page.getByLabel("Name", { exact: true }).fill("Review email module");
	await page.getByRole("tab", { name: "Preview", exact: true }).click();
	await expect(page.getByText("Loading code editor…", { exact: true })).toHaveCount(0, { timeout: 20000 });
	const moduleEditor = page.getByRole("textbox", { name: "Notification channel source", exact: true });
	await moduleEditor.focus();
	await page.keyboard.press("Control+Home");
	await page.keyboard.insertText("// Forked email module\n");
	await expect(page.locator(".monaco-editor .view-lines")).toContainText("Forked email module");
	await expect(page.getByText(/Cannot find name 'Notification/)).toHaveCount(0);
	await page.locator(".monaco-editor .view-lines").getByText("NotificationContext", { exact: true }).hover();
	const typeHover = page.locator(".monaco-hover:visible").last();
	await expect(typeHover).toContainText("NotificationContext");
	const hoverBounds = await typeHover.boundingBox();
	expect(hoverBounds).toBeTruthy();
	expect(hoverBounds!.x).toBeGreaterThanOrEqual(0);
	expect(hoverBounds!.y).toBeGreaterThanOrEqual(0);
	expect(hoverBounds!.x + hoverBounds!.width).toBeLessThanOrEqual(390);
	await page.screenshot({ path: test.info().outputPath("notification-type-hover-mobile.png") });
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: "Toggle navigation" }).click();
	const drawer = page.getByRole("dialog", { name: "Dashboard navigation", exact: true });
	await drawer.getByRole("link", { name: "Notification channels", exact: true }).click();
	const discard = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
	await expect(discard).toBeVisible();
	await discard.getByRole("button", { name: "Keep editing" }).click();
	await expect(discard).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(drawer).toHaveCount(0);
	await moduleEditor.focus();
	await page.keyboard.press("Control+End");
	await page.keyboard.insertText("\nunknownNotificationSymbol;\n");
	const invalidPreview = page.waitForResponse((response) => response.url().endsWith("/notification-channels/preview") && response.request().method() === "POST" && response.request().postDataJSON().source.includes("unknownNotificationSymbol"));
	await page.getByRole("button", { name: "Preview", exact: true }).click();
	expect((await invalidPreview).status()).toBe(422);
	await expect(page.getByRole("region", { name: "Code problems" })).toContainText("unknownNotificationSymbol");
	await expect(page.getByText(/Cannot find name 'unknownNotificationSymbol'/).first()).toBeVisible();
	await page.getByRole("button", { name: /Line [0-9]+: Cannot find name 'unknownNotificationSymbol'/ }).click();
	await expect(moduleEditor).toBeFocused();
	await page.screenshot({ path: test.info().outputPath("notification-compiler-problems-mobile.png") });
	await moduleEditor.focus();
	await page.keyboard.press("Control+End");
	const { builtinEmailSource } = await import("../../packages/contracts/src/notification-templates.ts");
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.evaluate((text) => navigator.clipboard.writeText(text), builtinEmailSource);
	await moduleEditor.focus();
	await expect(moduleEditor).toBeFocused();
	await page.keyboard.press("Control+a");
	await page.keyboard.press("Control+v");
	await expect(page.locator(".monaco-editor .view-lines")).not.toContainText("unknownNotificationSymbol");

	const previewResponse = page.waitForResponse((response) => response.url().endsWith("/notification-channels/preview") && response.request().method() === "POST" && !response.request().postDataJSON().source.includes("unknownNotificationSymbol"));
	await page.getByRole("button", { name: "Preview", exact: true }).click();
	const previewReply = await previewResponse;
	expect(await previewReply.json()).toMatchObject({ decision: { kind: "email" } });
	await expect(page.getByText("Preview of unsaved code · nothing sent", { exact: true })).toBeVisible();
	await expect(page.getByText("Would send · Email", { exact: true })).toBeVisible();
	await expect(page.frameLocator('iframe[title="Notification email preview"]').getByRole("heading", { name: "Delivery failure threshold reached" })).toBeVisible();
	await page.getByRole("button", { name: "Publish v1", exact: true }).click();
	await expect(page).toHaveURL(/\/admin\/notification-channels\/[0-9a-f-]{36}$/);
	await page.getByRole("tab", { name: "Settings", exact: true }).click();
	await expect(page.getByRole("button", { name: /Channel version/ })).toContainText("v1 · Active · Latest");
	await page.goto("/admin/installation");
	await expect(page.getByRole("link", { name: "Email settings", exact: true })).toHaveCount(0);
	await expect(page.getByRole("link", { name: "Instance customization", exact: true })).toHaveCount(0);
	const settings = await (await page.request.get("/api/v1/email-settings")).json();
	const rejected = await page.request.put("/api/v1/email-settings", { headers: { origin: new URL(page.url()).origin, "x-payloadbay-csrf": "1" }, data: { expectedVersion: settings.version, channelKey: "smtp", branding: { ...settings.branding, name: "Unauthorized white label" } } });
	expect(rejected.status()).toBe(403);
	expect(await rejected.json()).toMatchObject({ error: { code: "feature_unavailable" } });
	const hidden = await page.goto("/admin/email");
	expect(hidden?.status()).toBe(404);
	const channels = await (await page.request.get("/api/v1/notification-channels")).json();
	expect(channels.some((channel: { name: string }) => channel.name === "Review email module")).toBeTruthy();
});

test("project-only preview reviewers cannot navigate into workspace or instance administration", async ({ page }) => {
	const { database } = await import("../../packages/domain/src/db.ts");
	const { readServerConfig } = await import("../../packages/domain/src/config.ts");
	const { createAuth } = await import("../../packages/domain/src/auth-runtime.ts");
	const { seedPreviewDemo } = await import("../../packages/domain/src/preview-demo.ts");
	const { signInBrowser } = await import("../helpers/browser-auth.ts");
	const config = readServerConfig(process.env);
	const pool = database(config.databaseUrl);
	const identity = createAuth(pool, config);
	let projectId = "";
	let privateProjectId = "";
	try {
		await seedPreviewDemo(pool, config, identity, { IS_PREVIEW: "true", NODE_ENV: "development" });
		const projects = (await pool.query("SELECT id,slug FROM payloadbay.project")).rows;
		projectId = projects.find((project) => project.slug === "webhook-playground").id;
		privateProjectId = projects.find((project) => project.slug === "admin-only").id;
	} finally {
		await identity.close();
		await pool.end();
	}

	await page.setViewportSize({ width: 390, height: 844 });
	await signInBrowser(page, "project-admin@preview.payloadbay.test");
	await page.goto("/projects");
	await expect(page.getByRole("grid", { name: "Projects", exact: true }).getByRole("row").filter({ hasText: "Demo integrations" })).toBeVisible();
	await expect(page.getByRole("main").getByText("Admin-only example", { exact: true })).toHaveCount(0);
	await page.goto("/projects/" + projectId);
	await page.getByRole("button", { name: "Toggle navigation" }).click();
	const menu = page.getByRole("dialog", { name: "Dashboard navigation", exact: true });
	await expect(menu.getByRole("navigation", { name: "Project navigation", exact: true })).toBeVisible();
	await expect(menu.getByRole("link", { name: /^Up to .*workspace/i })).toHaveCount(0);
	await expect(menu.getByRole("link", { name: "Up to Instance", exact: true })).toHaveCount(0);
	await expect(menu.getByText("Instance members", { exact: true })).toHaveCount(0);
	await expect(menu.getByText("Notification channels", { exact: true })).toHaveCount(0);
	await expect(menu.getByText("Installation", { exact: true })).toHaveCount(0);
	await page.keyboard.press("Escape");
	expect((await page.request.get("/api/v1/projects/" + privateProjectId)).status()).toBe(403);
	expect((await page.request.get("/api/v1/email-settings")).status()).toBe(403);
	await signInBrowser(page, "project-viewer@preview.payloadbay.test");
	await page.goto("/projects/" + projectId);
	await expect(page.getByRole("heading", { name: "Demo integrations", exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "New route", exact: true })).toHaveCount(0);
	const projects = await (await page.request.get("/api/v1/projects")).json();
	expect(projects.map((project: { id: string }) => project.id)).toEqual([projectId]);
	expect((await page.request.post("/api/v1/projects/" + projectId + "/endpoints", { headers: { origin: new URL(page.url()).origin, "x-payloadbay-csrf": "1" }, data: { name: "Forbidden", slug: "forbidden", groupId: crypto.randomUUID() } })).status()).toBe(403);
});

test("FT06a organization context owns workspace creation", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.goto("/organizations");
	await expect(page.getByRole("heading", { name: "Organizations", exact: true })).toBeVisible();
	await page.getByRole("grid", { name: "Organizations", exact: true }).getByRole("row").filter({ hasText: "My organization" }).click();
	await expect(page.getByRole("heading", { name: "My organization", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "New workspace", exact: true }).click();
	const create = page.getByRole("dialog", { name: "New workspace", exact: true });
	await create.getByLabel("Name", { exact: true }).fill("Foundation team");
	await create.getByRole("button", { name: "Create workspace", exact: true }).click();
	await expect(page).toHaveURL(/\/workspaces\/[0-9a-f-]+$/);
	await expect(page.getByRole("heading", { name: "Foundation team", exact: true })).toBeVisible();
});

test("FT06c organization code and members retain their own scope", async ({ page }, testInfo) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const organizationId = await browserOrganization(page);
	await page.goto("/code/organization/" + organizationId);
	await expect(page.getByRole("heading", { name: "Shared code", exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "New", exact: true })).toBeVisible();
	// Inside the organization scope its breadcrumb leads to the organization's overview, titled with its name.
	const organization = ((await (await page.request.get("/api/v1/organizations")).json()) as { id: string; name: string }[]).find((item) => item.id === organizationId)!;
	await page
		.getByRole("navigation", { name: "Breadcrumbs", exact: true })
		.locator('a[href="/organizations/' + organizationId + '"]')
		.click();
	await expect(page).toHaveURL(new RegExp("/organizations/" + organizationId + "$"));
	await expect(page.getByRole("heading", { name: organization.name, exact: true, level: 1 })).toBeVisible();
	await page.goto("/organizations/" + organizationId + "/members");
	await expect(page.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
	for (const width of [390, 1440]) {
		await page.setViewportSize({ width, height: 900 });
		for (const [path, title] of [
			["/account", "Account settings"],
			["/code/organization/" + organizationId, "Shared code"],
			["/organizations/" + organizationId + "/members", "Members"],
			["/organizations/" + organizationId + "/security", "Security"],
			["/organizations/" + organizationId + "/usage", "Usage and limits"],
			["/organizations/" + organizationId + "/api-keys", "API keys"],
			["/organizations/" + organizationId + "/protection", "Request protection"],
		]) {
			await page.goto(path);
			const heading = page.getByRole("heading", { name: title, exact: true });
			await expect(heading).toBeVisible();
			const header = heading.locator("..");
			await expect(header.locator(":scope > :first-child")).toHaveText(title);
			// Security is a single settings row now; request protection keeps its icon-headed sections.
			if (title === "Request protection") {
				await expect(page.locator("[data-app-section]").first()).toBeVisible();
				for (const section of await page.locator("[data-app-section]").all()) {
					const sectionHeader = section.locator('[data-slot="app-section-header"]');
					await expect(sectionHeader.getByRole("heading", { level: 2 })).toBeVisible();
					await expect(sectionHeader.locator('[data-slot="app-section-icon"] > svg')).toHaveCSS("width", "20px");
					expect((await sectionHeader.locator('[data-slot="app-section-description"]').innerText()).trim().length).toBeGreaterThan(0);
					const aligned = await sectionHeader.evaluate((element) => {
						const icon = element.querySelector('[data-slot="app-section-icon"]')!.getBoundingClientRect();
						const heading = element.querySelector("h2")!.getBoundingClientRect();
						const description = element.querySelector('[data-slot="app-section-description"]')!.getBoundingClientRect();

						return icon.right < heading.x && Math.abs(icon.y - heading.y) < 2 && Math.abs(heading.x - description.x) < 1;
					});
					expect(aligned).toBe(true);
				}

				await page.screenshot({ path: testInfo.outputPath(`settings-${title.replaceAll(" ", "-")}-${width}.png`), fullPage: true });
			}

			if (title === "Shared code") await page.screenshot({ path: testInfo.outputPath(`organization-code-${width}.png`), fullPage: true });
			await expect(page.locator("main").getByRole("link", { name: /^Back to / })).toHaveCount(0);
			await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
		}
	}
});

test("FT11b organization usage shows local counts and unlimited self-host defaults", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const organizationId = await browserOrganization(page);
	await page.goto("/organizations/" + organizationId + "/usage");
	await expect(page.getByRole("heading", { name: "Usage and limits", exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Limits", exact: true })).toBeVisible();
	const to = new Date();
	const query = new URLSearchParams({ from: new Date(to.getTime() - 86400000).toISOString(), to: to.toISOString() });
	const usage = await (await page.request.get(`/api/v1/organizations/${organizationId}/usage?${query}`)).json();
	await expect(page.getByText("Incoming requests", { exact: true })).toBeVisible();
	await expect(page.getByText("Lifetime " + BigInt(usage.metrics["ingress.recorded"].lifetime).toLocaleString("en-US"), { exact: true }).first()).toBeVisible();
	await expect(page.getByText("Unlimited", { exact: true })).toHaveCount(3);
	await page.getByRole("tablist", { name: "Usage window" }).getByRole("tab", { name: "7 days" }).click();
	await expect(page.getByRole("tab", { name: "7 days" })).toHaveAttribute("aria-selected", "true");
	await expect(page.getByRole("heading", { name: "Limits", exact: true })).toBeVisible();
	const invalid = await page.request.get("/api/v1/organizations/" + organizationId + "/usage?from=invalid&to=invalid");
	expect(invalid.status()).toBe(400);
	const policy = await page.request.get("/api/v1/organizations/" + organizationId + "/policy");
	expect(policy.status()).toBe(200);
	expect((await policy.json()).limits).toEqual({ workspaces: null, projects: null, admission: null });
	const workspaces = await (await page.request.get("/api/v1/workspaces")).json();
	const workspace = workspaces.find((item: { organization_id: string }) => item.organization_id === organizationId);
	const created = await page.request.post("/api/v1/projects", { headers: { origin: new URL(page.url()).origin, "x-payloadbay-csrf": "1" }, data: { parentId: workspace.id, name: "API contract", slug: "api-contract" } });
	expect(created.status()).toBe(200);
	const project = await created.json();
	const detail = await page.request.get("/api/v1/projects/" + project.id);
	expect(detail.status()).toBe(200);
	expect((await detail.json()).organization_id).toBe(organizationId);
	await page.screenshot({
		path: "/tmp/payloadbay-org-usage-mobile.png",
		fullPage: true,
		animations: "disabled",
		timeout: 5000,
	});
});

test("R08 bounded dialogs center on desktop and remain inside the mobile viewport", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto("/workspaces");
	await page.getByRole("button", { name: "New workspace", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "New workspace", exact: true });
	await expect(dialog).toBeVisible();
	await dialog.getByLabel("Name", { exact: true }).click();
	const box = await dialog.boundingBox();
	expect(box).toBeTruthy();
	expect(Math.abs(box!.y + box!.height / 2 - 450)).toBeLessThan(40);
	expect(Math.abs(box!.x + box!.width / 2 - 640)).toBeLessThan(40);
	await page.screenshot({ path: test.info().outputPath("centered-desktop-dialog.png") });
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole("button", { name: "New workspace", exact: true }).click();
	await expect(dialog).toBeVisible();
	await expect
		.poll(async () => {
			const bounds = await dialog.boundingBox();

			return bounds ? bounds.y + bounds.height : Number.POSITIVE_INFINITY;
		})
		.toBeLessThanOrEqual(844);
	const mobile = await dialog.boundingBox();
	expect(mobile).toBeTruthy();
	expect(mobile!.x).toBeGreaterThanOrEqual(0);
	expect(mobile!.y).toBeGreaterThanOrEqual(0);
	expect(mobile!.x + mobile!.width).toBeLessThanOrEqual(390);
	expect(mobile!.y + mobile!.height).toBeLessThanOrEqual(844);
	await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeInViewport();
	await page.screenshot({ path: test.info().outputPath("bounded-mobile-dialog.png") });
});

test("U159 job administration exposes safe metadata and denies lower rights", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	const { database } = await import("../../packages/domain/src/db.ts");
	await ensureBrowserOwner(page);
	const me = await (await page.request.get("/api/v1/me")).json();
	const pool = database(process.env.DATABASE_URL!);
	try {
		const job = (await pool.query("INSERT INTO payloadbay.platform_job(kind,encrypted_payload,job_key,last_error) VALUES('email',$1,'browser-admin-inspection','synthetic-private-upstream-response') RETURNING id", [Buffer.from("synthetic-private-job-body")])).rows[0];
		const response = await page.request.get("/api/v1/jobs");
		expect(response.status()).toBe(200);
		const data = await response.json();
		expect(data.items.some((item: { id: string }) => item.id === job.id)).toBe(true);
		expect(JSON.stringify(data)).not.toContain("synthetic-private");
		expect(data.acknowledgmentLatency).toBeNull();
		await page.goto("/organizations");
		await page.getByRole("link", { name: "Jobs and queues", exact: true }).click();
		await expect(page.getByRole("heading", { name: "Jobs and queues", exact: true })).toBeVisible();
		await expect(page.getByRole("grid", { name: "Platform jobs" }).getByRole("row", { name: new RegExp(job.id) })).toContainText("Queued");
		const chart = page.getByRole("img", { name: "Aggregate delivery outcomes over 24 hours" });
		await expect(chart).toBeVisible();
		await chart.hover();
		await page.screenshot({ path: test.info().outputPath("jobs-desktop.png"), fullPage: true });
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await page.screenshot({ path: test.info().outputPath("jobs-mobile.png"), fullPage: true });
		await pool.query("UPDATE payloadbay.grant_record SET role_preset='custom',permissions=array_remove(permissions,'jobs.read') WHERE user_id=$1", [me.user.id]);
		expect((await page.request.get("/api/v1/jobs")).status()).toBe(403);
		await page.goto("/admin/jobs");
		await expect(page.getByRole("heading", { name: "Job administration is restricted", exact: true })).toBeVisible();
		await expect(page.getByRole("grid", { name: "Platform jobs" })).toHaveCount(0);
		await page.goto("/organizations");
		await page.getByRole("button", { name: "Toggle navigation", exact: true }).click();
		await expect(page.getByRole("dialog", { name: "Dashboard navigation", exact: true })).toBeVisible();
		await expect(page.getByRole("link", { name: "Jobs and queues", exact: true })).toHaveCount(0);
	} finally {
		await pool.end();
	}
});

test("U160 job screen distinguishes due backlog age and excludes future or paused work", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	const { database } = await import("../../packages/domain/src/db.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Queue inspection", slug: "queue-inspection" } })).json();
	const route = await createRoute(page, project.id, { name: "Critical delivery", slug: "critical", priority: 0 }, headers);
	const published = await page.request.post(`/api/v1/endpoints/${route.id}/publications`, { headers, data: { expectedVersion: route.config_version, draftVersions: { ingress: 1, processing: 1 } } });
	expect(published.status()).toBe(200);
	const publication = await published.json();
	const pool = database(process.env.DATABASE_URL!);
	try {
		const event = (await pool.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,accepted_body,headers,content_type) VALUES($1,$2,''::bytea,''::bytea,'{}','application/json') RETURNING id", [route.id, publication.id])).rows[0];
		await pool.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id,created_at,due_at) VALUES($1,$2,$3,clock_timestamp()-interval '10 minutes',clock_timestamp()-interval '2 minutes'),($1,$2,$3,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour')", [event.id, route.id, publication.id]);
		await page.goto("/admin/jobs");
		// The backlog renders as a list: one entry per route with its due count, oldest age and overdue time.
		const backlog = page.getByRole("list", { name: "Due delivery backlog" });
		await expect(backlog.getByRole("listitem")).toHaveCount(1);
		const entry = backlog.getByRole("listitem").first();
		await expect(entry).toContainText("1 due delivery");
		const ages = /Oldest (?:(\d+) min )?([\d.]+) s · overdue (?:(\d+) min )?([\d.]+) s/.exec(await entry.innerText());
		expect(ages).not.toBeNull();
		const [, oldestMinutes = "0", oldestSeconds = "0", overdueMinutes = "0", overdueSeconds = "0"] = ages!;
		expect(Number(oldestMinutes) * 60 + Number(oldestSeconds)).toBeGreaterThanOrEqual(600);
		const overdue = Number(overdueMinutes) * 60 + Number(overdueSeconds);
		expect(overdue).toBeGreaterThanOrEqual(120);
		expect(overdue).toBeLessThan(180);
		await pool.query("UPDATE payloadbay.endpoint SET paused=true WHERE id=$1", [route.id]);
		await page.reload();
		await expect(page.getByRole("heading", { name: "No deliveries are due", exact: true })).toBeVisible();
	} finally {
		await pool.end();
	}
});

test("U157 dashboard multiplexes live events and notifications on one connection", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	const { database } = await import("../../packages/domain/src/db.ts");
	const { transaction } = await import("../../packages/domain/src/db.ts");
	const { appendChange } = await import("../../packages/domain/src/changes.ts");
	const { reconcileCondition } = await import("../../packages/domain/src/notifications.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Live project", slug: "live-project" } })).json();
	const route = await createRoute(page, project.id, { name: "Live route", slug: "live-route" }, headers);
	const published = await page.request.post(`/api/v1/endpoints/${route.id}/publications`, { headers, data: { expectedVersion: route.config_version, draftVersions: { ingress: 1, processing: 1 } } });
	expect(published.status()).toBe(200);
	const publication = await published.json();
	await page.addInitScript(() => {
		const sources: EventSource[] = [];
		Object.defineProperty(window, "__payloadbayStreams", { value: sources });
		const Native = window.EventSource;
		window.EventSource = class extends Native {
			constructor(url: string | URL, options?: EventSourceInit) {
				super(url, options);
				sources.push(this);
			}
		};
	});
	await page.goto(`/projects/${project.id}/events`);
	await expect(page.getByRole("heading", { name: "Events", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Inbox", exact: true }).click();
	await page.getByRole("button", { name: "Dismiss notification Scripts run under gVisor (runsc) containment", exact: true }).click();
	await page.getByRole("dialog", { name: "Inbox", exact: true }).getByRole("button", { name: "Close inbox", exact: true }).click();
	await expect(page.getByRole("button", { name: "Inbox", exact: true })).toHaveAccessibleDescription("No active notifications.");

	const openStreams = () => page.evaluate(() => (Reflect.get(window, "__payloadbayStreams") as EventSource[]).filter((source) => source.readyState !== EventSource.CLOSED).length);

	await expect.poll(openStreams).toBe(1);
	const pool = database(process.env.DATABASE_URL!);
	try {
		const eventId = await transaction(pool, async (db) => {
			const event = (await db.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,accepted_body,headers,content_type) VALUES($1,$2,''::bytea,''::bytea,'{}','application/json') RETURNING id", [route.id, publication.id])).rows[0];
			await db.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id) VALUES($1,$2,$3)", [event.id, route.id, publication.id]);
			await appendChange(db, { scope: { type: "project", id: project.id }, kind: "event.accepted", resourceId: event.id });

			return event.id;
		});
		const row = page.getByRole("grid", { name: "Stored events" }).getByRole("row").filter({ hasText: "Live route" });
		await expect(row).toContainText("Queued");
		await transaction(pool, async (db) => {
			const result = await db.query("UPDATE payloadbay.execution SET state='succeeded',final_result='{\"kind\":\"complete\"}' WHERE event_id=$1 RETURNING id", [eventId]);
			await appendChange(db, { scope: { type: "project", id: project.id }, kind: "execution.changed", resourceId: result.rows[0].id });
		});
		await expect(row).toContainText("Completed");
		await reconcileCondition(pool, {
			key: "shared-stream-notice",
			revision: "1",
			kind: "delivery.failure-threshold",
			scope: { type: "project", id: project.id },
			subject: "Live notice",
			severity: "warning",
			active: true,
		});
		await expect(page.getByRole("button", { name: "Inbox", exact: true })).toHaveAccessibleDescription("1 active notification. Highest severity: warning.");
		await expect.poll(openStreams).toBe(1);
		await page.getByRole("navigation", { name: "Project navigation", exact: true }).getByRole("link", { name: "Overview", exact: true }).click();
		await expect(page.getByRole("heading", { name: "Live project", exact: true })).toBeVisible();
		expect(await page.evaluate(() => (Reflect.get(window, "__payloadbayStreams") as EventSource[]).length)).toBe(1);
		await expect.poll(openStreams).toBe(1);
	} finally {
		await pool.end();
	}
});

test("U157b open attempt inspector refreshes when delivery completes", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	const { database, transaction } = await import("../../packages/domain/src/db.ts");
	const { appendChange } = await import("../../packages/domain/src/changes.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Live inspector", slug: "live-inspector" } })).json();
	const route = await createRoute(page, project.id, { name: "Inspector completion", slug: "inspector-completion" }, headers);
	const published = await page.request.post(`/api/v1/endpoints/${route.id}/publications`, { headers, data: { expectedVersion: route.config_version, draftVersions: { ingress: 1, processing: 1 } } });
	expect(published.status()).toBe(200);
	const publication = await published.json();
	const pool = database(process.env.DATABASE_URL!);
	try {
		const event = (await pool.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,accepted_body,headers,content_type) VALUES($1,$2,''::bytea,''::bytea,'{}','application/json') RETURNING id", [route.id, publication.id])).rows[0];
		const execution = (await pool.query("INSERT INTO payloadbay.execution(event_id,endpoint_id,publication_id,state) VALUES($1,$2,$3,'running') RETURNING id", [event.id, route.id, publication.id])).rows[0];
		await pool.query("INSERT INTO payloadbay.managed_operation(execution_id,operation_id,input_digest,generation) VALUES($1,'primary','fixture',1)", [execution.id]);
		const attempt = (await pool.query("INSERT INTO payloadbay.delivery_attempt(execution_id,operation_id,execution_attempt,generation) VALUES($1,'primary',1,1) RETURNING id", [execution.id])).rows[0];
		await page.goto(`/projects/${project.id}/events`);
		await page.getByRole("grid", { name: "Stored events" }).getByRole("row").filter({ hasText: "Inspector completion" }).click();
		const dialog = page.getByRole("region", { name: "Event", exact: true });
		await dialog.getByRole("tab", { name: "Outgoing", exact: true }).click();
		const selected = dialog.getByRole("region", { name: "Selected delivery attempt", exact: true });
		await expect(selected).toContainText("Pending");
		await transaction(pool, async (db) => {
			await db.query("UPDATE payloadbay.delivery_attempt SET ended_at=clock_timestamp(),status_code=503,response_body=$2 WHERE id=$1", [attempt.id, Buffer.from("Try again later")]);
			await db.query("UPDATE payloadbay.execution SET state='retry_wait',due_at=clock_timestamp()+interval '1 minute' WHERE id=$1", [execution.id]);
			await appendChange(db, { scope: { type: "project", id: project.id }, kind: "attempt.completed", resourceId: attempt.id });
		});
		await expect(selected).toContainText("HTTP 503");
		await expect(dialog.getByLabel("Delivery response body", { exact: true })).toHaveText("Try again later");
		await expect(dialog.getByRole("tab", { name: "Outgoing", exact: true })).toHaveAttribute("aria-selected", "true");
	} finally {
		await pool.end();
	}
});

test("AD01 instance audit log paginates safe metadata and enforces current rights", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	const { database } = await import("../../packages/domain/src/db.ts");
	await ensureBrowserOwner(page);
	const me = await (await page.request.get("/api/v1/me")).json();
	const created = await page.request.post("/api/v1/secrets", { headers: commandHeaders(), data: { scope: { type: "instance", id: me.instanceId }, name: "AUDIT_SIGNING_KEY", value: "synthetic-private-audit-value" } });
	expect(created.status()).toBe(200);
	const pool = database(process.env.DATABASE_URL!);
	try {
		const row = (await pool.query("INSERT INTO payloadbay.audit(actor,scope_type,scope_id,operation,redacted_diff) VALUES($1,'instance',$2,'fixture.private-diff',$3) RETURNING id", [me.user.id, me.instanceId, JSON.stringify({ secret: "synthetic-private-audit-value" })])).rows[0];
		const response = await page.request.get("/api/v1/audit?limit=1");
		expect(response.status()).toBe(200);
		const first = await response.json();
		expect(first.items).toHaveLength(1);
		expect(first.items[0].id).toBe(row.id);
		expect(JSON.stringify(first)).not.toContain("synthetic-private-audit-value");
		expect(first.items[0]).not.toHaveProperty("redacted_diff");
		expect(typeof first.nextCursor).toBe("string");
		const second = await (await page.request.get("/api/v1/audit?limit=1&cursor=" + encodeURIComponent(first.nextCursor))).json();
		expect(second.items).toHaveLength(1);
		expect(second.items[0].id).not.toBe(first.items[0].id);
		expect((await page.request.get("/api/v1/audit?limit=0")).status()).toBe(400);
		expect((await page.request.get("/api/v1/audit?cursor=invalid-cursor")).status()).toBe(400);
		await page.goto("/organizations");
		await page.getByRole("navigation", { name: "Instance navigation", exact: true }).getByRole("link", { name: "Audit log", exact: true }).click();
		await expect(page).toHaveURL(/\/admin\/audit$/);
		await expect(page.getByRole("heading", { name: "Audit log", exact: true })).toBeVisible();
		await expect(page.getByRole("grid", { name: "Audit log" })).toContainText("Fixture private diff");
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await pool.query("UPDATE payloadbay.grant_record SET role_preset='custom',permissions=array_remove(permissions,'audit.read') WHERE user_id=$1", [me.user.id]);
		expect((await page.request.get("/api/v1/audit")).status()).toBe(403);
		await page.goto("/admin/audit");
		await expect(page.getByRole("heading", { name: "Audit access is restricted", exact: true })).toBeVisible();
		await expect(page.getByRole("grid", { name: "Audit log" })).toHaveCount(0);
	} finally {
		await pool.end();
	}
});

test("AD03 audit pagination retries a failed next page without losing history", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	let nextRequests = 0;

	const item = (id: string, operation: string) => ({
		id,
		operation,
		actor: "fixture-owner",
		actorName: "Fixture actor",
		resourceName: null,
		scopeName: "Instance operations",
		scope: { type: "instance", id: "00000000-0000-4000-8000-000000000001" },
		resourceId: null,
		createdAt: "2026-10-17T01:02:03.123456Z",
	});

	await page.route("**/api/v1/audit?*", async (route) => {
		if (new URL(route.request().url()).searchParams.has("cursor")) {
			nextRequests++;
			if (nextRequests === 1) await route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Try again" } } });
			else await route.fulfill({ json: { items: [item("00000000-0000-4000-8000-000000000003", "fixture.older")], nextCursor: null } });
		} else await route.fulfill({ json: { items: [item("00000000-0000-4000-8000-000000000002", "fixture.newer")], nextCursor: "fixture-cursor" } });
	});
	await page.goto("/admin/audit");
	const table = page.getByRole("grid", { name: "Audit log" });
	await expect(table).toContainText("Fixture newer");
	await page.getByRole("button", { name: "Load more", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "Audit log could not be loaded" })).toBeVisible();
	await expect(table).toContainText("Fixture newer");
	await page.getByRole("button", { name: "Load more", exact: true }).click();
	await expect(table).toContainText("Fixture older");
	await expect(table).toContainText("Fixture newer");
	await expect(page.getByRole("button", { name: "Load more", exact: true })).toHaveCount(0);
	expect(nextRequests).toBe(2);
});

test("IH01 installation settings and health are factual and instance restricted", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	const { database } = await import("../../packages/domain/src/db.ts");
	await ensureBrowserOwner(page);
	const me = await (await page.request.get("/api/v1/me")).json();
	const settingsResponse = await page.request.get("/api/v1/installation/settings");
	expect(settingsResponse.status()).toBe(200);
	const settings = await settingsResponse.json();
	expect(settings.executorMode).toBe("runsc");
	expect(settings.smtpConfigured).toBe(true);
	expect(settings.eventRetentionDays).toBe(0);
	expect(settings).not.toHaveProperty("databaseUrl");
	expect(settings).not.toHaveProperty("authSecret");
	expect(settings).not.toHaveProperty("smtp");
	const healthResponse = await page.request.get("/api/v1/health");
	expect(healthResponse.status()).toBe(200);
	const health = await healthResponse.json();
	expect(health.database).toBe("available");
	expect(health.executor.state).toBe("ready");
	expect(health.executor.runtime).toBe("workerd");
	expect(health.executor.hostAttestation).toBe(false);
	expect(["recent", "not_seen"]).toContain(health.worker);
	expect(health.smtp).toBe("ready");
	await page.goto("/admin/installation");
	await expect(page.getByRole("heading", { name: "Installation", exact: true })).toBeVisible();
	await expect(page.getByRole("list", { name: "Service health", exact: true }).getByRole("listitem").filter({ hasText: "Email delivery" })).toContainText("Healthy");
	await expect(page.getByText("Forever", { exact: true })).toBeVisible();
	await expect(page.getByText("1,024 KB", { exact: true })).toBeVisible();
	await expect(page.getByText("2 seconds", { exact: true })).toBeVisible();
	await expect(page.locator("main")).not.toContainText(/\bms\b|bytes/);
	await page.screenshot({ path: test.info().outputPath("installation-desktop.png") });
	await page.setViewportSize({ width: 390, height: 844 });
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.screenshot({ path: test.info().outputPath("installation-mobile.png") });
	await page.getByText("Forever", { exact: true }).scrollIntoViewIfNeeded();
	await expect(page.getByText("Forever", { exact: true })).toBeInViewport();
	await expect(page.getByText("Keep completed events", { exact: true })).toBeInViewport();
	await page.screenshot({ path: test.info().outputPath("installation-retention-mobile.png") });
	const pool = database(process.env.DATABASE_URL!);
	try {
		await pool.query("UPDATE payloadbay.grant_record SET role_preset='custom',permissions=array_remove(permissions,'settings.manage') WHERE user_id=$1", [me.user.id]);
		expect((await page.request.get("/api/v1/installation/settings")).status()).toBe(403);
		expect((await page.request.get("/api/v1/health")).status()).toBe(403);
		await page.goto("/admin/installation");
		await expect(page.getByRole("heading", { name: "Installation access is restricted", exact: true })).toBeVisible();
	} finally {
		await pool.end();
	}
});

test("RT15 live retention removes expired rows and closes an open inspector without an action-error toast", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	const { database } = await import("../../packages/domain/src/db.ts");
	const { readServerConfig } = await import("../../packages/domain/src/config.ts");
	const { encryptPrivate } = await import("../../packages/domain/src/private-crypto.ts");
	const { platformJobTask } = await import("../../apps/worker/src/tasks/platform-job.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Retained history", slug: "retained-history" } })).json();
	const route = await createRoute(page, project.id, { name: "Expired request", slug: "expired-request" }, headers);
	const publication = await (await page.request.post(`/api/v1/endpoints/${route.id}/publications`, { headers, data: { expectedVersion: route.config_version, draftVersions: { ingress: 1, processing: 1 } } })).json();
	const pool = database(process.env.DATABASE_URL!);
	try {
		await pool.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,received_at,original_body,accepted_body,headers,content_type,ingress_outcome) VALUES($1,$2,statement_timestamp()-interval '40 days',$3,$3,'{}','text/plain','reject') RETURNING id", [route.id, publication.id, Buffer.from("synthetic expired request")]);
		await page.goto(`/projects/${project.id}/events`);
		const inspect = page.getByRole("grid", { name: "Stored events" }).getByRole("row").filter({ hasText: "Expired request" });
		await inspect.click();
		const dialog = page.getByRole("region", { name: "Event", exact: true });
		await expect(dialog).toBeVisible();
		const config = { ...readServerConfig(process.env), eventRetentionDays: 30 };
		const job = (await pool.query("INSERT INTO payloadbay.platform_job(kind,encrypted_payload,job_key) VALUES('event_retention',$1,gen_random_uuid()::text) RETURNING id,generation", [encryptPrivate({}, config.encryptionKey)])).rows[0];
		await platformJobTask(pool, config)({ jobId: job.id, generation: job.generation });
		await expect(inspect).toHaveCount(0);
		await expect(dialog).toHaveCount(0);
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
	} finally {
		await pool.end();
	}
});

test("UX54 request client sends edited body and headers", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Request client", slug: "request-client" } })).json();
	const route = await createRoute(page, project.id, { name: "Echo", slug: "echo" }, headers);
	const draft = await page.request.patch("/api/v1/endpoints/" + route.id + "/drafts/ingress", { headers: { ...headers, "if-match": JSON.stringify("1") }, data: { body: 'export async function POST(ctx: IngressContext): Promise<IngressDecision> { return ctx.respondOnly({status:200,body:new TextDecoder().decode(ctx.request.body)+"|"+ctx.request.headers["x-review"]}); }' } });
	expect(draft.status()).toBe(200);
	const published = await page.request.post("/api/v1/endpoints/" + route.id + "/publications", { headers, data: { expectedVersion: route.config_version, draftVersions: { ingress: 2, processing: 1 } } });
	expect(published.status()).toBe(200);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=playground");
	const requestBody = page.getByRole("textbox", { name: "Playground request body", exact: true });
	await expect(page.getByText("Loading code editor…", { exact: true })).toHaveCount(0);
	await requestBody.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.evaluate(() => navigator.clipboard.writeText('{"review":true}'));
	await page.keyboard.press("ControlOrMeta+V");
	await page.getByRole("tab", { name: "Headers", exact: true }).first().click();
	const requestHeaders = page.getByRole("textbox", { name: "Playground request headers", exact: true });
	await expect(page.getByText("Loading code editor…", { exact: true })).toHaveCount(0);
	await requestHeaders.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.evaluate(() => navigator.clipboard.writeText('{"content-type":"application/json","x-review":"editor"}'));
	await page.keyboard.press("ControlOrMeta+V");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await expect(page.getByLabel("Response body", { exact: true })).toHaveText('{"review":true}|editor');
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("CF10 scoped audit is usable on mobile and platform roles cannot restore customer access", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	const { database } = await import("../../packages/domain/src/db.ts");
	await ensureBrowserOwner(page);
	const me = await (await page.request.get("/api/v1/me")).json();
	const created = await page.request.post("/api/v1/workspaces", { headers: commandHeaders(), data: { parentId: await browserOrganization(page), name: "Private department", slug: "private-department" } });
	expect(created.status()).toBe(200);
	const workspace = await created.json();
	const project = await (await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId: workspace.id, name: "Private business", slug: "private-business" } })).json();
	await page.setViewportSize({ width: 390, height: 844 });
	for (const path of ["/organizations/" + (await browserOrganization(page)), "/workspaces/" + workspace.id, "/projects/" + project.id]) {
		await page.goto(path + "/audit");
		await expect(page.getByRole("list", { name: "Audit log" })).toContainText("Scope created");
		await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	}

	await page.goto("/workspaces/" + workspace.id + "/audit");
	expect((await page.request.post("/api/auth/admin/impersonate-user", { headers: commandHeaders(), data: { userId: "customer" } })).status()).toBe(404);
	const pool = database(process.env.DATABASE_URL!);
	try {
		await pool.query("DELETE FROM payloadbay.grant_record WHERE user_id=$1 AND scope_type<>'instance'", [me.user.id]);
		expect((await page.request.get("/api/v1/audit?scopeType=workspace&scopeId=" + workspace.id)).status()).toBe(403);
		expect((await page.request.get("/api/v1/audit?scopeType=project&scopeId=" + project.id)).status()).toBe(403);
		expect(
			(
				await page.request.put("/api/v1/members", {
					headers: commandHeaders(),
					data: {
						scope: { type: "project", id: project.id },
						userId: me.user.id,
						role: "custom",
						permissions: ["metadata.read"],
					},
				})
			).status(),
		).toBe(403);
		const audit = await (await page.request.get("/api/v1/audit")).json();
		expect(audit.items.every((item: { scope: { type: string } }) => item.scope.type === "instance")).toBe(true);
		await page.reload();
		await expect(page.getByRole("heading", { name: "Audit access is restricted" })).toBeVisible();
		await expect(page.getByRole("list", { name: "Audit log" })).toHaveCount(0);
	} finally {
		await pool.end();
	}
});

test("UX61 route overview owns receiving controls and mobile search closes navigation", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Overview review", slug: "overview-review" } })).json();
	const route = await createRoute(page, project.id, { name: "Review route", slug: "review-route" }, headers);
	await page.goto("/projects/" + project.id + "/routes/" + route.id);
	await expect(page.getByLabel("Receiving URL", { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Pause delivery", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Toggle navigation", exact: true }).click();
	await page.getByRole("dialog", { name: "Dashboard navigation", exact: true }).getByRole("link", { name: "Flow", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Flow", exact: true })).toBeVisible();
	await expect(page.getByLabel("Receiving URL", { exact: true })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Pause delivery", exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Toggle navigation", exact: true }).click();
	const navigation = page.getByRole("dialog", { name: "Dashboard navigation", exact: true });
	await expect(navigation).toBeVisible();
	await page.keyboard.press("ControlOrMeta+K");
	const search = page.getByRole("dialog", { name: "Search pages and resources", exact: true });
	await expect(search).toBeVisible();
	await expect(navigation).toHaveCount(0);
	await page.screenshot({ path: test.info().outputPath("navigation-search-mobile.png") });
	await page.keyboard.press("Escape");
	await expect(search).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Flow", exact: true })).toBeVisible();
});

test("UX62 one secret inventory manages both stages and imports environment text", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Secrets review", slug: "secrets-review" } })).json();
	const route = await createRoute(page, project.id, { name: "Secrets route", slug: "secrets-route" }, headers);
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=secrets");
	await expect(page.getByRole("tablist", { name: "Lifecycle scripts" })).toHaveCount(0);
	await expect(page.getByLabel("Receiving URL", { exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "New secret", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "New secret", exact: true });
	await dialog.getByRole("radio", { name: "From .env", exact: true }).click();
	await expect(dialog).toContainText("256 KiB");
	await dialog.getByRole("textbox", { name: "Environment text", exact: true }).fill('FIRST_KEY="synthetic first"\nSECOND_KEY=synthetic-second\n' + Array.from({ length: 40 }, (_, index) => `BULK_${index}=synthetic-${index}`).join("\n"));
	await dialog.getByRole("button", { name: "Import secrets", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	const imported = page.getByRole("alertdialog", { name: "Saved to the draft" });
	await expect(imported).toContainText("Not live until you publish a new version.");
	// The toast sits over the footer; with the pointer off it, it times out on its own.
	await page.mouse.move(0, 0);
	await expect(imported).toHaveCount(0, { timeout: 15000 });
	const inventory = page.getByRole("list", { name: "Secret inventory", exact: true });
	const firstKey = inventory.getByRole("listitem").filter({ hasText: "FIRST_KEY" });
	await expect(firstKey).toContainText("v1");
	await expect(firstKey).toContainText("Ingress · Processing");
	await expect(page.getByText(/unpublished change/)).toBeVisible();
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/processing")).json()).secret_bindings.FIRST_KEY).toBeTruthy();
	await page.reload();
	await expect(firstKey).toContainText("Ingress · Processing");
	await rowAction(page, "Actions for FIRST_KEY", "Change availability…");
	const availability = page.getByRole("dialog", { name: "Change availability of FIRST_KEY", exact: true });
	// Click the visible label rather than the library's visually hidden native input.
	await availability.getByText("Processing", { exact: true }).click();
	await expect(availability.getByRole("checkbox", { name: /^Processing/ })).not.toBeChecked();
	await availability.getByRole("button", { name: "Save", exact: true }).click();
	await expect(availability).toHaveCount(0);
	await expect(firstKey).not.toContainText("Processing");
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/processing")).json()).secret_bindings.FIRST_KEY).toBeUndefined();
	const ingress = await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/ingress")).json();
	const processing = await (await page.request.get("/api/v1/endpoints/" + route.id + "/drafts/processing")).json();
	expect(ingress.secret_bindings.FIRST_KEY).toBeTruthy();
	expect(processing.secret_bindings.FIRST_KEY).toBeUndefined();
	expect(processing.secret_bindings.SECOND_KEY).toBeTruthy();
	const versions = await (await page.request.get("/api/v1/secrets?scopeType=project&scopeId=" + project.id)).json();
	expect(JSON.stringify(versions)).not.toContain("synthetic-second");
	await page.screenshot({ path: test.info().outputPath("secrets-stage-inventory-mobile.png") });
});

test("UX63 request format validation prevents malformed sends and supports XML", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Body formats", slug: "body-formats" } })).json();
	const route = await createRoute(page, project.id, { name: "Format route", slug: "format-route" }, headers);
	await page.request.patch("/api/v1/endpoints/" + route.id + "/drafts/ingress", { headers: { ...headers, "if-match": JSON.stringify("1") }, data: { body: 'export async function POST(ctx: IngressContext): Promise<IngressDecision> { return ctx.respondOnly({status:200,body:ctx.request.contentType+"|"+new TextDecoder().decode(ctx.request.body)}); }' } });
	const published = await page.request.post("/api/v1/endpoints/" + route.id + "/publications", { headers, data: { expectedVersion: route.config_version, draftVersions: { ingress: 2, processing: 1 } } });
	expect(published.status()).toBe(200);
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=playground");
	let sent = 0;
	page.on("request", (request) => {
		if (new URL(request.url()).pathname.startsWith("/ingress/")) sent++;
	});
	const body = page.getByRole("textbox", { name: "Playground request body", exact: true });
	await body.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.evaluate((text) => navigator.clipboard.writeText(text), "{");
	await page.keyboard.press("ControlOrMeta+V");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await expect(page.getByText("Correct the JSON body or choose Text before running the request.", { exact: true })).toBeVisible();
	expect(sent).toBe(0);
	await chooseOption(page.getByRole("button", { name: new RegExp("Body format") }), "xml");
	await body.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.evaluate((text) => navigator.clipboard.writeText(text), "<purchase>");
	await page.keyboard.press("ControlOrMeta+V");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await expect(page.getByText("Correct the XML body or choose Text before running the request.", { exact: true })).toBeVisible();
	expect(sent).toBe(0);
	await body.focus();
	await page.keyboard.press("ControlOrMeta+A");
	await page.evaluate((text) => navigator.clipboard.writeText(text), "<purchase />");
	await page.keyboard.press("ControlOrMeta+V");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await expect(page.getByLabel("Response body", { exact: true })).toHaveText("application/xml|<purchase />");
	expect(sent).toBe(1);
});

test("UX67 desktop resource actions, command shortcut and anchored notifications remain coherent", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.setViewportSize({ width: 1440, height: 1000 });
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Desktop review", slug: "desktop-review" } })).json();
	const route = await createRoute(page, project.id, { name: "Unused route", slug: "unused-route" }, headers);
	for (const width of [390, 1440]) {
		await page.setViewportSize({ width, height: 1000 });
		await page.goto("/workspaces/" + workspace.id);
		const setup = page.getByRole("list", { name: "Workspace setup", exact: true });
		for (const name of [/^Members/, /^Notification rules/, /^Shared code/]) await expect(setup.getByRole("link", { name })).toBeVisible();
		await page.screenshot({ path: test.info().outputPath(`workspace-actions-${width}.png`) });
		await setup.getByRole("link", { name: /^Members/ }).click();
		await expect(page).toHaveURL(new RegExp(`/workspaces/${workspace.id}/members$`));
		await page.goto("/workspaces/" + workspace.id);
		await setup.getByRole("link", { name: /^Shared code/ }).click();
		await expect(page).toHaveURL(new RegExp(`/code/workspace/${workspace.id}$`));
	}

	await page.goto("/projects/" + project.id);
	await expect(page.getByRole("heading", { name: "Desktop review", exact: true })).toBeVisible();
	await page.keyboard.press("ControlOrMeta+k");
	await expect(page.getByRole("dialog", { name: "Search pages and resources", exact: true })).toBeVisible();
	await page.keyboard.press("Escape");
	await page.goto("/projects/" + project.id + "/routes/" + route.id);
	await rowAction(page, "More actions for Unused route", "Delete route…");
	await page.getByRole("alertdialog", { name: "Delete Unused route?", exact: true }).getByRole("button", { name: "Delete route", exact: true }).click();
	await expect.poll(async () => (await page.request.get("/api/v1/endpoints/" + route.id)).status()).toBe(404);
	await page.getByRole("button", { name: "Inbox", exact: true }).click();
	const notices = page.getByRole("dialog", { name: "Inbox", exact: true });
	await expect(notices).toBeVisible();
	const trigger = await page.getByRole("button", { name: "Inbox", exact: true }).boundingBox();
	const panel = await notices.boundingBox();
	expect(trigger).not.toBeNull();
	expect(panel).not.toBeNull();
	expect(panel!.x + panel!.width).toBeLessThanOrEqual(1440);
	expect(Math.abs(panel!.x + panel!.width - trigger!.x - trigger!.width)).toBeLessThan(40);
	await page.screenshot({ path: test.info().outputPath("desktop-notifications-and-resource-actions.png") });
});

test("UX68 route traffic recovers an outage and live counts stay specific to that route", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	const { unverifiedHttpTemplate } = await import("../../packages/script-sdk/src/templates/unverified.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Traffic recovery", slug: "traffic-recovery" } })).json();
	const endpoint = await createRoute(page, project.id, { name: "Traffic route", slug: "traffic-route" }, headers);
	const draft = await page.request.patch("/api/v1/endpoints/" + endpoint.id + "/drafts/ingress", { headers: { ...headers, "if-match": JSON.stringify("1") }, data: { body: unverifiedHttpTemplate.source } });
	expect(draft.status()).toBe(200);
	const publication = await page.request.post("/api/v1/endpoints/" + endpoint.id + "/publications", { headers, data: { expectedVersion: endpoint.config_version, draftVersions: { ingress: 2, processing: 1 } } });
	expect(publication.status()).toBe(200);
	let unavailable = true;
	await page.route(
		(url) => url.pathname === "/api/v1/overview" && url.searchParams.get("endpointId") === endpoint.id,
		(request) => (unavailable ? request.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Temporarily unavailable" } } }) : request.continue()),
	);
	await page.goto("/projects/" + project.id + "/routes/" + endpoint.id);
	await expect(page.getByRole("heading", { name: "Couldn't load this route's traffic", exact: true })).toBeVisible();
	const retry = page.getByRole("button", { name: "Try again", exact: true });
	unavailable = false;
	await retry.click();
	// A route without requests yet shows how to send the first one instead of empty charts.
	await expect(page.getByText("Waiting for the first request", { exact: true })).toBeVisible();
	const received = await page.request.post("/ingress/" + endpoint.ingress_key, { data: { type: "preview.traffic.updated" } });
	expect(received.status()).toBe(202);
	await expect(page.getByRole("img", { name: "Incoming requests in the last 24 hours: 1", exact: true })).toBeVisible();
	await expect(page.getByRole("grid", { name: "Route recent events", exact: true }).getByRole("row")).toHaveCount(2);
	await page.goto("/");
	await expect(page.getByRole("img", { name: /^24-hour traffic: 1 incoming request, 1 accepted/ })).toBeVisible();
	const next = await page.request.post("/ingress/" + endpoint.ingress_key, { data: { type: "overview.traffic.updated" } });
	expect(next.status()).toBe(202);
	await expect(page.getByRole("img", { name: /^24-hour traffic: 2 incoming requests, 2 accepted/ })).toBeVisible();
	await page.goto("/projects/" + project.id + "/routes/" + endpoint.id + "?section=events");
	await expect(page.getByRole("heading", { name: "Route events", exact: true })).toHaveCount(1);
	await expect(page.getByRole("heading", { name: "Route events", exact: true })).toBeVisible();
});

test("UX78 saved assertion scripts can be restored and run against the current handler", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Saved test review", slug: "saved-test-review" } })).json();
	const route = await createRoute(page, project.id, { name: "Test route", slug: "test-route" }, headers);
	const draft = await page.request.patch("/api/v1/endpoints/" + route.id + "/drafts/ingress", { headers: { ...headers, "if-match": '"1"' }, data: { body: 'export async function POST(ctx:IngressContext){return ctx.respondOnly({status:200,body:"fixture"});}' } });
	expect(draft.status()).toBe(200);

	const created = await page.request.post("/api/v1/endpoints/" + route.id + "/tests", {
		headers: commandHeaders(),
		data: {
			name: "Saved response",
			version: 0,
			definition: {
				stage: "ingress",
				includeMiddleware: true,
				assertionSource: 'export default async function checks({decision,test,expect}:ScriptTestContext){await test("Returns a decision",()=>expect(decision.kind).toBeTruthy());}',
				fixture: {
					body: '{"type":"synthetic"}',
					contentType: "application/json",
					method: "POST",
					headers: {},
					secrets: {},
				},
				expectations: {},
			},
		},
	});
	expect(created.status()).toBe(200);
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=test");
	await chooseOption(page.getByRole("button", { name: /Saved test/ }), (await created.json()).id);
	await expect(page.getByLabel("Test name", { exact: true })).toHaveValue("Saved response");
	await expect(page.getByRole("region", { name: "TypeScript test assertions" }).locator(".view-lines")).toContainText("Returns a decision");
	// Monaco can receive the first hover before its TypeScript worker is ready.
	await expect(async () => {
		await page.mouse.move(0, 0);
		await page.getByRole("region", { name: "TypeScript test assertions" }).getByText("ScriptTestContext", { exact: true }).hover();
		await expect(page.locator(".monaco-hover:visible").filter({ hasText: "ScriptTestContext" }).last()).toContainText("response", { timeout: 1500 });
	}).toPass({ timeout: 15000 });
	await page.mouse.move(0, 0);

	await page.getByLabel("Test name", { exact: true }).fill("Updated response test");
	await page.getByRole("button", { name: "Save test", exact: true }).click();
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + route.id + "/tests")).json())[0].version).toBe(2);

	const runResponse = page.waitForResponse((response) => response.url().endsWith("/endpoints/" + route.id + "/test") && response.request().method() === "POST");
	await page.getByRole("button", { name: "Run test", exact: true }).click();
	expect((await runResponse).status()).toBe(200);
	await expect(page.getByRole("region", { name: "Synthetic test result" })).toContainText("Returns a decision");
	await expect(page.getByRole("list", { name: "Test checks" })).not.toContainText("undefined");
	await page.screenshot({ path: "/tmp/pab-audit-saved-tests-desktop.png", fullPage: true, animations: "disabled" });
	await rowAction(page, "Actions for Updated response test", "Delete saved test…");
	await page.getByRole("alertdialog", { name: "Delete Updated response test?" }).getByRole("button", { name: "Delete test", exact: true }).click();
	await expect(page.getByLabel("Test name", { exact: true })).toHaveValue("");
	await page.getByLabel("Test name", { exact: true }).fill("New browser-created test");
	await page.getByRole("button", { name: "Save test", exact: true }).click();
	await expect.poll(async () => (await (await page.request.get("/api/v1/endpoints/" + route.id + "/tests")).json())[0]?.name).toBe("New browser-created test");
});

test("UX88 sign-in cooldown disables resend and survives reload until its deadline", async ({ page }) => {
	await ensureBrowserInstallation(page);
	await page.clock.install();
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/login");
	await page.getByLabel("Email address", { exact: true }).fill("viewer@preview.payloadbay.test");
	await page.getByRole("button", { name: "Send sign-in code", exact: true }).click();
	await expect(page.getByLabel("Sign-in code", { exact: true })).toBeVisible();
	const address = page.getByText("viewer@preview.payloadbay.test", { exact: true });
	const lines = await address.evaluate((element) => element.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(element).lineHeight));
	expect(lines).toBeLessThan(1.1);
	await expect(page.getByText(/Resend in \d+s/)).toBeVisible();
	await page.screenshot({ path: test.info().outputPath("login-resend-cooldown-mobile.png") });
	await page.reload();
	await page.getByLabel("Email address", { exact: true }).fill("viewer@preview.payloadbay.test");
	await expect(page.getByRole("button", { name: /Send code in \d+s/ })).toBeDisabled();
	await page.clock.fastForward(31_000);
	await expect(page.getByRole("button", { name: "Send sign-in code", exact: true })).toBeEnabled();
	const longEmail = "a".repeat(60) + "@" + "b".repeat(60) + ".test";
	await page.getByLabel("Email address", { exact: true }).fill(longEmail);
	await page.getByRole("button", { name: "Send sign-in code", exact: true }).click();
	await expect(page.getByText(longEmail, { exact: true })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await page.screenshot({ path: test.info().outputPath("login-long-address-mobile.png") });
});

test("UX90 synthetic accepted JSON is readable while its wire payload remains byte-safe", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	const { unverifiedHttpTemplate } = await import("../../packages/script-sdk/src/templates/unverified.ts");
	await ensureBrowserOwner(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Readable results", slug: "readable-results" } })).json();
	const route = await createRoute(page, project.id, { name: "Readable route", slug: "readable-route" }, headers);
	const saved = await page.request.patch("/api/v1/endpoints/" + route.id + "/drafts/ingress", { headers: { ...headers, "if-match": '\"1\"' }, data: { body: unverifiedHttpTemplate.source } });
	expect(saved.status()).toBe(200);
	await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=test");
	const response = page.waitForResponse((result) => result.url().endsWith("/endpoints/" + route.id + "/test") && result.request().method() === "POST");
	await page.getByRole("button", { name: "Run test", exact: true }).click();
	const wire = await response;
	expect(wire.status()).toBe(200);
	const { unpackWire } = await import("../../packages/contracts/src/wire.ts");
	const transported = unpackWire(await wire.json()) as { decision: { event: { body: Uint8Array } } };
	expect(transported.decision.event.body).toBeInstanceOf(Uint8Array);
	const result = page.getByLabel("Handler decision", { exact: true });
	await expect(result).toContainText("purchase.completed", { timeout: 20000 });
	const decision = JSON.parse((await result.textContent())!);
	expect(decision.kind).toBe("accept");
	expect(decision.event.body).toEqual({ type: "purchase.completed", data: { orderId: "demo-001", amount: 4900, currency: "EUR" } });
	await result.scrollIntoViewIfNeeded();
	await page.screenshot({ path: test.info().outputPath("readable-script-result-mobile.png") });
});

test.describe("browser-local chart dates", () => {
	test.use({ timezoneId: "Europe/Berlin", locale: "de-DE" });
	test("traffic chart renders hourly instants in the viewer timezone", async ({ page }) => {
		const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
		await ensureBrowserOwner(page);
		// The traffic chart only shows once a project exists; an empty instance gets the first-run guide.
		const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
		expect((await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId: workspace.id, name: "Chart dates", slug: "chart-dates" } })).status()).toBe(200);
		await page.route(/\/api\/v1\/overview(\?|$)/, async (route) => {
			const response = await route.fetch();
			const data = await response.json();
			data.series = [
				{
					hour: "2026-10-21T10:00:00.000Z",
					ingress: 1,
					accepted: 1,
					rejected: 0,
					deliveries: 1,
				},
				{
					hour: "2026-10-21T11:00:00.000Z",
					ingress: 2,
					accepted: 2,
					rejected: 0,
					deliveries: 2,
				},
			];
			await route.fulfill({ response, json: data });
		});
		await page.goto("/");
		const chart = page.getByRole("img", { name: /^24-hour traffic: .*incoming request/ });
		await expect(chart.getByText("12:00", { exact: true })).toBeVisible();
		await expect(chart.getByText("13:00", { exact: true })).toBeVisible();
		await expect(chart.getByText("10:00", { exact: true })).toHaveCount(0);
	});
});

test.describe("mobile request protection", () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

	test("nested request filters, templates, quota and unsaved changes work together", async ({ page }) => {
		test.setTimeout(60000);
		const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
		await ensureBrowserOwner(page);
		const headers = commandHeaders();
		const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Protection workspace", slug: "protection-workspace" } })).json();
		const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Protection project", slug: "protection-project" } })).json();
		const route = await createRoute(page, project.id, { name: "Protected endpoint", slug: "protected" }, headers);
		expect((await page.request.post("/api/v1/endpoints/" + route.id + "/publications", { headers, data: { expectedVersion: route.config_version, draftVersions: { ingress: 1, processing: 1 } } })).status()).toBe(200);
		const endpoint = await (await page.request.get("/api/v1/endpoints/" + route.id)).json();
		const path = "/projects/" + project.id + "/routes/" + route.id + "/protection";
		await page.goto(path);
		await page.getByRole("button", { name: "Add filter", exact: true }).click();
		let dialog = page.getByRole("dialog", { name: "New filter", exact: true });
		await dialog.getByLabel("Name", { exact: true }).fill("Trusted sender");
		await dialog.getByLabel("Header name", { exact: true }).fill("x-sender");
		await dialog.getByLabel("Comparison value", { exact: true }).fill("provider");
		await dialog.getByText("Skip the rest", { exact: true }).click();
		await dialog.getByRole("button", { name: "Add group", exact: true }).click();
		const nested = dialog.locator("fieldset[data-condition-group]").last();
		await chooseOption(nested.getByRole("button", { name: /Match conditions/ }), "any");
		await nested.getByLabel("Header name", { exact: true }).fill("x-event");
		await chooseOption(nested.getByRole("button", { name: /Operator$/ }), "regex");
		await nested.getByLabel("Regular expression", { exact: true }).fill("(?=unsafe)");
		await expect(dialog.getByRole("button", { name: "Add filter", exact: true })).toBeDisabled();
		await nested.getByLabel("Regular expression", { exact: true }).fill("^purchase");
		await dialog.getByRole("button", { name: "Expression preview" }).click();
		await expect(dialog.getByRole("region", { name: "Request conditions" }).locator("pre")).toContainText("AND");
		await dialog.screenshot({ path: test.info().outputPath("request-conditions-mobile.png"), animations: "disabled" });
		await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await page.getByRole("button", { name: "Add filter", exact: true }).click();
		await page.getByRole("menuitem", { name: "Start from a template", exact: true }).click();
		await page.getByRole("option", { name: /Block browser-like clients/ }).click();
		await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Block browser-like clients");
		await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await closeToasts(page);
		await page.getByRole("button", { name: "Add rate limit", exact: true }).click();
		dialog = page.getByRole("dialog", { name: "New rate limit", exact: true });
		await dialog.getByLabel("Name", { exact: true }).fill("Route quota");
		await dialog.getByText("Rolling window", { exact: true }).click();
		await dialog.getByRole("textbox", { name: "Requests per window", exact: true }).fill("1");
		await dialog.getByRole("button", { name: "Add rate limit", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await expect(page.getByRole("grid", { name: "Rate limit rules", exact: true })).toContainText("Route quota");
		await page.getByRole("button", { name: "Test request", exact: true }).click();
		dialog = page.getByRole("dialog", { name: "Test request", exact: true });
		await dialog.getByRole("textbox", { name: /^Header 1 name/ }).fill("user-agent");
		await dialog.getByRole("textbox", { name: /^Header 1 value/ }).fill("Chrome/123");
		await expect(dialog.getByRole("region", { name: "Test result", exact: true })).toContainText("Blocked · 403");
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await page.evaluate(() => window.scrollTo(0, 0));
		await page.screenshot({ path: test.info().outputPath("request-protection-mobile.png"), fullPage: true, animations: "disabled" });
		expect((await page.request.post(endpoint.ingressUrl, { headers: { "user-agent": "Chrome/123" }, data: "fixture" })).status()).toBe(403);
		expect((await page.request.post(endpoint.ingressUrl, { headers: { "user-agent": "provider", "x-sender": "provider", "x-event": "purchase.created" }, data: "fixture" })).status(), "an allowed request reaches the route, which accepts it without a script").toBe(200);
		const limited = await page.request.post(endpoint.ingressUrl, { headers: { "user-agent": "provider" }, data: "fixture" });
		expect(limited.status()).toBe(429);
		expect(Number(limited.headers()["retry-after"])).toBeGreaterThan(0);
		await rowAction(page, "Actions for Block browser-like clients", "Delete filter");
		await page.getByRole("alertdialog", { name: "Delete Block browser-like clients?" }).getByRole("button", { name: "Cancel", exact: true }).click();
		await page.reload();
		await expect(page.getByRole("grid", { name: "Request filter rules", exact: true })).toContainText("Block browser-like clients");
		await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=events");
		await page.getByRole("list", { name: "Stored events", exact: true }).getByRole("link").first().click();
		await expect(page.getByRole("region", { name: "Request protection result", exact: true })).toContainText("Rate limit exceeded");
		await expect(page.getByRole("region", { name: "Request protection result", exact: true })).toContainText("Route quota");
		await page.getByRole("link", { name: "Back to events", exact: true }).click();
		const { ingressPolicy, newCondition } = await import("../../packages/contracts/src/ingress-policy.ts");
		const organization = await browserOrganization(page);
		const expensivePolicy = ingressPolicy.parse({
			enabled: true,
			rules: [
				{
					id: crypto.randomUUID(),
					name: "Expensive expression",
					enabled: true,
					action: "block",
					condition: {
						...newCondition(),
						header: "x-load",
						operator: "regex",
						value: "a?".repeat(100) + "a{100}b",
					},
				},
			],
		});
		expect((await page.request.put("/api/v1/organizations/" + organization + "/protection", { headers, data: { expectedVersion: 0, policy: expensivePolicy } })).status()).toBe(200);
		expect((await page.request.post(endpoint.ingressUrl, { headers: { "x-load": "a".repeat(8190) + "cb" }, data: "fixture" })).status()).toBe(403);
		const events = await (await page.request.get("/api/v1/events?endpointId=" + route.id)).json();
		await page.goto("/projects/" + project.id + "/routes/" + route.id + "?section=events&event=" + events.items[0].id);
		await expect(page.getByRole("region", { name: "Request protection result", exact: true })).toContainText("Protection evaluation limit");
	});
	test("request protection sorting uses handles on touch and keyboard and survives reload", async ({ page }) => {
		const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
		const { ingressPolicy, filterTemplates } = await import("../../packages/contracts/src/ingress-policy.ts");
		await ensureBrowserOwner(page);
		const organization = await browserOrganization(page);
		const path = "/organizations/" + organization + "/protection";
		const endpoint = "/api/v1/organizations/" + organization + "/protection";
		const rules = filterTemplates.map((template) => template.create());
		expect((await page.request.put(endpoint, { headers: commandHeaders(), data: { expectedVersion: 0, policy: ingressPolicy.parse({ enabled: true, rules }) } })).status()).toBe(200);
		await page.goto(path);
		const table = page.getByRole("grid", { name: "Request filter rules", exact: true });
		await expect(table.getByRole("row").nth(1)).toContainText(rules[0].name);
		const client = await page.context().newCDPSession(page);
		const first = table.getByRole("row").filter({ hasText: rules[0].name });
		const second = table.getByRole("row").filter({ hasText: rules[1].name });
		await second.scrollIntoViewIfNeeded();
		const start = await first.getByRole("button", { name: "Drag " + rules[0].name, exact: true }).boundingBox();
		const target = await second.boundingBox();
		expect(start).toBeTruthy();
		expect(target).toBeTruthy();
		const point = { x: start!.x + start!.width / 2, y: start!.y + start!.height / 2 };
		await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
		await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: point.x, y: target!.y + target!.height - 12 }] });
		await client.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
		await expect(table.getByRole("row").nth(1)).toContainText(rules[0].name);
		await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
		await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: point.x, y: target!.y + target!.height - 12 }] });
		await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		await expect(table.getByRole("row").nth(1)).toContainText(rules[1].name);

		const firstSaved = async () => (await (await page.request.get(endpoint)).json()).policy.rules[0].name;

		await expect.poll(firstSaved).toBe(rules[1].name);
		await page.reload();
		await expect(table.getByRole("row").nth(1)).toContainText(rules[1].name);
		await rowAction(page, "Actions for " + rules[0].name, "Move up");
		await expect.poll(firstSaved).toBe(rules[0].name);
		await rowAction(page, "Actions for " + rules[0].name, "Move down");
		await expect.poll(firstSaved).toBe(rules[1].name);
		const handle = table.getByRole("button", { name: "Drag " + rules[1].name, exact: true });
		await handle.focus();
		await page.keyboard.press("Enter");
		// Keyboard drag and drop moves focus through labelled drop positions; step down to the one after the next filter.
		const dropLabel = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");

		const afterFirst = new RegExp("^Insert (between|after) " + rules[0].name);

		await expect.poll(dropLabel).toMatch(/^Insert /);
		for (let step = 0; step < 6 && !afterFirst.test(await dropLabel()); step++) {
			const current = await dropLabel();
			await page.keyboard.press("ArrowDown");
			await expect.poll(dropLabel).not.toBe(current);
		}

		expect(await dropLabel()).toMatch(afterFirst);
		await page.keyboard.press("Enter");
		await expect(table.getByRole("row").nth(1)).toContainText(rules[0].name);
		await expect.poll(firstSaved).toBe(rules[0].name);
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.evaluate(() => window.scrollTo(0, 0));
		await page.screenshot({ path: test.info().outputPath("request-protection-desktop.png"), fullPage: true, animations: "disabled" });
	});

	test("request protection retries load failures and preserves a draft after conflicting saves", async ({ page }) => {
		const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
		await ensureBrowserOwner(page);
		const organization = await browserOrganization(page);
		let failLoad = true;
		let failSave = true;
		await page.route("**/api/v1/organizations/" + organization + "/protection", async (route) => {
			if (route.request().method() === "GET" && failLoad) {
				failLoad = false;
				await route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Synthetic protection outage", correlationId: "fixture" } } });
			} else if (route.request().method() === "PUT" && failSave) {
				failSave = false;
				await route.fulfill({ status: 409, json: { error: { code: "version_conflict", message: "Synthetic concurrent edit", correlationId: "fixture" } } });
			} else await route.continue();
		});
		await page.goto("/organizations/" + organization + "/protection");
		await expect(page.getByText("Request protection is unavailable.", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Try again", exact: true }).click();
		await page.getByRole("button", { name: "Start from a template", exact: true }).click();
		await page.getByRole("option", { name: /Block browser-like clients/ }).click();
		const dialog = page.getByRole("dialog", { name: "New filter", exact: true });
		await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
		const toast = page.getByRole("alertdialog", { name: "Couldn't save request protection", exact: true });
		await expect(toast).toContainText("Synthetic concurrent edit");
		await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Block browser-like clients");
		// On a phone the bottom toast covers the dialog footer, so dismiss it before retrying.
		await closeToasts(page);
		await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await expect(page.getByRole("grid", { name: "Request filter rules", exact: true })).toContainText("Block browser-like clients");
	});
	test("request protection inherits across resource pages and tests each draft without sending HTTP", async ({ page }) => {
		const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
		const { ingressPolicy, filterTemplates } = await import("../../packages/contracts/src/ingress-policy.ts");
		await ensureBrowserOwner(page);
		const headers = commandHeaders();
		const organization = await browserOrganization(page);
		const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: organization, name: "Protected workspace", slug: "protected-workspace" } })).json();
		const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Protected project", slug: "protected-project" } })).json();
		for (const [type, id] of [
			["organizations", organization],
			["workspaces", workspace.id],
			["projects", project.id],
		]) {
			const address = "/api/v1/" + type + "/" + id + "/protection";
			expect((await page.request.get(address)).status()).toBe(200);
			const policy = ingressPolicy.parse({ enabled: true, rules: [filterTemplates[0].create()] });
			expect((await page.request.put(address, { headers, data: { expectedVersion: 0, policy } })).status()).toBe(200);
			const result = await page.request.post(address + "/test", {
				headers,
				data: {
					policy,
					request: {
						method: "GET",
						path: "/",
						headers: { "sec-fetch-mode": "navigate" },
						bodySize: 0,
					},
				},
			});
			expect(result.status()).toBe(200);
			expect((await result.json()).blocked).toBe(true);
			await page.goto("/" + type + "/" + id + "/protection");
			await expect(page.getByRole("heading", { name: "Request protection", exact: true })).toBeVisible();
			if (type !== "organizations") await expect(page.getByRole("list", { name: /^Filters from / }).first()).toBeVisible();
		}

		await page.getByRole("link", { name: "Open request protection for Protected workspace", exact: true }).click();
		await expect(page).toHaveURL(new RegExp("workspaces/" + workspace.id + "/protection$"));
	});
	test("a filter and a rate limit can be tested in their editor before they are saved", async ({ page }) => {
		const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
		await ensureBrowserOwner(page);
		const organization = await browserOrganization(page);
		await page.goto("/organizations/" + organization + "/protection");
		await page.getByRole("button", { name: "Add filter", exact: true }).click();
		let dialog = page.getByRole("dialog", { name: "New filter", exact: true });
		await dialog.getByRole("button", { name: "Test this filter", exact: true }).click();
		await expect(dialog.getByText("Complete the rule above to test it.")).toBeVisible();
		await chooseOption(dialog.getByRole("button", { name: /Request field$/ }), "path");
		await dialog.getByLabel("Comparison value", { exact: true }).fill("/admin");
		const result = dialog.getByRole("region", { name: "Test result", exact: true });
		await expect(result).toContainText("This filter doesn't match the request.");
		await expect(result).toContainText("Allowed");
		const tried = dialog.getByRole("region", { name: "Test this filter", exact: true });
		await tried.getByLabel("Path", { exact: true }).fill("/admin");
		await expect(result).toContainText("This filter matches and blocks the request.");
		await expect(result).toContainText("Blocked · 403");
		// Headers and body size are part of the example request too.
		await tried.getByRole("button", { name: "Add header", exact: true }).click();
		await tried.getByRole("textbox", { name: "Header 2 name", exact: true }).fill("x-extra");
		await tried.getByRole("textbox", { name: "Header 2 value", exact: true }).fill("1");
		await tried.getByRole("button", { name: "Remove header x-extra", exact: true }).click();
		await expect(tried.getByRole("textbox", { name: "Header 2 name", exact: true })).toHaveCount(0);
		await tried.getByLabel("Body size (bytes)", { exact: true }).fill("512");
		await tried.getByLabel("Body size (bytes)", { exact: true }).blur();
		await expect(result).toContainText("This filter matches and blocks the request.");
		await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await dialog.screenshot({ path: test.info().outputPath("filter-test-mobile.png"), animations: "disabled" });
		const stored = await (await page.request.get("/api/v1/organizations/" + organization + "/protection", { headers: commandHeaders() })).json();
		expect(stored.policy.rules, "testing stores nothing").toEqual([]);

		// A failed check says so, and the next change of the request checks again.
		await page.route("**/protection/test", (route) => route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Synthetic test outage", correlationId: "fixture" } } }));
		await tried.getByLabel("Path", { exact: true }).fill("/other");
		await expect(result).toContainText("Synthetic test outage");
		await page.unroute("**/protection/test");
		await tried.getByLabel("Path", { exact: true }).fill("/admin");
		await expect(result).toContainText("This filter matches");
		await tried.getByRole("button", { name: "Test this filter", exact: true }).click();
		await expect(result).toHaveCount(0);
		await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

		await page.getByRole("button", { name: "Add rate limit", exact: true }).click();
		dialog = page.getByRole("dialog", { name: "New rate limit", exact: true });
		await dialog.getByRole("button", { name: "Test this rate limit", exact: true }).click();
		await expect(dialog.getByRole("region", { name: "Test result", exact: true })).toContainText("the first 20 are accepted; the next gets a 429 and can retry after 1 second.");
	});
	test("request protection editors validate field-specific conditions and conditional token buckets", async ({ page }) => {
		// Long flow on a phone viewport: it takes about 30 s, the default limit.
		test.slow();
		const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
		await ensureBrowserOwner(page);
		await page.goto("/organizations/" + (await browserOrganization(page)) + "/protection");
		await page.getByRole("button", { name: "Add filter", exact: true }).click();
		let dialog = page.getByRole("dialog", { name: "New filter", exact: true });
		await dialog.getByLabel("Name", { exact: true }).fill("Header membership");
		await dialog.getByLabel("Header name", { exact: true }).fill("invalid header");
		await expect(dialog.getByText("Use a valid header name", { exact: true })).toBeVisible();
		await dialog.getByLabel("Header name", { exact: true }).fill("x-kind");
		await chooseOption(dialog.getByRole("button", { name: /Operator$/ }), "in");
		await dialog.getByLabel("Values (one per line)", { exact: true }).fill("purchase\nrefund");
		await dialog.getByText("Ignore case", { exact: true }).tap();
		await dialog.getByRole("button", { name: "Add group", exact: true }).click();
		const nested = dialog.locator("fieldset[data-condition-group]").last();
		await nested.getByRole("checkbox", { name: "Negate this group", exact: true }).press("Space");
		await chooseOption(nested.getByRole("button", { name: /Request field$/ }), "body_size");
		await chooseOption(nested.getByRole("button", { name: /Operator$/ }), "gt");
		await nested.getByRole("textbox", { name: "Comparison size (bytes)", exact: true }).fill("1024");
		await chooseOption(nested.getByRole("button", { name: /Operator$/ }), "gte");
		await expect(nested.getByRole("textbox", { name: "Comparison size (bytes)", exact: true })).toHaveValue(/^1,?024$/);
		await nested.getByRole("button", { name: "Add condition", exact: true }).click();
		const extra = nested.locator("fieldset[data-condition-id]").last();
		await chooseOption(extra.getByRole("button", { name: /Request field$/ }), "method");
		await chooseOption(extra.getByRole("button", { name: /Method$/ }), "GET");
		await extra.getByRole("button", { name: "Remove condition", exact: true }).click();
		await nested.getByRole("button", { name: "Remove group", exact: true }).click();
		await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await rowAction(page, "Actions for Header membership", "Edit");
		dialog = page.getByRole("dialog", { name: "Edit filter", exact: true });
		await chooseOption(dialog.getByRole("button", { name: /Operator$/ }), "present");
		await expect(dialog.getByLabel("Values (one per line)", { exact: true })).toHaveCount(0);
		await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await page.getByRole("grid", { name: "Request filter rules", exact: true }).getByRole("switch", { name: "Header membership on", exact: true }).press("Space");
		// Wait for the toggle's toast, so it is closed and doesn't cover the next button on a phone.
		await expect(page.getByRole("alertdialog", { name: "Header membership turned off", exact: true })).toBeVisible();
		await closeToasts(page);
		await page.getByRole("button", { name: "Add rate limit", exact: true }).click();
		dialog = page.getByRole("dialog", { name: "New rate limit", exact: true });
		await dialog.getByLabel("Name", { exact: true }).fill("Conditional bucket");
		await dialog.getByRole("textbox", { name: "Refill requests", exact: true }).fill("10");
		await dialog.getByRole("textbox", { name: "Interval (seconds)", exact: true }).fill("30");
		await dialog.getByRole("textbox", { name: "Burst size", exact: true }).fill("5");
		await dialog.getByText("Per route", { exact: true }).click();
		await chooseOption(dialog.getByRole("button", { name: /Requests to count$/ }), "matching");
		await chooseOption(dialog.getByRole("button", { name: /Request field$/ }), "path");
		await chooseOption(dialog.getByRole("button", { name: /Operator$/ }), "starts_with");
		await dialog.getByLabel("Comparison value", { exact: true }).fill("/hooks");
		await dialog.getByRole("button", { name: "Add rate limit", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await rowAction(page, "Actions for Conditional bucket", "Edit");
		dialog = page.getByRole("dialog", { name: "Edit rate limit", exact: true });
		await dialog.getByText("Fixed window", { exact: true }).click();
		await chooseOption(dialog.getByRole("button", { name: /Requests to count$/ }), "all");
		await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await page.getByRole("button", { name: "Test request", exact: true }).click();
		dialog = page.getByRole("dialog", { name: "Test request", exact: true });
		await chooseOption(dialog.getByRole("button", { name: /Method$/ }), "GET");
		await dialog.getByLabel("Path", { exact: true }).fill("hooks/example");
		await expect(dialog.getByText("Start the path with /.", { exact: true })).toBeVisible();
		await dialog.getByLabel("Path", { exact: true }).fill("/hooks/example");
		await expect(dialog.getByRole("region", { name: "Test result", exact: true })).toContainText("Allowed");
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await page.getByRole("grid", { name: "Rate limit rules", exact: true }).getByRole("switch", { name: "Conditional bucket on", exact: true }).press("Space");

		await rowAction(page, "Actions for Header membership", "Delete filter");
		await clickPastToasts(page, page.getByRole("alertdialog", { name: "Delete Header membership?" }).getByRole("button", { name: "Delete filter", exact: true }));
		// The toast arrives once the delete is saved; close it only after that, or it covers the next dialog.
		await expect(page.getByRole("alertdialog", { name: "Deleted Header membership" })).toBeVisible();
		await closeToasts(page);
		await rowAction(page, "Actions for Conditional bucket", "Delete rate limit");
		await clickPastToasts(page, page.getByRole("alertdialog", { name: "Delete Conditional bucket?" }).getByRole("button", { name: "Delete rate limit", exact: true }));
		await expect(page.getByRole("grid", { name: "Request filter rules", exact: true })).toHaveCount(0);
		await expect(page.getByRole("grid", { name: "Rate limit rules", exact: true })).toHaveCount(0);
	});
});

test("instance shared-code pages are absent without weakening customer inheritance", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const me = await (await page.request.get("/api/v1/me")).json();
	await page.goto("/organizations");
	await expect(page.getByRole("navigation", { name: "Instance navigation", exact: true })).toBeVisible();
	await expect(page.getByRole("link", { name: "Shared code", exact: true })).toHaveCount(0);
	await page.goto("/code/instance/" + me.instanceId);
	await expect(page.getByRole("heading", { name: "Page not found", exact: true })).toBeVisible();
});

test("cancelling a pending project invitation removes its grant without adding a member", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Invitation cancellation", slug: "invitation-cancellation" } })).json();
	await page.goto("/projects/" + project.id + "/members");
	await page.getByRole("button", { name: "Invite member", exact: true }).click();
	const inviteDialog = page.getByRole("dialog", { name: "Invite to Invitation cancellation", exact: true });
	await inviteDialog.getByLabel("Email address").fill("cancelled-reviewer@example.test");
	await inviteDialog.getByRole("button", { name: "Send invitation", exact: true }).click();
	await expect(inviteDialog).toHaveCount(0);
	await page.getByRole("tab", { name: /^Invited/ }).click();
	const pending = page.getByRole("grid", { name: "Pending invitations", exact: true });
	await expect(pending).toContainText("cancelled-reviewer@example.test");
	const cancelled = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().includes("/api/v1/invitations/"));
	await rowAction(page, "Actions for cancelled-reviewer@example.test", "Revoke invitation");
	await page.getByRole("alertdialog", { name: "Revoke the invitation for cancelled-reviewer@example.test?" }).getByRole("button", { name: "Revoke invitation", exact: true }).click();
	expect((await cancelled).status()).toBe(200);
	await expect(pending).toHaveCount(0);
	await page.reload();
	await expect(page.getByRole("grid", { name: "Pending invitations", exact: true })).toHaveCount(0);
	await expect(page.getByRole("main")).not.toContainText("cancelled-reviewer@example.test");
});

test("removing a member confirms with a toast that offers Undo", async ({ page }) => {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const project = await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name: "Member removal", slug: "member-removal" } })).json();
	const { database } = await import("../../packages/domain/src/db.ts");
	const pool = database(process.env.DATABASE_URL!);
	try {
		await pool.query('INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt") VALUES($1,$2,$3,true,clock_timestamp(),clock_timestamp()) ON CONFLICT DO NOTHING', ["removal-reviewer", "Removal reviewer", "removal-reviewer@example.test"]);
		await pool.query("INSERT INTO payloadbay.admission(installation_id,user_id,active) SELECT installation_id,$1,true FROM payloadbay.admission LIMIT 1 ON CONFLICT DO NOTHING", ["removal-reviewer"]);
	} finally {
		await pool.end();
	}

	expect(
		(
			await page.request.put("/api/v1/members", {
				headers,
				data: {
					scope: { type: "project", id: project.id },
					userId: "removal-reviewer",
					role: "custom",
					permissions: ["metadata.read"],
				},
			})
		).status(),
	).toBe(200);
	await page.goto("/projects/" + project.id + "/members");
	await rowAction(page, "Actions for Removal reviewer", "Remove from Member removal");
	const removed = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().endsWith("/api/v1/members"));
	await page.getByRole("alertdialog", { name: "Remove Removal reviewer from Member removal?" }).getByRole("button", { name: "Remove", exact: true }).click();
	expect((await removed).status()).toBe(200);
	const toast = page
		.getByRole("region", { name: /notifications?\.$/ })
		.getByRole("alertdialog")
		.filter({ hasText: "Removal reviewer was removed from Member removal" });
	await expect(toast).toBeVisible();
	await expect(toast.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
});

/** The workspace and three projects the number-shortcut tests pick between. */
async function numberedProjects(page: Page) {
	const { ensureBrowserOwner, commandHeaders } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	const headers = commandHeaders();
	const workspace = await (await page.request.post("/api/v1/workspaces", { headers, data: { parentId: await browserOrganization(page), name: "Numbered spaces", slug: "numbered-spaces" } })).json();
	const projects = [];
	for (const name of ["Quick alpha", "Quick beta", "Quick gamma"]) projects.push(await (await page.request.post("/api/v1/projects", { headers, data: { parentId: workspace.id, name, slug: name.toLowerCase().replace(" ", "-") } })).json());

	return projects as { id: string; name: string }[];
}

test("Alt or Ctrl plus a number opens that result in the search palette", async ({ page }) => {
	const projects = await numberedProjects(page);
	await page.goto("/account");
	await expect(page.getByRole("heading", { name: "Account settings", exact: true })).toBeVisible();
	await page.keyboard.press("ControlOrMeta+K");
	const search = page.getByRole("dialog", { name: "Search pages and resources", exact: true });
	await search.getByRole("searchbox", { name: "Search pages and resources", exact: true }).fill("Quick beta");
	await expect(search.getByRole("menuitem").first()).toContainText("Quick beta");
	const second = await search.getByRole("menuitem").nth(1).innerText();
	expect(second).toContain("Quick beta");
	const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
	await page.keyboard.press((mac ? "Control" : "Alt") + "+2");
	await expect(search).toHaveCount(0);
	await expect(page).toHaveURL(new RegExp("/projects/" + projects[1].id + "/"));
});

test("the number hints show on unfocused rows without hovering, in the palette and the scope switcher", async ({ page }) => {
	const projects = await numberedProjects(page);
	await page.goto("/projects/" + projects[0].id);
	await expect(page.getByRole("heading", { name: "Quick alpha", exact: true })).toBeVisible();
	await page.keyboard.press("ControlOrMeta+K");
	const search = page.getByRole("dialog", { name: "Search pages and resources", exact: true });
	await search.getByRole("searchbox", { name: "Search pages and resources", exact: true }).fill("Quick");
	await expect(search.getByRole("menuitem").nth(2)).toBeVisible();
	await expect(search.getByRole("menuitem").nth(1).getByTestId("shortcut-hint")).toBeVisible();
	await expect(search.getByRole("menuitem").nth(1).getByTestId("shortcut-hint")).toContainText("2");
	await page.keyboard.press("Escape");
	await page.getByRole("navigation", { name: "Breadcrumbs", exact: true }).getByRole("button", { name: "Switch project", exact: true }).click();
	const results = page.getByRole("menu", { name: "Switch project results", exact: true });
	await expect(results.getByRole("menuitem").nth(2).getByTestId("shortcut-hint")).toBeVisible();
});

test("typing a digit in the search palette still types it", async ({ page }) => {
	const projects = await numberedProjects(page);
	await page.goto("/projects/" + projects[0].id);
	await expect(page.getByRole("heading", { name: "Quick alpha", exact: true })).toBeVisible();
	await page.keyboard.press("ControlOrMeta+K");
	const search = page.getByRole("dialog", { name: "Search pages and resources", exact: true });
	const field = search.getByRole("searchbox", { name: "Search pages and resources", exact: true });
	await field.press("2");
	await expect(field).toHaveValue("2");
	await expect(search).toBeVisible();
	await expect(page).toHaveURL(new RegExp("/projects/" + projects[0].id + "$"));
});

test("Alt or Ctrl plus a number picks that entry in the scope switcher", async ({ page }) => {
	const projects = await numberedProjects(page);
	const mac = await page.goto("/projects/" + projects[0].id).then(() => page.evaluate(() => /mac/i.test(navigator.platform)));
	for (const position of [3, 1]) {
		await page.getByRole("navigation", { name: "Breadcrumbs", exact: true }).getByRole("button", { name: "Switch project", exact: true }).click();
		const results = page.getByRole("menu", { name: "Switch project results", exact: true });
		const target = await results
			.getByRole("menuitem")
			.nth(position - 1)
			.locator("span.flex-1")
			.innerText();
		await page.keyboard.press((mac ? "Control" : "Alt") + "+" + position);
		await expect(page.getByRole("heading", { level: 1, name: target, exact: true })).toBeVisible();
		await expect(results).toHaveCount(0);
	}
});

test("the question mark opens the shortcut help and Escape closes it", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.goto("/account");
	await expect(page.getByRole("heading", { name: "Account settings", exact: true })).toBeVisible();
	await page.keyboard.press("?");
	const help = page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true });
	await expect(help).toBeVisible();
	await expect(help.getByRole("grid", { name: "Keyboard shortcuts", exact: true })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(help).toHaveCount(0);
});

test("the question mark types into a text field instead of opening the help", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.goto("/account");
	const name = page.locator("main").getByRole("textbox").first();
	await name.focus();
	await page.keyboard.press("End");
	await page.keyboard.press("?");
	await expect(name).toHaveValue(/\?$/);
	await expect(page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true })).toHaveCount(0);
});

test("with single-key shortcuts off the question mark does nothing and the account menu still opens the help", async ({ page }) => {
	const { ensureBrowserOwner } = await import("../helpers/browser-auth.ts");
	await ensureBrowserOwner(page);
	await page.goto("/account");
	const setting = page.getByRole("switch", { name: "Single-key shortcuts", exact: true });
	await expect(setting).toBeChecked();
	await page.locator("label").filter({ has: setting }).click();
	await expect(setting).not.toBeChecked();
	expect(await page.evaluate(() => window.localStorage.getItem("payloadbay:single-key-shortcuts"))).toBe("false");
	await page.locator("main").click({ position: { x: 1, y: 1 } });
	await page.keyboard.press("?");
	const help = page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true });
	await expect(help).toHaveCount(0);
	await page.reload();
	await expect(setting).not.toBeChecked();
	await page.getByRole("button", { name: "Account menu", exact: true }).click();
	await page.getByRole("menuitem", { name: "Keyboard shortcuts", exact: true }).click();
	await expect(help).toBeVisible();
	await page.keyboard.press("Escape");
	await page.keyboard.press("ControlOrMeta+K");
	await expect(page.getByRole("dialog", { name: "Search pages and resources", exact: true })).toBeVisible();
});
