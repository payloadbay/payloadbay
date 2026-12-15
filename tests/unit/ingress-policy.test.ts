import { test, expect } from "bun:test";
import { previewIngressRate } from "../../packages/contracts/src/ingress-rate.ts";
import { ingressPolicy, evaluateFilters, filterTemplates, formatCondition, requestCondition, matchesCondition, newCondition, type RequestCondition } from "../../packages/contracts/src/ingress-policy.ts";

const request = {
	method: "POST",
	path: "/hooks",
	headers: { "sec-fetch-mode": "navigate" },
	bodySize: 0,
};

test("ordered filters support a leading exception and default block", () => {
	const exception = {
		id: crypto.randomUUID(),
		name: "Trusted sender",
		enabled: true,
		action: "skip",
		condition: { ...newCondition(), header: "x-sender", value: "provider" },
	};
	const policy = ingressPolicy.parse({ enabled: true, defaultAction: "block", rules: [exception, filterTemplates[0].create()] });
	expect(evaluateFilters(policy, { ...request, headers: { ...request.headers, "x-sender": "provider" } }).action).toBe("skip");
	expect(evaluateFilters(policy, request).action).toBe("block");
	expect(evaluateFilters({ ...policy, enabled: false }, request).action).toBe("continue");
	expect(evaluateFilters({ ...policy, rules: [] }, request).action).toBe("block");
});

test("nested conditions distinguish absence from negated comparisons", () => {
	const condition: RequestCondition = {
		id: crypto.randomUUID(),
		kind: "group",
		join: "all",
		negate: false,
		children: [
			{
				...newCondition(),
				kind: "condition",
				field: "header",
				header: "x-source",
				operator: "present",
				ignoreCase: false,
			},
			{
				...newCondition(),
				kind: "condition",
				field: "header",
				header: "x-source",
				operator: "not_contains",
				value: "browser",
				ignoreCase: true,
			},
		],
	};
	expect(matchesCondition(requestCondition.parse(condition), { ...request, headers: {} })).toBe(false);
	expect(matchesCondition(condition, { ...request, headers: { "x-source": "provider" } })).toBe(true);
	expect(matchesCondition(condition, { ...request, headers: { "x-source": "BROWSER" } })).toBe(false);
});

test("request protection rejects malformed and unbounded configuration", () => {
	const rule = filterTemplates[0].create();
	expect(ingressPolicy.safeParse({ rules: [rule, rule] }).success).toBe(false);
	expect(requestCondition.safeParse({ ...newCondition(), header: "bad\r\nheader" }).success).toBe(false);
	expect(
		requestCondition.safeParse({
			...newCondition(),
			header: "x-test",
			operator: "regex",
			value: "(?=unsupported)",
		}).success,
	).toBe(false);
	expect(
		ingressPolicy.safeParse({
			rateLimits: [
				{
					id: crypto.randomUUID(),
					name: "Quota",
					enabled: true,
					algorithm: "rolling",
					requests: 10001,
					windowSeconds: 60,
				},
			],
		}).success,
	).toBe(false);
});

test("header existence ignores inherited object properties", () => {
	for (const header of ["constructor", "__proto__", "content-type"]) {
		const condition = requestCondition.parse({
			...newCondition(),
			field: "header",
			header,
			operator: "present",
		});
		expect(matchesCondition(condition, { ...request, headers: Object.create({ "content-type": "application/json" }) })).toBe(false);
		expect(matchesCondition(condition, { ...request, headers: Object.fromEntries([[header, "fixture"]]) })).toBe(true);
	}

	const contentType = requestCondition.parse({ ...newCondition("content_type"), operator: "present" });
	expect(matchesCondition(contentType, { ...request, headers: Object.create({ "content-type": "application/json" }) })).toBe(false);
});

test("regex matching rejects excessive aggregate work without negation bypass", () => {
	const condition = requestCondition.parse({
		...newCondition(),
		field: "header",
		header: "x-load",
		operator: "not_regex",
		value: "a?".repeat(100) + "a{100}b",
	});
	expect(() => matchesCondition(condition, { ...request, headers: { "x-load": "a".repeat(8190) + "cb" } })).toThrow("evaluation limit");
	const regular = requestCondition.parse({
		...newCondition(),
		field: "header",
		header: "x-load",
		operator: "regex",
		value: "^purchase",
	});
	expect(matchesCondition(regular, { ...request, headers: { "x-load": "purchase.created" } })).toBe(true);
});

test("lists mask shared tokens compared in header conditions", () => {
	const condition = {
		kind: "condition",
		field: "header",
		header: "x-hook-token",
		operator: "not_equals",
		value: "tok_live_9f8e7d6c5b4a",
	} as RequestCondition;
	expect(formatCondition(condition)).toContain("tok_live_9f8e7d6c5b4a");
	expect(formatCondition(condition, { maskHeaderValues: true })).toBe('headers["x-hook-token"] not equals "tok_…b4a"');
	expect(formatCondition({ ...condition, operator: "contains", value: "application/json" } as RequestCondition, { maskHeaderValues: true })).toContain("application/json");
});

test("a rate limit preview matches what the limiter does when requests arrive at once", () => {
	const rule = {
		id: crypto.randomUUID(),
		name: "Guard",
		enabled: true,
		condition: null,
		requests: 100,
		windowSeconds: 60,
		burst: 20,
		groupBy: "scope" as const,
	};
	expect(previewIngressRate({ ...rule, algorithm: "token_bucket" })).toEqual({ accepted: 20, retryAfter: 1 });
	expect(previewIngressRate({ ...rule, algorithm: "rolling" })).toEqual({ accepted: 100, retryAfter: 60 });
	expect(previewIngressRate({ ...rule, algorithm: "fixed" })).toEqual({ accepted: 100, retryAfter: 60 });
});
