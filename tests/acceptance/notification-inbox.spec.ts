import { test, expect } from "../helpers/browser-test.ts";
import { ensureBrowserOwner, commandHeaders } from "../helpers/browser-auth.ts";
import { resetBrowserData } from "../helpers/browser-data.ts";
import { database } from "../../packages/domain/src/db.ts";
import { reconcileCondition } from "../../packages/domain/src/notifications.ts";

test.beforeEach(resetBrowserData);

test("U180 U181 notification attention describes severity and follows real scoped producer changes", async ({ page }) => {
	await ensureBrowserOwner(page);
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const created = await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId: workspace.id, name: "Notification attention", slug: "notification-attention" } });
	expect(created.status()).toBe(200);
	const project = await created.json();
	await page.goto(`/projects/${project.id}`);
	const attention = page.getByRole("button", { name: "Inbox", exact: true });
	await attention.click();
	const initial = page.getByRole("dialog", { name: "Inbox", exact: true });
	await initial.getByRole("button", { name: "Dismiss notification Scripts run under gVisor (runsc) containment", exact: true }).click();
	await initial.getByRole("button", { name: "Close inbox", exact: true }).click();
	await expect(attention).toHaveAccessibleDescription("No active notifications.");
	const pool = database(process.env.DATABASE_URL!);
	try {
		for (const [index, severity] of (["info", "warning", "critical"] as const).entries()) {
			await reconcileCondition(pool, {
				key: `fixture-${severity}`,
				revision: "1",
				kind: "delivery.failure-threshold",
				scope: { type: "project", id: project.id },
				subject: `Fixture ${severity} condition`,
				severity,
				active: true,
			});
			await expect(attention).toHaveAccessibleDescription(`${index + 1} active notification${index === 0 ? "" : "s"}. Highest severity: ${severity}.`);
			await expect(attention.getByLabel("Active notification count")).toHaveText(String(index + 1));
		}

		for (const [index, severity] of (["critical", "warning", "info"] as const).entries()) {
			await attention.click();
			const dialog = page.getByRole("dialog", { name: "Inbox", exact: true });
			await dialog.getByRole("button", { name: `Dismiss notification Fixture ${severity} condition`, exact: true }).click();
			await expect(dialog.getByRole("button", { name: `Fixture ${severity} condition`, exact: true })).toHaveCount(0);
			await dialog.getByRole("button", { name: "Close inbox", exact: true }).click();
			await expect(dialog).toHaveCount(0);
			const remaining = 2 - index;
			await expect(attention).toHaveAccessibleDescription(remaining === 0 ? "No active notifications." : `${remaining} active notification${remaining === 1 ? "" : "s"}. Highest severity: ${index === 0 ? "warning" : "info"}.`);
		}
	} finally {
		await pool.end();
	}
});

test("UX72 notification snooze persists after navigation and returns after expiry", async ({ page }) => {
	await ensureBrowserOwner(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/");
	await page.getByRole("button", { name: "Inbox", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Inbox", exact: true });
	const subject = "Scripts run under gVisor (runsc) containment";
	await expect(dialog.getByRole("button", { name: subject, exact: true })).toBeVisible();
	const snooze = dialog.getByRole("button", { name: "Snooze notification " + subject });
	// Snooze is a labelled menu button now; it must stay inside the mobile viewport.
	await expect(snooze).toHaveText("Snooze");
	await expect
		.poll(async () => {
			const box = await snooze.boundingBox();

			return box !== null && box.x >= 0 && box.x + box.width <= 390;
		})
		.toBe(true);
	await page.screenshot({ path: "/tmp/pab-mobile-review-notifications.png", animations: "disabled" });
	await dialog.getByRole("button", { name: subject, exact: true }).click();
	await expect(dialog).toContainText("Configured mode:");
	await snooze.click();
	await page.screenshot({ path: "/tmp/pab-mobile-review-snooze.png", animations: "disabled" });
	await page
		.getByRole("menu", { name: "Snooze notification " + subject, exact: true })
		.getByRole("menuitem", { name: "1 hour", exact: true })
		.click();
	await expect(dialog.getByRole("button", { name: subject, exact: true })).toHaveCount(0);
	await page.reload();
	await page.getByRole("button", { name: "Inbox", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "Inbox", exact: true })).toContainText("No active notifications.");
	const pool = database(process.env.DATABASE_URL!);
	try {
		await pool.query("UPDATE payloadbay.notification_recipient_state SET snoozed_until=clock_timestamp()-interval '1 second' WHERE snoozed_until IS NOT NULL");
	} finally {
		await pool.end();
	}

	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.reload();
	await page.getByRole("button", { name: "Inbox", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "Inbox", exact: true }).getByRole("button", { name: subject, exact: true })).toBeVisible();
});

test("a failure alert in the inbox names the routes, destinations and first failure and links to the failed events", async ({ page }) => {
	await ensureBrowserOwner(page);
	const workspace = (await (await page.request.get("/api/v1/workspaces")).json())[0];
	const created = await page.request.post("/api/v1/projects", { headers: commandHeaders(), data: { parentId: workspace.id, name: "Alert details", slug: "alert-details" } });
	const project = await created.json();
	const route = { id: crypto.randomUUID(), name: "Orders" };
	const subject = "Alert details: 5 deliveries failed in 15 minutes";
	const pool = database(process.env.DATABASE_URL!);
	try {
		await reconcileCondition(pool, {
			key: "fixture-details",
			revision: "1",
			kind: "delivery.failure-threshold",
			scope: { type: "project", id: project.id },
			subject,
			severity: "warning",
			active: true,
			data: {
				threshold: 5,
				observedCount: 5,
				windowSeconds: 900,
				deliveries: 5,
				scriptRuns: 0,
				firstFailureAt: "2026-01-02T10:03:00.000Z",
				eventsFrom: "2026-01-02T10:00:00.000Z",
				eventsTo: "2026-01-02T10:15:00.000Z",
				routes: [route],
				routeCount: 1,
				destinations: ["Billing", "Archive", "Search"],
				destinationCount: 5,
			},
		});
	} finally {
		await pool.end();
	}

	await page.goto(`/projects/${project.id}`);
	await page.getByRole("button", { name: "Inbox", exact: true }).click();
	const inbox = page.getByRole("dialog", { name: "Inbox", exact: true });
	await inbox.getByRole("button", { name: subject, exact: true }).click();
	await expect(inbox.getByText(/^Orders · Billing, Archive, Search and 2 more · first failure /)).toBeVisible();
	const link = inbox.getByRole("link", { name: "View failed events" });
	await expect(link).toHaveAttribute("href", new RegExp(`^/projects/${project.id}/events\\?tab=attention&range=custom&from=\\d+&to=\\d+&route=${route.id}$`));
	await link.click();
	await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/events\\?`));
});
