import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, cleanup, render } from "../helpers/component.ts";
import { defaultFlow, type FlowDefinition, type FlowNode } from "@contracts/flow";
import { FlowInspector } from "@components/flow/flow-inspector";
import { StepPalette } from "@components/flow/flow-palette";

afterEach(cleanup);

/** happy-dom does not turn a dispatched input event into a React change, so call the field's change handler. */
async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
	const key = Object.keys(input).find((candidate) => candidate.startsWith("__reactProps"))!;
	const props = (input as unknown as Record<string, { onChange?: (event: unknown) => void }>)[key];
	await act(async () => {
		props.onChange?.({ target: { ...input, value }, currentTarget: { ...input, value } });
	});
}

function mount(node: FlowNode, overrides: Partial<Parameters<typeof FlowInspector>[0]> = {}) {
	const changes: FlowNode[] = [];
	const flow: FlowDefinition = { ...defaultFlow(), nodes: [...defaultFlow().nodes.filter((candidate) => candidate.id !== node.id), node] };
	const element = <FlowInspector flow={flow} node={node} problems={[]} diagnostics={[]} editable boundSecrets={["STRIPE_WEBHOOK_SECRET"]} canManageSecrets targetNames={["primary", "audit"]} destination='Orders' onChange={(update) => changes.push(update(changes.at(-1) ?? node))} onRemove={() => changes.push({ ...node, label: "removed" })} {...overrides} />;

	return { element, changes };
}

test("FC1 the Verify step form names an unset secret and switches providers with their defaults", async () => {
	const node: FlowNode = {
		id: "verify",
		type: "verify",
		lane: "ingress",
		position: { x: 0, y: 0 },
		provider: "twitch",
		secret: "TWITCH_WEBHOOK_SECRET",
	};
	const { element, changes } = mount(node);
	const { container } = await render(element);
	assert.match(container.textContent ?? "", /Not set for this route yet/);
	assert.equal(container.querySelector("a[href='?section=secrets&new=TWITCH_WEBHOOK_SECRET']")?.textContent, "Add TWITCH_WEBHOOK_SECRET");
	assert.match(container.textContent ?? "", /verification challenge/);
	assert.match(container.textContent ?? "", /When the signature fails/, "the failed outlet is not connected, so the answer is set here");

	const secret = container.querySelector<HTMLInputElement>("input[placeholder='TWITCH_WEBHOOK_SECRET']")!;
	await type(secret, "MY_SECRET");
	assert.equal((changes.at(-1) as { secret: string }).secret, "MY_SECRET");

	const name = container.querySelector<HTMLInputElement>("input[placeholder='Verify signature']")!;
	await type(name, "Check Twitch");
	assert.equal(changes.at(-1)?.label, "Check Twitch");
	await type(name, "  ");
	assert.equal(changes.at(-1)?.label, undefined, "a blank name falls back to the step's title");
});

test("FC2 a Verify step whose Failed outlet is connected has no failure answer, and a start step cannot be removed", async () => {
	const node: FlowNode = {
		id: "verify",
		type: "verify",
		lane: "ingress",
		position: { x: 0, y: 0 },
		provider: "hmac",
		secret: "SIGNING_SECRET",
		header: "x-signature",
	};
	const base = defaultFlow();
	const flow: FlowDefinition = { ...base, nodes: [...base.nodes, node], edges: [...base.edges, { from: "verify", port: "failed", to: "respond" }] };
	const { element } = mount(node, { flow });
	const { container } = await render(element);
	assert.doesNotMatch(container.textContent ?? "", /When the signature fails/);
	assert.equal(container.querySelector<HTMLInputElement>("input[placeholder='x-payloadbay-signature']")?.value, "x-signature");
	assert.ok([...container.querySelectorAll("button")].some((button) => button.textContent?.includes("Remove step")));

	await cleanup();
	const start = mount(defaultFlow().nodes[0]);
	const started = await render(start.element);
	assert.match(started.container.textContent ?? "", /Fixed start of the lane/);
	assert.ok(![...started.container.querySelectorAll("button")].some((button) => button.textContent?.includes("Remove step")));
	assert.equal(started.container.querySelectorAll("input[type='checkbox']").length, 7, "one checkbox per HTTP method");
});

test("FC3 the Respond step edits the answer, headers and metadata as lines", async () => {
	const node: FlowNode = {
		id: "respond",
		type: "respond",
		lane: "ingress",
		position: { x: 320, y: 0 },
		action: "accept",
		response: {
			status: 200,
			body: "ok",
			contentType: "text/plain",
			headers: { "x-id": "1" },
		},
		metadata: { source: "stripe" },
	};
	const { element, changes } = mount(node);
	const { container } = await render(element);
	const areas = container.querySelectorAll<HTMLTextAreaElement>("textarea");
	assert.equal(areas.length, 3);
	assert.equal(areas[1].value, "x-id: 1");
	assert.equal(areas[2].value, "source = stripe");
	await type(areas[1], "x-id: 2\nx-other: b\n\n");
	assert.deepEqual((changes.at(-1) as { response: { headers?: Record<string, string> } }).response.headers, { "x-id": "2", "x-other": "b" });
	await type(areas[2], "");
	assert.equal((changes.at(-1) as { metadata?: unknown }).metadata, undefined, "no lines means no metadata");
	assert.match(container.textContent ?? "", /Stored with the event/);
});

test("FC4 the Deliver step offers the destination's targets and the problems list names the step's problems", async () => {
	const node: FlowNode = {
		id: "deliver",
		type: "deliver",
		lane: "processing",
		position: { x: 320, y: 0 },
		targets: ["audit"],
	};
	const { element } = mount(node, { problems: [{ nodeId: "deliver", message: "Deliver isn't connected to the flow" }], diagnostics: [] });
	const { container } = await render(element);
	const boxes = [...container.querySelectorAll<HTMLInputElement>("input[type='checkbox']")];
	assert.deepEqual(
		boxes.map((box) => [box.value, box.checked]),
		[
			["primary", false],
			["audit", true],
		],
	);
	assert.equal(container.querySelector("ul[aria-label='Problems of this step']")?.textContent, "Deliver isn't connected to the flow");
	assert.match(container.textContent ?? "", /After acknowledging/);
});

test("FC5 the palette lists each lane's steps and adds one on click", async () => {
	const added: string[] = [];
	const { container } = await render(<StepPalette onAdd={(type, lane) => added.push(`${lane}:${type}`)} lane='processing' />);
	const buttons = [...container.querySelectorAll("button")];
	assert.deepEqual(
		buttons.map((button) => button.getAttribute("aria-label")),
		["Add Verify signature (while the sender waits)", "Add Condition (while the sender waits)", "Add Code (while the sender waits)", "Add Respond (while the sender waits)", "Add Script file (while the sender waits)", "Add Condition (after acknowledging)", "Add Code (after acknowledging)", "Add Deliver (after acknowledging)", "Add Drop (after acknowledging)", "Add Retry later (after acknowledging)", "Add Script file (after acknowledging)"],
	);
	await act(async () => buttons[7].click());
	assert.deepEqual(added, ["processing:deliver"]);
});
