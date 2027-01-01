import { test, expect } from "bun:test";
import { craneCommands, craneDisplayName, craneImage, craneServerUrl, craneServesNote } from "../../apps/web/src/app/lib/crane.ts";

test("the Crane server URL uses 127.0.0.1 for plain HTTP on this machine, because Crane refuses localhost", () => {
	expect(craneServerUrl("http://localhost:3000")).toBe("http://127.0.0.1:3000");
	expect(craneServerUrl("http://payloadbay.localhost:3320")).toBe("http://127.0.0.1:3320");
	expect(craneServerUrl("http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
	expect(craneServerUrl("http://[::1]:3000")).toBe("http://[::1]:3000");
	expect(craneServerUrl("https://localhost:8443")).toBe("https://localhost:8443");
	expect(craneServerUrl("https://payloadbay.example.com")).toBe("https://payloadbay.example.com");
});

test("start commands carry the server and token, and a placeholder when the token isn't known", () => {
	const unix = craneCommands("unix", { server: "http://127.0.0.1:3000", token: "pabc_abc" });
	expect(unix.install?.code).toBe("brew install payloadbay/tap/crane");
	expect(unix.run.code).toBe("export PAYLOADBAY_URL=http://127.0.0.1:3000\nexport PAYLOADBAY_CRANE_TOKEN=pabc_abc\ncrane");

	const docker = craneCommands("docker", { server: "https://payloadbay.example.com" });
	expect(docker.run.code).toContain("PAYLOADBAY_CRANE_TOKEN=<your Crane token>");
	expect(docker.run.code).toContain(craneImage);
	expect(docker.run.code).not.toContain("PAYLOADBAY_CRANE_TARGET");

	const compose = craneCommands("compose", { server: "https://payloadbay.example.com", token: "pabc_abc" });
	expect(compose.run.language).toBe("yaml");
	expect(compose.run.code).toContain("PAYLOADBAY_CRANE_TOKEN: ${PAYLOADBAY_CRANE_TOKEN}");
	expect(compose.run.code).not.toContain("pabc_abc");
	expect(compose.extra?.code).toBe("PAYLOADBAY_CRANE_TOKEN=pabc_abc");

	const windows = craneCommands("windows", { server: "https://payloadbay.example.com", token: "pabc_abc", fallbackTarget: "http://127.0.0.1:3000/webhooks" });
	expect(windows.install?.code.split("\n")[0]).toBe("winget install --exact --id PayloadBay.Crane");
	expect(windows.run.code).toEndWith("\ncrane");
	expect(windows.run.code).toContain("$env:PAYLOADBAY_CRANE_TARGET = 'http://127.0.0.1:3000/webhooks'");
});

test("a Crane without a name is called after its only target", () => {
	const target = {
		id: "t",
		name: "Stripe handler",
		deliveryUrl: null,
		groupId: "g",
		groupName: "Stripe",
	};
	expect(craneDisplayName({ name: "My laptop", targets: [target] })).toBe("My laptop");
	expect(craneDisplayName({ name: null, targets: [target] })).toBe("Crane for Stripe handler");
	expect(craneDisplayName({ name: null, targets: [target, { ...target, id: "u" }] })).toBe("Unnamed Crane");
});

test("the Crane pages sit under Destinations in the breadcrumb", async () => {
	const { extraPageLabel } = await import("../../apps/web/src/app/components/shell/route-labels.ts");
	expect(extraPageLabel("/projects/p1/targets/cranes/new")).toEqual({ label: "Connect a Crane", parent: { label: "Destinations", href: "/projects/p1/targets" } });
	expect(extraPageLabel("/projects/p1/targets/cranes/c1")).toEqual({ label: "Crane", parent: { label: "Destinations", href: "/projects/p1/targets" } });
	expect(extraPageLabel("/projects/p1/targets")).toBeUndefined();
});

test("the note after adding targets to a Crane follows its real connection state", () => {
	expect(craneServesNote("connected")).toBe("It receives events from the Crane's next heartbeat.");
	expect(craneServesNote("never_connected")).toBe("It receives events once the Crane connects.");
	expect(craneServesNote("disconnected", 2)).toBe("They receive events once the Crane reconnects.");
	for (const state of ["never_connected", "disconnected"] as const) expect(craneServesNote(state)).not.toContain("running");
});
