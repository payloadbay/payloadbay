import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultFlow, flowProblems, type FlowDefinition } from "@contracts/flow";
import { compileFlow } from "@sdk/flow/compiler";
import { addNode, attributeDiagnostics, canvasMinZoom, viewportFor, conditionSummary, connect, diagnosticPlace, flowOutline, freeOutlet, moveNode, newNodeId, nextPosition, problemsByNode, removeNodes, secretsOfFlow, stepSummary, traceFromLogs, wouldReplaceLane } from "@components/flow/flow-model";

test("FM1 adding steps picks free ids, places them to the right and wires them in", () => {
	const start = defaultFlow();
	// The webhook already led to Respond, so the new step is inserted between the two.
	const first = addNode(start, "condition", "ingress", { after: "webhook" });
	assert.equal(first.id, "condition");
	assert.deepEqual(
		first.flow.edges.filter((edge) => edge.from !== "event"),
		[
			{ from: "webhook", port: "next", to: "condition" },
			{ from: "condition", port: "yes", to: "respond" },
		],
	);
	const placed = first.flow.nodes.find((node) => node.id === "condition")!;
	assert.deepEqual(placed.position, { x: 320, y: 140 }, "Respond already sits to the right of the webhook");

	// The first free outlet of the anchor takes the next step.
	const second = addNode(first.flow, "condition", "ingress", { after: "condition" });
	assert.equal(second.id, "condition_2");
	assert.ok(second.flow.edges.some((edge) => edge.from === "condition" && edge.port === "no" && edge.to === "condition_2"));
	assert.equal(freeOutlet(second.flow, "condition"), undefined);
	assert.deepEqual(nextPosition(second.flow, "ingress"), { x: 960, y: 140 });

	// A step without an outlet ends the chain, so nothing is re-linked behind it.
	const ended = addNode(first.flow, "respond", "ingress", { after: "respond" });
	assert.deepEqual(ended.flow.edges, first.flow.edges);

	// Without an anchor the step is placed free, for the user to wire in.
	const loose = addNode(start, "code", "ingress");
	assert.deepEqual(loose.flow.edges, start.edges);

	// A Script file replaces the lane's other steps; the caller asks first.
	assert.equal(wouldReplaceLane(second.flow, "script", "ingress"), true);
	assert.equal(wouldReplaceLane(second.flow, "script", "processing"), true, "the default Deliver step counts as a step");
	assert.equal(wouldReplaceLane({ ...second.flow, nodes: second.flow.nodes.filter((node) => node.lane !== "processing" || node.type === "event"), edges: [] }, "script", "processing"), false);
	assert.equal(wouldReplaceLane(second.flow, "condition", "processing"), false);
	const scripted = addNode(second.flow, "script", "ingress");
	assert.deepEqual(
		scripted.flow.nodes.filter((node) => node.lane === "ingress").map((node) => node.id),
		["webhook", "script"],
	);
	assert.deepEqual(
		scripted.flow.edges.filter((edge) => edge.from === "webhook"),
		[{ from: "webhook", port: "next", to: "script" }],
	);
	assert.deepEqual(flowProblems(scripted.flow), []);
});

test("FM2 connections replace the outlet's previous target and removing a step takes its connections", () => {
	const flow = addNode(defaultFlow(), "verify", "ingress").flow;
	const wired = connect(connect(flow, { from: "webhook", port: "next", to: "verify" }), { from: "verify", port: "verified", to: "respond" });
	assert.deepEqual(
		wired.edges.filter((edge) => edge.from === "webhook"),
		[{ from: "webhook", port: "next", to: "verify" }],
	);
	assert.deepEqual(flowProblems(wired), []);

	const without = removeNodes(wired, ["verify", "webhook"]);
	assert.ok(
		without.nodes.some((node) => node.id === "webhook"),
		"start steps stay",
	);
	assert.ok(!without.nodes.some((node) => node.id === "verify"));
	assert.deepEqual(
		without.edges.filter((edge) => edge.from === "verify" || edge.to === "verify"),
		[],
	);
	assert.deepEqual(
		problemsByNode(flowProblems(without))
			.get("webhook")
			?.map((problem) => problem.message),
		["Connect the Next outlet of Webhook received"],
	);

	const moved = moveNode(without, "respond", { x: 400.6, y: -20 });
	assert.deepEqual(moved.nodes.find((node) => node.id === "respond")!.position, { x: 401, y: 0 });
	assert.equal(newNodeId(moved, "respond"), "respond_2");
});

test("FM3 summaries say what a step is set to", () => {
	const flow = defaultFlow();
	assert.equal(stepSummary(flow.nodes[0]), "Any method");
	assert.equal(
		stepSummary({
			id: "w",
			type: "webhook",
			lane: "ingress",
			position: { x: 0, y: 0 },
			methods: ["POST", "PUT"],
		}),
		"POST, PUT",
	);
	assert.equal(stepSummary(flow.nodes[1]), "Accept · HTTP 200");
	assert.equal(stepSummary(flow.nodes[3], { destination: "Orders" }), "To Orders");
	assert.equal(
		stepSummary({
			id: "d",
			type: "deliver",
			lane: "processing",
			position: { x: 0, y: 0 },
			targets: ["primary", "audit"],
		}),
		"To primary, audit",
	);
	assert.equal(
		stepSummary({
			id: "v",
			type: "verify",
			lane: "ingress",
			position: { x: 0, y: 0 },
			provider: "twitch",
			secret: "TWITCH_WEBHOOK_SECRET",
		}),
		"Twitch EventSub · TWITCH_WEBHOOK_SECRET",
	);
	assert.equal(
		stepSummary({
			id: "r",
			type: "retry",
			lane: "processing",
			position: { x: 0, y: 0 },
			reason: "later",
			delayMs: 90000,
		}),
		"later · after 2 min",
	);
	assert.equal(
		stepSummary({
			id: "r",
			type: "retry",
			lane: "processing",
			position: { x: 0, y: 0 },
			reason: "later",
		}),
		"later · backs off",
	);
	assert.equal(
		stepSummary({
			id: "c",
			type: "code",
			lane: "ingress",
			position: { x: 0, y: 0 },
			body: "a\nb\nc",
		}),
		"3 lines",
	);
	assert.equal(
		conditionSummary({
			source: "header",
			field: "x-type",
			operator: "equals",
			value: "ping",
		}),
		'Header x-type is "ping"',
	);
	assert.equal(conditionSummary({ source: "method", operator: "not_equals", value: "GET" }), "Method is not GET");
	assert.equal(conditionSummary({ source: "body", field: "items[0].id", operator: "exists" }), "Body field items[0].id exists");
	assert.equal(
		conditionSummary({
			source: "metadata",
			field: "source",
			operator: "contains",
			value: "stripe",
		}),
		'Metadata source contains "stripe"',
	);
	assert.equal(flowOutline(flow), "Respond · Deliver");
	assert.equal(
		flowOutline({
			nodes: [
				...flow.nodes,
				{
					id: "a",
					type: "drop",
					lane: "processing",
					position: { x: 0, y: 0 },
					reason: "x",
				},
				{
					id: "b",
					type: "retry",
					lane: "processing",
					position: { x: 0, y: 0 },
					reason: "y",
				},
				{
					id: "c",
					type: "condition",
					lane: "processing",
					position: { x: 0, y: 0 },
					when: { source: "body", field: "t", operator: "exists" },
				},
			],
		}),
		"Respond · Deliver · Drop · Retry later +1",
	);
	assert.equal(flowOutline({ nodes: [flow.nodes[0]] }), "No steps yet");
});

test("FM4 the trace, compile diagnostics and secrets are attributed to steps", () => {
	assert.deepEqual(
		traceFromLogs([
			{ message: "flow.step", data: { step: "webhook", outcome: "next" } },
			{ message: "hello", data: { step: "ignored" } },
			{ message: "flow.step", data: { step: "respond" } },
			{ message: "flow.step", data: { outcome: "no step" } },
		]),
		[
			{ step: "webhook", outcome: "next" },
			{ step: "respond", outcome: "" },
		],
	);

	const flow: FlowDefinition = {
		...defaultFlow(),
		nodes: [
			...defaultFlow().nodes.filter((node) => node.id !== "respond"),
			{
				id: "shape",
				type: "code",
				lane: "ingress",
				position: { x: 320, y: 0 },
				body: "const x: number = ctx.secrets.API_KEY;\nreturn ctx.continue();",
			},
			{
				id: "respond",
				type: "respond",
				lane: "ingress",
				position: { x: 640, y: 0 },
				action: "accept",
				response: { status: 200, body: "ok", contentType: "text/plain" },
			},
		],
		edges: [
			{ from: "webhook", port: "next", to: "shape" },
			{ from: "shape", port: "next", to: "respond" },
			{ from: "event", port: "next", to: "deliver" },
		],
	};
	const compiled = compileFlow(flow);
	const region = compiled.ingress.regions.find((candidate) => candidate.nodeId === "shape")!;
	const [inside, outside] = attributeDiagnostics(compiled, [
		{
			sourceId: "ingress",
			line: region.start + 1,
			column: 1,
			severity: "error",
			code: "TS2322",
			message: "Type mismatch",
		},
		{
			sourceId: "processing",
			line: 3,
			column: 1,
			severity: "error",
			code: "TS1",
			message: "Elsewhere",
		},
	]);
	assert.deepEqual({ nodeId: inside.nodeId, line: inside.line, lane: inside.lane }, { nodeId: "shape", line: 2, lane: "ingress" });
	assert.equal(diagnosticPlace(flow, inside), "Code, line 2");
	assert.deepEqual({ nodeId: outside.nodeId, line: outside.line }, { nodeId: undefined, line: 3 });
	assert.equal(diagnosticPlace(flow, outside), "Processing code, line 3");
	assert.deepEqual(attributeDiagnostics(null, [inside.diagnostic])[0].line, region.start + 1, "without a compilation the line is the file's");

	assert.deepEqual(
		secretsOfFlow({
			nodes: [
				...flow.nodes,
				{
					id: "v",
					type: "verify",
					lane: "ingress",
					position: { x: 0, y: 0 },
					provider: "stripe",
					secret: "STRIPE_WEBHOOK_SECRET",
				},
			],
		}),
		[
			{ nodeId: "shape", lane: "ingress", name: "API_KEY" },
			{ nodeId: "v", lane: "ingress", name: "STRIPE_WEBHOOK_SECRET" },
		],
	);
});

test("FM5 the canvas fits both lanes whole, centred, at no more than 100 % and no less than the smallest zoom", () => {
	const bands = [
		{
			x: -40,
			y: -60,
			width: 800,
			height: 300,
		},
		{
			x: -40,
			y: 360,
			width: 500,
			height: 300,
		},
	];

	const roomy = viewportFor(bands, { width: 1600, height: 1000 });
	assert.equal(roomy.zoom, 1, "a small flow is not blown up");
	assert.equal(roomy.x, (1600 - 800) / 2 + 40, "centred horizontally");
	assert.equal(roomy.y, (1000 - 720) / 2 + 60, "centred vertically");

	const phone = viewportFor(bands, { width: 340, height: 460 });
	assert.ok(phone.zoom < 1 && phone.zoom >= canvasMinZoom);
	assert.ok(-40 * phone.zoom + phone.x >= 24 - 0.001, "the left edge of the lanes stays inside the margin");
	assert.ok(760 * phone.zoom + phone.x <= 340 - 24 + 0.001, "the right edge too");
	assert.ok(-60 * phone.zoom + phone.y >= 24 - 0.001, "the lane titles at the top stay visible");

	assert.equal(viewportFor(bands, { width: 100, height: 100 }).zoom, canvasMinZoom, "a tiny canvas stops at the smallest zoom and lets the user pan");
});
