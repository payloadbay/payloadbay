import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateExpression, expressionPath, expressionProblem, expressionReads, ExpressionUnknown, splitTemplate, templateExpressions, wholeExpression } from "../../packages/contracts/src/flow-expression.ts";

/** The few matchers these cases use, on node:assert, so they run in the component lane that feeds merged coverage. */
const expect = (actual: unknown) => ({
	toBe: (expected: unknown) => assert.equal(actual, expected),
	toEqual: (expected: unknown) => assert.deepEqual(actual, expected),
	toBeUndefined: () => assert.equal(actual, undefined),
	toMatch: (pattern: RegExp) => assert.match(String(actual), pattern),
	toThrow: (expected?: string | (new (...args: never[]) => Error)) =>
		assert.throws(actual as () => unknown, (error: unknown) => {
			if (expected === undefined) return true;
			if (typeof expected === "string") return error instanceof Error && error.message.includes(expected);

			return error instanceof expected;
		}),
});

const scope = {
	body: {
		data: {
			id: "ord_1",
			total: 4900,
			items: [
				{ sku: "a", qty: 2 },
				{ sku: "b", qty: 3 },
			],
			customer: { email: "mia@example.com", name: null },
		},
		tags: ["paid", "new"],
	},
	headers: { "x-shop": "demo", signature: "sig" },
	method: "POST",
	contentType: "application/json",
	data: { count: 2 },
};

const run = (expression: string) => evaluateExpression(expression, scope);

test("templates split into text and trimmed expressions, and a lone expression keeps its type", () => {
	expect(splitTemplate("Hi {{ body.data.id }}, {{headers.x-shop}}!")).toEqual([{ text: "Hi " }, { expression: "body.data.id" }, { text: ", " }, { expression: "headers.x-shop" }, { text: "!" }]);
	expect(templateExpressions("a {{ x }} b {{ y }}")).toEqual(["x", "y"]);
	expect(wholeExpression("  {{ body.data.total }} ")).toBe("body.data.total");
	expect(wholeExpression("total {{ body.data.total }}")).toBeUndefined();
	expect(expressionPath("body")).toBe("body");
	expect(expressionPath("headers.x-shop")).toBe("headers.x-shop");
	expect(expressionPath("secrets.KEY")).toBeUndefined();
});

test("plain paths read values, with dashes and missing fields read as empty", () => {
	expect(run("headers.x-shop")).toBe("demo");
	expect(run("body.data.items[1].sku")).toBe("b");
	expect(run("body.data.items.first")).toBeUndefined();
	expect(run("body.data.missing.deeper")).toBeUndefined();
});

test("member chains, optional chaining and calls on allowed owners work out without running code", () => {
	expect(run("body.data.items.map((item) => item.sku).join(',')")).toBe("a,b");
	expect(run("body.data.items.filter(({ qty }) => qty > 2).length")).toBe(1);
	expect(run("body.data.items.reduce((sum, { qty = 0 }) => sum + qty, 0)")).toBe(5);
	expect(run("body.data.items.map(([first] ) => first)")).toEqual([undefined, undefined]);
	expect(run("[[1, 2, 3]].map(([first, ...others]) => others.length + first)")).toEqual([3]);
	expect(run("[1, 2].map((...all) => all.length)")).toEqual([3, 3]);
	expect(run("[{ a: 1 }].map(({ ['a']: renamed }) => renamed)")).toEqual([1]);
	expect(run("[null].map(({ a }) => a)")).toEqual([undefined]);
	expect(run("[[1, , 3]].map(([x, , z]) => x + z)")).toEqual([4]);
	expect(run("body.data.customer?.email.toUpperCase()")).toBe("MIA@EXAMPLE.COM");
	expect(run("body.missing?.email.toUpperCase()")).toBeUndefined();
	expect(run("body.missing?.()")).toBeUndefined();
	expect(run("body.data.customer.name?.trim()")).toBeUndefined();
	expect(run("body['data']['id']")).toBe("ord_1");
	expect(run("Math.max(...[1, 5, 3])")).toBe(5);
	expect(run("Object.keys(data)")).toEqual(["count"]);
	expect(run("parseInt('42', 10) + Number('1')")).toBe(43);
	expect(() => run("new Date(0)")).toThrow("can't create objects with new");
});

test("operators, literals, templates, objects and conditionals evaluate like JavaScript", () => {
	expect(run("headers.signature ? 200 : 401")).toBe(200);
	expect(run("headers.missing ? 200 : 401")).toBe(401);
	expect(run("`${body.data.id}-${data.count}`")).toBe("ord_1-2");
	expect(run("[1, ...body.tags, , 2]")).toEqual([1, "paid", "new", undefined, 2]);
	expect(run("({ a: 1, 'b': 2, ['c' + 1]: 3, ...{ d: 4 } })")).toEqual({
		a: 1,
		b: 2,
		c1: 3,
		d: 4,
	});
	expect(run("!data.count")).toBe(false);
	expect(run("-data.count + +'3' + ~0")).toBe(0);
	expect(run("typeof body + typeof data.count")).toBe("objectnumber");
	expect(run("void 0")).toBeUndefined();
	expect(run("[1 + 1, 5 - 2, 2 * 3, 9 / 3, 7 % 4, 2 ** 3]")).toEqual([2, 3, 6, 3, 3, 8]);
	expect(run("[1 == '1', 1 != 2, 1 === 1, 1 !== 1, 1 < 2, 2 <= 2, 3 > 4, 4 >= 4]")).toEqual([true, true, true, false, true, true, false, true]);
	expect(run("[6 & 3, 6 | 1, 6 ^ 2, 1 << 3, -16 >> 2, -1 >>> 28]")).toEqual([2, 7, 4, 8, -4, 15]);
	expect(run("['count' in data, 'x' in data, 'a' in 'abc']")).toEqual([true, false, false]);
	expect(run("data.count && 'yes'")).toBe("yes");
	expect(run("0 || 'fallback'")).toBe("fallback");
	expect(run("body.missing ?? 'none'")).toBe("none");
	expect(run("(data.count)")).toBe(2);
	expect(run("undefined")).toBeUndefined();
});

test("expressions the preview can't work out throw ExpressionUnknown, and real errors say what went wrong", () => {
	expect(() => run("/a/.test('a')")).toThrow(ExpressionUnknown);
	expect(() => run("body.tags.push('x')")).toThrow(ExpressionUnknown);
	expect(() => run("body.tags.map((tag) => { return tag; })")).toThrow(ExpressionUnknown);
	expect(() => run("[{ a: 1 }].map(({ ...rest }) => rest)")).toThrow(ExpressionUnknown);
	expect(() => run("body.data.items.at(0).sku.toString.call('x')")).toThrow(ExpressionUnknown);
	expect(() => run("body.data.id instanceof String")).toThrow(ExpressionUnknown);
	expect(() => run("1 ? 2 : 3 satisfies number")).toThrow();
	expect(() => run("body.nothing.value.trim()")).toThrow("Cannot read properties of undefined (reading 'value')");
	expect(() => run("body.data()")).toThrow("body.data is not a function");
	expect(() => run("body['data']()")).toThrow("body.[…] is not a function");
	expect(() => run("(1)()")).toThrow("It is not a function");
	expect(() => run("body['constructor']")).toThrow("constructor can't be used");
	expect(() => run("({ ['__proto__']: 1 })")).toThrow("__proto__ can't be used");
	expect(() => run("delete body.data")).toThrow("An expression can't delete values");
	expect(() => run("body +")).toThrow();
	expect(() => run("secrets.KEY")).toThrow("secrets isn't known here");
});

test("problems name what an expression may not do, and reads list the request values it uses", () => {
	expect(expressionProblem("")).toBe("Write an expression between {{ and }}");
	expect(expressionProblem("body.data.id")).toBeUndefined();
	expect(expressionProblem("body.data.id 1")).toMatch(/^\{\{ body\.data\.id 1 \}\}: Unexpected text after the expression/);
	expect(expressionProblem("data.count = 1")).toBe("{{ data.count = 1 }}: an expression can't assign values");
	expect(expressionProblem("body.tags.map(function (tag) { return tag; })")).toMatch(/can't define functions/);
	expect(expressionProblem("process.env")).toMatch(/process isn't known here; use body, headers/);
	expect(expressionProblem("body.__proto__ ?? 1")).toBe("{{ body.__proto__ ?? 1 }}: __proto__ can't be used");
	expect(expressionProblem("body.tags.map((tag, ...rest) => tag + rest)")).toBeUndefined();
	expect(expressionProblem("body.tags.map(([a = 1], { b }) => a + b)")).toBeUndefined();
	expect(expressionReads("headers.x-shop")).toEqual(["headers"]);
	expect(expressionReads("body.data.id + data.count + Math.max(1, 2)")).toEqual(["body", "data"]);
	expect(expressionReads("[1].map((body) => body)")).toEqual([]);
	expect(expressionReads("body +")).toEqual([]);
});
