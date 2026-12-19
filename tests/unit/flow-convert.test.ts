import { expect, test } from "bun:test";
import { flowDefinition, flowProblems, type FlowNode } from "../../packages/contracts/src/flow.ts";
import { compileFlow } from "../../packages/script-sdk/src/flow/compiler.ts";
import { convertScripts, normalize } from "../../packages/script-sdk/src/flow/convert.ts";
import { hmacHttpTemplate } from "../../packages/script-sdk/src/templates/hmac.ts";
import { stripeTemplate } from "../../packages/script-sdk/src/templates/stripe.ts";
import { twitchTemplate } from "../../packages/script-sdk/src/templates/twitch.ts";
import { unverifiedHttpTemplate } from "../../packages/script-sdk/src/templates/unverified.ts";

const processing = (body: string) => `export default async function processEvent(ctx: ProcessingContext): Promise<ProcessingDecision> {\n${body}\n}\n`;

const types = (nodes: FlowNode[]) => nodes.map((node) => node.type);

function valid(flow: ReturnType<typeof convertScripts>["flow"]) {
	expect(flowDefinition.safeParse(flow).success).toBe(true);
	expect(flowProblems(flow)).toEqual([]);
	compileFlow(flow, { allowNative: true });
}

test("normalize ignores comments, whitespace, quotes and trailing commas, but keeps literal text", () => {
	expect(normalize(`return ctx.accept({\n\t// stores it\n\tresponse: { status: 202, body: 'Hello, world' },\n});`)).toBe(`return ctx.accept({response:{status:202,body:"Hello, world"}});`);
	expect(normalize(`ctx.secrets["KEY"]`)).toBe("ctx.secrets.KEY");
});

test("the unverified template becomes a Webhook and its answer", () => {
	const result = convertScripts({ ingress: unverifiedHttpTemplate.source, processing: "" });
	expect(result.ingress).toBe("nodes");
	expect(result.processing).toBe("empty");
	expect(types(result.flow.nodes)).toEqual(["webhook", "respond", "send"]);
	expect(result.flow.nodes[0]).toMatchObject({ methods: ["GET", "POST"] });
	expect(result.flow.nodes[1]).toMatchObject({ store: true, response: { status: 202, body: "Accepted" } });
	valid(result.flow);
});

test("signature templates become Verify and Respond, with the secret, header and answer kept", () => {
	const hmac = convertScripts({ ingress: hmacHttpTemplate.source.replaceAll("SIGNING_SECRET", "MY_SECRET").replace('"x-payloadbay-signature"', '"x-hub-signature"').replace("status: 202", "status: 200"), processing: "" });
	expect(hmac.ingress).toBe("nodes");
	expect(types(hmac.flow.nodes)).toEqual(["webhook", "verify", "respond", "send", "respond"]);
	expect(hmac.flow.nodes[4]).toMatchObject({ store: false, response: { status: 401, body: "Invalid signature" } });
	expect(hmac.flow.edges).toContainEqual({ from: "verify", port: "failed", to: hmac.flow.nodes[4].id });
	expect(hmac.flow.nodes[0]).toMatchObject({ methods: ["POST"] });
	expect(hmac.flow.nodes[1]).toMatchObject({ provider: "hmac", secret: "MY_SECRET", header: "x-hub-signature" });
	expect(hmac.flow.nodes[2]).toMatchObject({ store: true, response: { status: 200, body: "Accepted" } });
	valid(hmac.flow);

	const stripe = convertScripts({ ingress: stripeTemplate.source, processing: "" });
	expect(stripe.flow.nodes[1]).toMatchObject({ provider: "stripe", secret: "STRIPE_WEBHOOK_SECRET" });
	valid(stripe.flow);

	const twitch = convertScripts({ ingress: twitchTemplate.source, processing: "" });
	expect(twitch.flow.nodes[1]).toMatchObject({ provider: "twitch", secret: "TWITCH_WEBHOOK_SECRET" });
	expect(twitch.flow.nodes[2]).toMatchObject({ response: { status: 204, body: "" }, metadata: { providerMessageId: "{{ headers.twitch-eventsub-message-id }}", messageType: "{{ headers.twitch-eventsub-message-type }}" } });
	valid(twitch.flow);
});

test("a reformatted template still converts; a changed one stays a script", () => {
	const reformatted = stripeTemplate.source.replace('return ctx.reject({ status: 401, body: "Invalid signature" });\n\t}', "return ctx.reject({\n\t\t\tstatus: 401,\n\t\t\tbody: 'Invalid signature', // tampered or stale\n\t\t});\n\t}").replace(/\t/g, "  ");
	expect(reformatted).not.toBe(stripeTemplate.source.replace(/\t/g, "  "));
	expect(convertScripts({ ingress: reformatted, processing: "" }).ingress).toBe("nodes");

	const changed = stripeTemplate.source.replace("> 300", "> 600");
	const kept = convertScripts({ ingress: changed, processing: "" });
	expect(kept.ingress).toBe("script");
	expect(types(kept.flow.nodes)).toEqual(["webhook", "script", "send"]);
	valid(kept.flow);
});

test("processing shapes become Send, Drop and Retry", () => {
	expect(convertScripts({ ingress: "", processing: processing("\treturn ctx.complete();") }).flow.nodes.at(-1)).toMatchObject({ type: "send", body: "event" });
	expect(convertScripts({ ingress: "", processing: processing('\tctx.setTarget("primary", "backup");\n\treturn ctx.complete();') }).flow.nodes.at(-1)).toMatchObject({ type: "send", targets: ["primary", "backup"] });
	expect(convertScripts({ ingress: "", processing: processing('\treturn ctx.fail({ reason: "not needed" });') }).flow.nodes.at(-1)).toMatchObject({ type: "drop", reason: "not needed" });
	expect(convertScripts({ ingress: "", processing: processing('\treturn ctx.retry({ reason: "later", delayMs: 60000 });') }).flow.nodes.at(-1)).toMatchObject({ type: "retry", reason: "later", delayMs: 60000 });
});

test("code before a plain answer or delivery becomes a Code node", () => {
	const ingress = `export async function POST(ctx: IngressContext): Promise<IngressDecision> {
	const size = ctx.request.body.length;
	ctx.log.info("received", { size });
	return ctx.accept({ event: { body: ctx.request.body, contentType: ctx.request.contentType }, response: { status: 200, body: "ok" } });
}`;
	const result = convertScripts({ ingress, processing: processing('\tctx.log.info("delivering");\n\treturn ctx.complete();') });
	expect(result.ingress).toBe("code");
	expect(result.processing).toBe("code");
	expect(types(result.flow.nodes)).toEqual(["webhook", "code", "respond", "code", "send"]);
	expect(result.flow.nodes[1]).toMatchObject({ body: 'const size = ctx.request.body.length;\nctx.log.info("received", { size });' });
	valid(result.flow);
});

test("scripts that answer early, use helpers or change the delivery stay Script nodes", () => {
	const early = `export async function POST(ctx: IngressContext): Promise<IngressDecision> {
	if (!ctx.request.body.length) return ctx.reject({ status: 400, body: "Empty" });
	return ctx.accept({ event: { body: ctx.request.body, contentType: ctx.request.contentType }, response: { status: 200, body: "ok" } });
}`;
	expect(convertScripts({ ingress: early, processing: "" }).ingress).toBe("script");

	const helper = `const answer = "ok";\n${unverifiedHttpTemplate.source}`;
	expect(convertScripts({ ingress: helper, processing: "" }).ingress).toBe("script");

	const reshaped = processing('\treturn ctx.complete({ event: { body: "{}", contentType: "application/json" } });');
	expect(convertScripts({ ingress: "", processing: reshaped }).processing).toBe("script");

	const templated = unverifiedHttpTemplate.source.replace('"Accepted"', '"{{ body }}"');
	expect(convertScripts({ ingress: templated, processing: "" }).ingress).toBe("script");
});
