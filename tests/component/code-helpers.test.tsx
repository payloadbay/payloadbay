import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, render, act } from "../helpers/component.ts";
import { ToastHost } from "@lib/feedback";
import { HelperImportPicker } from "@components/helper-import-picker";
import { ScriptingGuide, scriptingDocsUrl } from "@components/scripting-guide";
import { defaultFlow, type FlowDefinition } from "@contracts/flow";
import { exampleRequest, matches, missingPath, readPath, requestScope, resultLine, runFlow, templateIssue, templateValue, type FlowScope } from "@components/flow/flow-run";

const original = globalThis.fetch;

afterEach(async () => {
	globalThis.fetch = original;
	await cleanup();
});

type Call = { method: string; path: string; body: unknown };

/** Answers API calls from the handler and records each call. */
function mockApi(handler: (call: Call) => { status?: number; json?: unknown }) {
	const calls: Call[] = [];
	globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
		const call = {
			method: init.method ?? "GET",
			path: String(input).replace(/^.*\/api\/v1/, ""),
			body: init.body ? JSON.parse(String(init.body)) : undefined,
		};
		calls.push(call);
		const answer = handler(call);

		return new Response(JSON.stringify(answer.json ?? {}), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;

	return calls;
}

const failure = (code: string, message: string) => ({ error: { code, message, correlationId: "fixture" } });

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

const text = () => document.body.textContent ?? "";

function button(name: string) {
	const found = [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === name);
	assert.ok(found, "No button " + name);

	return found;
}

async function press(element: Element) {
	await act(async () => {
		element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }));
		element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", button: 0 }));
		(element as HTMLElement).click();
	});
	await settle();
}

async function pick(label: string, option: string) {
	const trigger = document.querySelector(`[aria-label='${label}'] button, button[aria-label*='${label}']`) ?? [...document.querySelectorAll("button")].find((item) => item.closest(`[aria-label='${label}']`));
	assert.ok(trigger, "No select " + label);
	await press(trigger);
	const found = [...document.querySelectorAll("[role=option]")].find((item) => item.textContent?.includes(option));
	assert.ok(found, "No option " + option);
	await press(found);
}

test("the code guide opens with its samples and links to the full guide", async () => {
	await render(<ScriptingGuide />);
	await press(button("Code guide"));
	assert.match(text(), /ctx\.continue\(\)/);
	assert.match(text(), /import \{ describe \} from "@shared\/DemoHelpers"/);
	assert.match(text(), /ctx\.secrets\.NAME/);
	assert.equal(document.querySelector("a[target=_blank]")?.getAttribute("href"), scriptingDocsUrl);
});

test("the helper picker lists helpers, retries a failed load, and inserts the chosen exports", async () => {
	let listFails = true;
	const imported: [string, string, string][] = [];
	const calls = mockApi((call) => {
		if (call.path.startsWith("/shared-code?"))
			return listFails
				? { status: 503, json: failure("unavailable", "Synthetic outage") }
				: {
						json: [
							{
								id: "h-1",
								name: "Greeting",
								scope: { type: "workspace" },
								createdAt: new Date().toISOString(),
							},
						],
					};
		if (call.path === "/shared-code/h-1")
			return {
				json: {
					id: "h-1",
					name: "Greeting",
					scope: { type: "workspace" },
					exports: ["hello", "bye"],
				},
			};
		if (call.path === "/shared-code/h-1/import") return { json: { body: 'import { hello } from "@shared/Greeting";\nreturn {};', name: "Greeting", revisionId: "rev-1" } };

		return { status: 404, json: failure("not_found", "Not found") };
	});
	await render(
		<>
			<ToastHost />
			<HelperImportPicker scope={{ type: "project", id: "p-1" }} body='return {};' onImport={(...args) => imported.push(args)} />
		</>,
	);
	await press(button("Import helper"));
	assert.match(text(), /Couldn't load helpers\. Synthetic outage/);
	assert.equal(calls[0].path, "/shared-code?scopeType=project&scopeId=p-1");

	listFails = false;
	await press(button("Try again"));
	assert.doesNotMatch(text(), /Couldn't load helpers/);

	await pick("Helper revision", "Greeting");
	assert.ok(calls.some((call) => call.path === "/shared-code/h-1"));
	assert.match(text(), /Exports/);

	await press(button("Insert import"));
	const posted = calls.find((call) => call.path === "/shared-code/h-1/import");
	assert.deepEqual(posted, { method: "POST", path: "/shared-code/h-1/import", body: { scope: { type: "project", id: "p-1" }, body: "return {};", exports: ["hello", "bye"] } });
	assert.equal(imported.length, 1);
	assert.deepEqual(imported[0].slice(1), ["Greeting", "rev-1"]);
	assert.match(imported[0][0], /import \{ hello \} from "@shared\/Greeting";/);
});

test("the helper picker says when there are no helpers", async () => {
	mockApi(() => ({ json: [] }));
	await render(<HelperImportPicker scope={{ type: "workspace", id: "w-1" }} body='' onImport={() => undefined} />);
	await press(button("Import helper"));
	assert.match(text(), /No helpers yet/);
});

test("the helper picker reports a helper or import that fails, retries the import and keeps the chosen exports", async () => {
	let helperFails = true;
	let importFails = true;
	const imported: string[] = [];
	const calls = mockApi((call) => {
		if (call.path.startsWith("/shared-code?")) return { json: [{ id: "h-2", name: "Format", scope: { type: "custom" } }] };
		if (call.path === "/shared-code/h-2")
			return helperFails
				? { status: 500, json: failure("broken", "Helper broke") }
				: {
						json: {
							id: "h-2",
							name: "Format",
							scope: { type: "custom" },
							exports: ["money", "date"],
						},
					};

		return importFails ? { status: 500, json: failure("broken", "Import broke") } : { json: { body: 'import { date } from "@shared/Format";', name: "Format", revisionId: "rev-2" } };
	});
	await render(
		<>
			<ToastHost />
			<HelperImportPicker scope={{ type: "workspace", id: "w-1" }} body='' onImport={(_body, name) => imported.push(name)} />
		</>,
	);
	await press(button("Import helper"));
	await pick("Helper revision", "Format");
	assert.match(text(), /Couldn't open that helper/);
	assert.match(text(), /Helper broke/);

	helperFails = false;
	await pick("Helper revision", "Format");
	await pick("Helper exports", "money");
	await act(async () => void document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
	await settle();
	await press(button("Insert import"));
	assert.match(text(), /Couldn't add the import/);
	assert.deepEqual(calls.at(-1)?.body, { scope: { type: "workspace", id: "w-1" }, body: "", exports: ["date"] });

	importFails = false;
	const retry = [...document.querySelectorAll("button")].filter((item) => item.textContent?.trim() === "Try again").at(-1);
	assert.ok(retry, "No Try again in the toast");
	await press(retry);
	assert.deepEqual(imported, ["Format"]);

	await press(button("Import helper"));
	await act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
	const dialog = document.querySelector("[role=dialog]");
	await act(async () => void dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
	await settle();
});

const scope: FlowScope = { ...requestScope(exampleRequest().payload!), data: { count: 2 } };

test("template helpers read paths, fill in text, name missing paths and explain previews that need a test", () => {
	assert.equal(readPath(scope, "body.data.order.id"), "ord_1001");
	assert.equal(readPath(scope, "body.data.order.items[0]"), undefined);
	assert.equal(readPath({ list: [1, 2] }, "list.first"), undefined);
	assert.equal(readPath({ list: [1, 2] }, "list[1]"), 2);
	assert.equal(templateValue(scope, "{{ data.count }}"), 2);
	assert.equal(templateValue(scope, "Order {{ body.data.order.id }} for {{ body.data.order.customer }}"), 'Order ord_1001 for {"email":"mia@example.com","name":"Mia"}');
	assert.equal(missingPath(scope, "{{ body.id }} {{ body.nothing }} {{ body.other }}"), "body.nothing");
	assert.equal(missingPath(scope, "{{ body.id }}"), undefined);
	assert.equal(templateIssue(scope, "{{ body.id }}"), undefined);
	assert.deepEqual(templateIssue(scope, "{{ process.env }}")?.tone, "warning");
	assert.deepEqual(templateIssue(scope, "{{ body.type.split('.').push('x') }}"), { text: "{{ body.type.split('.').push('x') }} is worked out when you test the flow.", tone: "muted" });
	assert.deepEqual(templateIssue(scope, "{{ body.missing.value.trim() }}"), { text: "{{ body.missing.value.trim() }}: Cannot read properties of undefined (reading 'value')", tone: "warning" });
});

test("the If comparison looks inside lists", () => {
	assert.equal(matches("equals", ["a", { b: 1 }], '{"b":1}'), true);
	assert.equal(matches("not_equals", ["a"], "a"), false);
	assert.equal(matches("contains", ["alpha", "beta"], "et"), true);
	assert.equal(matches("contains", "alpha", "ph"), true);
});

test("a stored answer's metadata is filled in, and an unfinished node reads as setup in the result line", () => {
	const flow: FlowDefinition = {
		version: 1,
		nodes: [
			{
				id: "webhook",
				type: "webhook",
				methods: ["POST"],
				respond: "node",
			},
			{
				id: "respond",
				type: "respond",
				store: true,
				response: { status: 202, body: "ok", contentType: "text/plain" },
				metadata: { order: "{{ body.data.order.id }}" },
			},
			{
				id: "message",
				type: "message",
				connection: "",
				body: "{{ metadata.order }}",
			} as never,
		],
		edges: [
			{ from: "webhook", port: "next", to: "respond" },
			{ from: "respond", port: "next", to: "message" },
		],
	};
	const request = exampleRequest();
	const run = runFlow(flow, { request: { id: request.id, kind: request.kind, payload: request.payload! }, resources: { connections: [], secrets: [], destination: null }, stepOf: () => undefined });
	assert.deepEqual(run.runs.message.scope.metadata, { order: "ord_1001" });
	assert.equal(run.runs.message.state, "setup");
	const line = resultLine(flow, run);
	assert.equal(line.tone, "warning");
	assert.match(line.text, /^.+: [a-z]/);
	assert.ok(defaultFlow);
});
