import { expect, test } from "bun:test";
import { conditionMatches, evaluateRouting, readPath, type RoutingContext } from "../../packages/domain/src/routing.ts";
import { parseBodyPath, routingLimits, routingRule, routingRules } from "../../packages/contracts/src/routing.ts";
import { targetGroupInput } from "../../packages/contracts/src/forwarding.ts";
import { eventReplayInput, bulkReplayInput } from "../../packages/contracts/src/http-inputs.ts";
import { openApiDocument } from "../../packages/contracts/src/openapi.ts";

import { probePassed } from "../../packages/domain/src/forwarding.ts";
import { sendTestRequest, testCurl, testEventBody } from "../../apps/web/src/app/lib/curl.ts";
import { ruleCanMatchRoute } from "../../apps/web/src/app/(dashboard)/projects/[projectId]/targets/destination-dialogs.tsx";

const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];

const targets = [
	{
		id: ids[0],
		name: "production",
		kind: "http" as const,
		position: 1,
		enabled: true,
		healthy: true,
	},
	{
		id: ids[1],
		name: "preview",
		kind: "http" as const,
		position: 2,
		enabled: true,
		healthy: true,
	},
	{
		id: ids[2],
		name: "laptop",
		kind: "crane" as const,
		position: 3,
		enabled: true,
		healthy: false,
	},
	{
		id: ids[3],
		name: "off",
		kind: "http" as const,
		position: 4,
		enabled: false,
		healthy: true,
	},
];

const group: Parameters<typeof evaluateRouting>[0] = {
	version: 3,
	mode: "single",
	rules: [],
	defaultAction: null,
};

const context = (body: unknown, headers: Record<string, string> = {}): RoutingContext => ({ headers, route: "payments", body: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)) });

test("RU1 body paths read nested fields and array items and never inherited properties", () => {
	const document = { a: { b: [{ c: 1 }, { c: "two" }] }, flag: false, none: null };
	expect(readPath(document, "a.b[1].c")).toBe("two");
	expect(readPath(document, "a.b[0].c")).toBe(1);
	expect(readPath(document, "flag")).toBe(false);
	expect(readPath(document, "a.b[5].c")).toBeUndefined();
	expect(readPath(document, "constructor")).toBeUndefined();
	expect(readPath(document, "a.toString")).toBeUndefined();
	expect(readPath([1, 2], "[1]")).toBe(2);
	expect(readPath(document, "a..b")).toBeUndefined();
});

test("RU2 path syntax is limited in length, depth and characters", () => {
	expect(parseBodyPath("a.b[0].c")).toEqual(["a", "b", "[0]", "c"]);
	expect(parseBodyPath("a".repeat(routingLimits.maxPathLength + 1))).toBeUndefined();
	expect(parseBodyPath(Array.from({ length: routingLimits.maxPathSegments + 1 }, () => "a").join("."))).toBeUndefined();
	expect(parseBodyPath("")).toBeUndefined();
	expect(parseBodyPath("a.")).toBeUndefined();
	expect(parseBodyPath("a b")).toBeUndefined();
	expect(parseBodyPath("a[x]")).toBeUndefined();
});

test("RU3 operators on headers, the route and body fields", () => {
	const request = context(
		{
			n: 7,
			list: ["a", "bc"],
			nested: { ok: true },
			none: null,
		},
		{ "x-env": "preview-9" },
	);

	const check = (condition: Parameters<typeof conditionMatches>[0]) => conditionMatches(condition, request);

	expect(
		check({
			source: "header",
			field: "X-Env",
			operator: "equals",
			value: "preview-9",
		}),
	).toBe(true);
	expect(
		check({
			source: "header",
			field: "x-env",
			operator: "contains",
			value: "view",
		}),
	).toBe(true);
	expect(
		check({
			source: "header",
			field: "x-env",
			operator: "not_equals",
			value: "preview-9",
		}),
	).toBe(false);
	expect(
		check({
			source: "header",
			field: "x-missing",
			operator: "not_equals",
			value: "a",
		}),
	).toBe(true);
	expect(
		check({
			source: "header",
			field: "x-missing",
			operator: "equals",
			value: "a",
		}),
	).toBe(false);
	expect(check({ source: "header", field: "x-env", operator: "exists" })).toBe(true);
	expect(check({ source: "route", operator: "equals", value: "payments" })).toBe(true);
	expect(check({ source: "route", operator: "contains", value: "ment" })).toBe(true);
	expect(
		check({
			source: "body",
			field: "n",
			operator: "equals",
			value: "7",
		}),
	).toBe(true);
	expect(
		check({
			source: "body",
			field: "list",
			operator: "equals",
			value: "bc",
		}),
	).toBe(true);
	expect(
		check({
			source: "body",
			field: "list",
			operator: "contains",
			value: "c",
		}),
	).toBe(true);
	expect(
		check({
			source: "body",
			field: "nested.ok",
			operator: "equals",
			value: "true",
		}),
	).toBe(true);
	expect(check({ source: "body", field: "none", operator: "exists" })).toBe(false);
	expect(check({ source: "body", field: "nested", operator: "exists" })).toBe(true);
	expect(
		check({
			source: "body",
			field: "nope",
			operator: "not_equals",
			value: "x",
		}),
	).toBe(true);
});

test("RU4 a body that is not JSON matches no body condition except not_equals", () => {
	const request = context("plain text");
	expect(
		conditionMatches(
			{
				source: "body",
				field: "a",
				operator: "equals",
				value: "1",
			},
			request,
		),
	).toBe(false);
	expect(conditionMatches({ source: "body", field: "a", operator: "exists" }, request)).toBe(false);
	expect(
		conditionMatches(
			{
				source: "body",
				field: "a",
				operator: "not_equals",
				value: "1",
			},
			request,
		),
	).toBe(true);
});

test("RU5 the first matching rule wins, then the default action, then the group mode", () => {
	const rules = routingRules.parse([
		{
			name: "one",
			when: {
				source: "header",
				field: "x-a",
				operator: "equals",
				value: "1",
			},
			then: { type: "target", target: ids[1] },
		},
		{ name: "two", when: { source: "header", field: "x-a", operator: "exists" }, then: { type: "all" } },
	]);

	const decide = (headers: Record<string, string>, extra: Partial<typeof group> = {}) => evaluateRouting({ ...group, rules, ...extra }, context({}, headers), targets);

	expect(decide({ "x-a": "1" })).toMatchObject({
		source: "rule",
		ruleIndex: 0,
		ruleName: "one",
		action: "target",
		delivery: "failover",
	});
	expect(decide({ "x-a": "2" })).toMatchObject({ ruleIndex: 1, action: "all", delivery: "fanout" });
	expect(decide({ "x-a": "2" }).targets?.map((t) => t.name)).toEqual(["production", "preview", "laptop"]);
	expect(decide({})).toMatchObject({
		source: "mode",
		ruleIndex: null,
		action: "first_healthy",
		targets: null,
	});
	expect(decide({}, { mode: "broadcast" })).toMatchObject({ source: "mode", action: "all" });
	expect(decide({}, { defaultAction: { type: "target", target: ids[0] } })).toMatchObject({ source: "default", action: "target" });
	expect(decide({}).groupVersion).toBe(3);
});

test("RU6 primary plus copy lists the primary and the enabled copies only", () => {
	const decision = evaluateRouting({ ...group, defaultAction: { type: "primary_copy", primary: ids[0], copies: [ids[2], ids[3]] } }, context({}), targets);
	expect(decision.targets).toEqual([
		{
			id: ids[0],
			name: "production",
			kind: "http",
			role: "primary",
		},
	]);
	expect(decision.copies.map((c) => [c.name, c.role])).toEqual([["laptop", "copy"]]);
});

test("RU7 random_healthy picks only healthy enabled targets, uniformly, and stays unresolved when none is healthy", () => {
	const seen = new Map<string, number>();
	for (let index = 0; index < 600; index++) {
		const decision = evaluateRouting({ ...group, defaultAction: { type: "random_healthy" } }, context({}), targets);
		const name = decision.targets![0].name;
		seen.set(name, (seen.get(name) ?? 0) + 1);
	}

	expect([...seen.keys()].sort()).toEqual(["preview", "production"]);
	expect(seen.get("production")!).toBeGreaterThan(200);
	expect(seen.get("preview")!).toBeGreaterThan(200);
	const pinned = evaluateRouting({ ...group, defaultAction: { type: "random_healthy" } }, context({}), targets, () => 1);
	expect(pinned.targets![0].name).toBe("preview");
	const subset = evaluateRouting({ ...group, defaultAction: { type: "random_healthy", targets: [ids[1], ids[2]] } }, context({}), targets);
	expect(subset.targets![0].name).toBe("preview");
	const none = evaluateRouting(
		{ ...group, defaultAction: { type: "random_healthy" } },
		context({}),
		targets.map((t) => ({ ...t, healthy: false })),
	);
	expect(none).toMatchObject({ unresolved: true, targets: [] });
});

test("RU8 the write contract bounds rules, copies, values and shapes", () => {
	const rule = { when: { source: "route", operator: "equals", value: "a" }, then: { type: "all" } };
	expect(routingRules.safeParse(Array.from({ length: routingLimits.maxRules }, () => rule)).success).toBe(true);
	expect(routingRules.safeParse(Array.from({ length: routingLimits.maxRules + 1 }, () => rule)).success).toBe(false);
	expect(routingRule.safeParse({ ...rule, when: { source: "route", operator: "equals", value: "x".repeat(routingLimits.maxValueLength + 1) } }).success).toBe(false);
	expect(routingRule.safeParse({ ...rule, when: { source: "route", operator: "exists" } }).success).toBe(false);
	expect(
		routingRule.safeParse({
			...rule,
			when: {
				source: "header",
				field: "x-a",
				operator: "exists",
				value: "v",
			},
		}).success,
	).toBe(false);
	expect(routingRule.safeParse({ ...rule, when: { source: "header", field: "x-a", operator: "equals" } }).success).toBe(false);
	expect(routingRule.safeParse({ ...rule, then: { type: "primary_copy", primary: ids[0], copies: [...ids, ...ids].slice(0, routingLimits.maxCopies + 1) } }).success).toBe(false);
	expect(routingRule.safeParse({ ...rule, then: { type: "random_healthy", targets: [] } }).success).toBe(false);
	expect(routingRule.safeParse({ ...rule, extra: 1 }).success).toBe(false);
	expect(targetGroupInput.safeParse({ name: "g", defaultAction: { type: "primary_copy", primary: ids[0], copies: [ids[0]] } }).success).toBe(false);
	expect(targetGroupInput.safeParse({ name: "g", routingRules: [{ when: rule.when, then: { type: "primary_copy", primary: ids[0], copies: [ids[1], ids[1]] } }] }).success).toBe(false);
});

test("RU9 replay inputs accept reevaluate and the OpenAPI document describes routing", () => {
	expect(eventReplayInput.parse({ reevaluate: true }).reevaluate).toBe(true);
	expect(bulkReplayInput.parse({ eventIds: [ids[0]], publicationPolicy: "original", reevaluate: true }).reevaluate).toBe(true);
	expect(eventReplayInput.safeParse({ reevaluate: "yes" }).success).toBe(false);
	const document = JSON.stringify(openApiDocument());
	for (const word of ["routingRules", "defaultAction", "primary_copy", "random_healthy", "preferKind", "reevaluate"]) expect(document).toContain(word);
});

test("a health check of the delivery URL passes on any answer below 500, a separate health URL needs 2xx", () => {
	const same = { delivery_url: "https://app.example.test/webhooks", health_url: "https://app.example.test/webhooks" };
	const separate = { delivery_url: "https://app.example.test/webhooks", health_url: "https://app.example.test/health" };

	expect(probePassed(same, 405)).toBe(true);
	expect(probePassed(same, 404)).toBe(true);
	expect(probePassed(same, 502)).toBe(false);
	expect(probePassed(separate, 204)).toBe(true);
	expect(probePassed(separate, 404)).toBe(false);
});

test("the copied curl command sends a JSON test event that the receiving URL accepts", () => {
	const command = testCurl("https://bay.example.test/ingress/abc");

	expect(command).toContain("-X POST 'https://bay.example.test/ingress/abc'");
	expect(command).toContain("content-type: application/json");
	expect(command).toContain(`-d '${testEventBody}'`);
	expect(command).not.toContain("@payload.json");
	expect(JSON.parse(testEventBody).type).toBe("payloadbay.test");
});

test("the dashboard test request posts the same event without cookies and reports the answer", async () => {
	const previous = globalThis.fetch;
	const sent: { url: string; init?: RequestInit }[] = [];
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		sent.push({ url: String(url), init });

		return new Response("", { status: sent.length === 1 ? 202 : 500 });
	}) as unknown as typeof fetch;
	try {
		expect(await sendTestRequest("https://bay.example.test/ingress/abc")).toEqual({ status: 202, ok: true });
		expect(await sendTestRequest("https://bay.example.test/ingress/abc")).toEqual({ status: 500, ok: false });
	} finally {
		globalThis.fetch = previous;
	}

	expect(sent[0].url).toBe("https://bay.example.test/ingress/abc");
	expect(sent[0].init?.method).toBe("POST");
	expect(sent[0].init?.credentials).toBe("omit");
	expect(sent[0].init?.redirect).toBe("error");
	expect(new Headers(sent[0].init?.headers).get("content-type")).toBe("application/json");
	expect(sent[0].init?.body).toBe(testEventBody);
});

test("a route's routing view keeps only rules that can match its route key", () => {
	const rule = (operator: "equals" | "not_equals" | "contains", value: string, source = "route") => ({ when: { source, operator, value }, then: { type: "first_healthy" } }) as never;

	expect(ruleCanMatchRoute(rule("equals", "stripe"), "stripe")).toBe(true);
	expect(ruleCanMatchRoute(rule("equals", "github"), "stripe")).toBe(false);
	expect(ruleCanMatchRoute(rule("not_equals", "stripe"), "stripe")).toBe(false);
	expect(ruleCanMatchRoute(rule("contains", "str"), "stripe")).toBe(true);
	expect(ruleCanMatchRoute(rule("equals", "x", "header"), "stripe")).toBe(true);
});
