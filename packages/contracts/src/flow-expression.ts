import { parseExpressionAt, type Node as AcornNode } from "acorn";
import { parseBodyPath } from "./routing.ts";

/**
 * Text with `{{ }}` expressions, as in `{{ body.data.id }}` or `{{ headers.signature ? 200 : 401 }}`. What stands between
 * the braces is a JavaScript expression over the request's values. A plain path such as `{{ headers.x-shop }}` is read as
 * a path, so header names with dashes and values that don't exist read as empty instead of failing. On the server an
 * expression runs as code; in the editor `evaluateExpression` works it out without running code, for the preview.
 */
export const expressionNames = ["body", "headers", "method", "contentType", "data", "metadata"] as const;

/** Globals an expression may use besides the request's values. */
const globalNames = ["Math", "JSON", "Number", "String", "Boolean", "Array", "Object", "Date", "parseInt", "parseFloat", "isNaN", "isFinite", "encodeURIComponent", "decodeURIComponent", "undefined", "NaN", "Infinity"] as const;

const expressionPattern = /\{\{([\s\S]*?)\}\}/g;

export type TemplatePart = { text: string } | { expression: string };

/** A template's plain text and expressions, in order. */
export function splitTemplate(template: string): TemplatePart[] {
	const parts: TemplatePart[] = [];
	let last = 0;
	for (const match of template.matchAll(expressionPattern)) {
		if (match.index > last) parts.push({ text: template.slice(last, match.index) });
		parts.push({ expression: match[1].trim() });
		last = match.index + match[0].length;
	}

	if (last < template.length) parts.push({ text: template.slice(last) });

	return parts;
}

/** The expressions of a template, in order. */
export const templateExpressions = (template: string) => splitTemplate(template).flatMap((part) => ("expression" in part ? [part.expression] : []));

/** Whether the template is one expression and nothing else: then its value keeps its type (a number stays a number). */
export function wholeExpression(template: string) {
	const parts = splitTemplate(template.trim());

	return parts.length === 1 && "expression" in parts[0] ? parts[0].expression : undefined;
}

/** The path an expression reads when it is only a path, such as `body.data.id` or `headers.x-shop`. */
export function expressionPath(expression: string) {
	const root = expression.replace(/[.[].*$/, "");
	if (!(expressionNames as readonly string[]).includes(root)) return undefined;
	const tail = expression.slice(root.length).replace(/^\./, "");
	if (!tail) return expression;

	return parseBodyPath(tail) === undefined ? undefined : expression;
}

type Parsed = { node: AcornNode } | { problem: string };

const parsedCache = new Map<string, Parsed>();

function parse(expression: string): Parsed {
	const cached = parsedCache.get(expression);
	if (cached) return cached;
	let result: Parsed;
	try {
		const node = parseExpressionAt(expression, 0, { ecmaVersion: "latest", preserveParens: true });
		result = expression.slice(node.end).trim() ? { problem: `Unexpected text after the expression: ${expression.slice(node.end).trim().slice(0, 20)}` } : { node };
	} catch (error) {
		result = { problem: error instanceof Error ? error.message.replace(/\s*\(\d+:\d+\)$/, "") : "It isn't a valid expression" };
	}

	if (parsedCache.size > 500) parsedCache.clear();
	parsedCache.set(expression, result);

	return result;
}

type AnyNode = AcornNode & Record<string, unknown>;

const banned: Record<string, string> = {
	AssignmentExpression: "assign values",
	UpdateExpression: "change values",
	NewExpression: "create objects with new",
	FunctionExpression: "define functions; use an arrow function such as (item) => item.id",
	ClassExpression: "define classes",
	ThisExpression: "use this",
	AwaitExpression: "wait for anything",
	YieldExpression: "yield",
	ImportExpression: "import anything",
	TaggedTemplateExpression: "use tagged templates",
	MetaProperty: "use import.meta",
	SequenceExpression: "chain expressions with commas",
};

/** Walks an expression's syntax tree, calling `visit` with every node and the names arrow functions bring into scope. */
function walk(node: AnyNode, scope: Set<string>, visit: (node: AnyNode, scope: Set<string>) => void) {
	visit(node, scope);
	let inner = scope;
	if (node.type === "ArrowFunctionExpression") {
		inner = new Set(scope);
		for (const param of node.params as AnyNode[]) for (const name of patternNames(param)) inner.add(name);
	}

	for (const [key, value] of Object.entries(node)) {
		if (key === "type" || key === "start" || key === "end") continue;
		if (node.type === "MemberExpression" && key === "property" && !node.computed) continue;
		if (node.type === "Property" && key === "key" && !node.computed) continue;
		if (node.type === "ArrowFunctionExpression" && key === "params") continue;
		const children = Array.isArray(value) ? value : [value];
		for (const child of children) if (child && typeof child === "object" && typeof (child as AnyNode).type === "string") walk(child as AnyNode, inner, visit);
	}
}

function patternNames(pattern: AnyNode): string[] {
	switch (pattern.type) {
		case "Identifier":
			return [pattern.name as string];
		case "AssignmentPattern":
			return patternNames(pattern.left as AnyNode);
		case "RestElement":
			return patternNames(pattern.argument as AnyNode);
		case "ArrayPattern":
			return (pattern.elements as (AnyNode | null)[]).flatMap((element) => (element ? patternNames(element) : []));
		case "ObjectPattern":
			return (pattern.properties as AnyNode[]).flatMap((property) => patternNames((property.type === "RestElement" ? property : property.value) as AnyNode));
		default:
			return [];
	}
}

/** The request values an expression reads: `body`, `headers` and so on. */
export function expressionReads(expression: string): string[] {
	if (expressionPath(expression)) return [expression.replace(/[.[].*$/, "")];
	const parsed = parse(expression);
	if ("problem" in parsed) return [];
	const found = new Set<string>();
	walk(parsed.node as AnyNode, new Set(), (node, scope) => {
		if (node.type === "Identifier" && !scope.has(node.name as string) && (expressionNames as readonly string[]).includes(node.name as string)) found.add(node.name as string);
	});

	return [...found];
}

/** Why an expression can't be used, or undefined when it can. */
export function expressionProblem(expression: string): string | undefined {
	if (!expression) return "Write an expression between {{ and }}";
	if (expressionPath(expression)) return undefined;
	const parsed = parse(expression);
	if ("problem" in parsed) return `{{ ${expression} }}: ${parsed.problem}`;
	let problem: string | undefined;
	walk(parsed.node as AnyNode, new Set(), (node, scope) => {
		if (problem) return;
		if (banned[node.type]) problem = `{{ ${expression} }}: an expression can't ${banned[node.type]}`;
		else if (node.type === "Identifier" && !scope.has(node.name as string) && !(expressionNames as readonly string[]).includes(node.name as string) && !(globalNames as readonly string[]).includes(node.name as string)) problem = `{{ ${expression} }}: ${node.name as string} isn't known here; use ${expressionNames.join(", ")}`;
		else if (node.type === "MemberExpression" && !node.computed && blockedMembers.has((node.property as AnyNode).name as string)) problem = `{{ ${expression} }}: ${(node.property as AnyNode).name as string} can't be used`;
	});

	return problem;
}

const blockedMembers = new Set(["constructor", "__proto__", "prototype", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__"]);

/** An expression the editor can't work out by itself; a test of the flow runs it for real. */
export class ExpressionUnknown extends Error {}

function readPath(scope: Record<string, unknown>, path: string): unknown {
	let current: unknown = scope;
	for (const segment of path.split(/[.[\]]+/).filter(Boolean)) {
		if (Array.isArray(current)) {
			if (!/^[0-9]+$/.test(segment)) return undefined;
			current = current[Number(segment)];
		} else {
			if (current === null || typeof current !== "object" || !Object.hasOwn(current, segment)) return undefined;
			current = (current as Record<string, unknown>)[segment];
		}
	}

	return current;
}

const globals: Record<string, unknown> = {
	Math,
	JSON,
	Number,
	String,
	Boolean,
	Array,
	Object,
	Date,
	parseInt,
	parseFloat,
	isNaN,
	isFinite,
	encodeURIComponent,
	decodeURIComponent,
	undefined,
	NaN,
	Infinity,
};

/** Constructors whose own functions may be called: `Math.round`, `Object.keys`, `JSON.stringify`, `Date.now` and so on. */
const callableOwners = new Set<unknown>([Math, JSON, Number, String, Boolean, Array, Object, Date]);

/** Methods that would change a value in place: the preview never changes the request it shows. */
const mutating = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "assign", "defineProperty", "defineProperties", "setPrototypeOf", "freeze", "seal", "preventExtensions"]);

/**
 * Works out an expression over the request's values without running code, as the editor's preview. Plain JavaScript
 * reading values, comparing, calculating and calling the usual methods of strings, numbers, lists and objects works;
 * anything else throws `ExpressionUnknown`, and a test of the flow shows the real value.
 */
export function evaluateExpression(expression: string, scope: Record<string, unknown>): unknown {
	if (expressionPath(expression)) return readPath(scope, expression);
	const parsed = parse(expression);
	if ("problem" in parsed) throw new Error(parsed.problem);
	if (expressionProblem(expression)) throw new Error(expressionProblem(expression));

	return evaluate(parsed.node as AnyNode, new Map(Object.entries(scope)));
}

function evaluate(node: AnyNode, names: Map<string, unknown>): unknown {
	switch (node.type) {
		case "Literal":
			if (node.regex) throw new ExpressionUnknown("Regular expressions run in a test");

			return node.value;
		case "Identifier": {
			const name = node.name as string;
			if (names.has(name)) return names.get(name);
			if (name in globals) return globals[name];
			throw new Error(`${name} isn't known here`);
		}

		case "TemplateLiteral": {
			const quasis = node.quasis as AnyNode[];
			const expressions = node.expressions as AnyNode[];

			return quasis.map((quasi, index) => String((quasi.value as { cooked: string }).cooked) + (index < expressions.length ? String(evaluate(expressions[index], names)) : "")).join("");
		}

		case "ArrayExpression":
			return (node.elements as (AnyNode | null)[]).flatMap((element) => (!element ? [undefined] : element.type === "SpreadElement" ? [...(evaluate(element.argument as AnyNode, names) as unknown[])] : [evaluate(element, names)]));
		case "ObjectExpression": {
			const result: Record<string, unknown> = {};
			for (const property of node.properties as AnyNode[]) {
				if (property.type === "SpreadElement") Object.assign(result, evaluate(property.argument as AnyNode, names));
				else {
					const key = property.computed ? String(evaluate(property.key as AnyNode, names)) : (((property.key as AnyNode).name ?? (property.key as AnyNode).value) as string);
					if (blockedMembers.has(key)) throw new Error(`${key} can't be used`);
					result[key] = evaluate(property.value as AnyNode, names);
				}
			}

			return result;
		}

		case "UnaryExpression": {
			if (node.operator === "delete") throw new Error("An expression can't delete values");
			if (node.operator === "typeof" && (node.argument as AnyNode).type === "Identifier" && !names.has((node.argument as AnyNode).name as string) && !(((node.argument as AnyNode).name as string) in globals)) return "undefined";
			const value = evaluate(node.argument as AnyNode, names);
			switch (node.operator) {
				case "!":
					return !value;
				case "-":
					return -(value as number);
				case "+":
					return +(value as number);
				case "~":
					return ~(value as number);
				case "typeof":
					return typeof value;
				case "void":
					return undefined;
			}

			throw new ExpressionUnknown(String(node.operator));
		}

		case "BinaryExpression": {
			const left = evaluate(node.left as AnyNode, names) as never;
			const right = evaluate(node.right as AnyNode, names) as never;
			switch (node.operator) {
				case "+":
					return (left as number) + (right as number);
				case "-":
					return left - right;
				case "*":
					return left * right;
				case "/":
					return left / right;
				case "%":
					return left % right;
				case "**":
					return (left as number) ** (right as number);
				case "==":
					return left == right;
				case "!=":
					return left != right;
				case "===":
					return left === right;
				case "!==":
					return left !== right;
				case "<":
					return left < right;
				case "<=":
					return left <= right;
				case ">":
					return left > right;
				case ">=":
					return left >= right;
				case "&":
					return left & right;
				case "|":
					return left | right;
				case "^":
					return left ^ right;
				case "<<":
					return left << right;
				case ">>":
					return left >> right;
				case ">>>":
					return left >>> right;
				case "in":
					return right !== null && typeof right === "object" && Object.hasOwn(right as object, left as string);
			}

			throw new ExpressionUnknown(String(node.operator));
		}

		case "LogicalExpression": {
			const left = evaluate(node.left as AnyNode, names);
			if (node.operator === "&&") return left && evaluate(node.right as AnyNode, names);
			if (node.operator === "||") return left || evaluate(node.right as AnyNode, names);

			return left ?? evaluate(node.right as AnyNode, names);
		}

		case "ConditionalExpression":
			return evaluate(node.test as AnyNode, names) ? evaluate(node.consequent as AnyNode, names) : evaluate(node.alternate as AnyNode, names);
		case "ChainExpression":
			return evaluateChain(node.expression as AnyNode, names).value;
		case "MemberExpression":
		case "CallExpression":
			return evaluateChain(node, names).value;
		case "ArrowFunctionExpression":
			return (...args: unknown[]) => {
				const inner = new Map(names);
				(node.params as AnyNode[]).forEach((param, index) => bind(param, args[index], inner, args.slice(index)));
				if ((node.body as AnyNode).type === "BlockStatement") throw new ExpressionUnknown("Arrow functions with a body run in a test");

				return evaluate(node.body as AnyNode, inner);
			};

		case "ParenthesizedExpression":
			return evaluate(node.expression as AnyNode, names);
	}

	throw new ExpressionUnknown(node.type);
}

function bind(pattern: AnyNode, value: unknown, names: Map<string, unknown>, rest: unknown[]) {
	switch (pattern.type) {
		case "Identifier":
			names.set(pattern.name as string, value);

			return;
		case "AssignmentPattern":
			bind(pattern.left as AnyNode, value === undefined ? evaluate(pattern.right as AnyNode, names) : value, names, rest);

			return;
		case "RestElement":
			bind(pattern.argument as AnyNode, rest, names, []);

			return;
		case "ArrayPattern": {
			const list = Array.isArray(value) ? value : [];
			(pattern.elements as (AnyNode | null)[]).forEach((element, index) => element && bind(element, element.type === "RestElement" ? list.slice(index) : list[index], names, list.slice(index)));

			return;
		}

		case "ObjectPattern":
			for (const property of pattern.properties as AnyNode[]) {
				if (property.type === "RestElement") throw new ExpressionUnknown("Rest properties run in a test");
				const key = property.computed ? String(evaluate(property.key as AnyNode, names)) : (((property.key as AnyNode).name ?? (property.key as AnyNode).value) as string);
				bind(property.value as AnyNode, value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined, names, []);
			}

			return;
	}

	throw new ExpressionUnknown(pattern.type);
}

/** Member reads and calls, with `?.` ending the chain early: returns the value and, for a method, what it belongs to. */
function evaluateChain(node: AnyNode, names: Map<string, unknown>): { value: unknown; owner?: unknown; short?: boolean } {
	if (node.type === "MemberExpression") {
		const object = evaluateChain(node.object as AnyNode, names);
		if (object.short) return object;
		if ((object.value === null || object.value === undefined) && node.optional) return { value: undefined, short: true };
		const key = node.computed ? evaluate(node.property as AnyNode, names) : ((node.property as AnyNode).name as string);
		if (typeof key === "string" && blockedMembers.has(key)) throw new Error(`${key} can't be used`);
		if (object.value === null || object.value === undefined) throw new TypeError(`Cannot read properties of ${String(object.value)} (reading '${String(key)}')`);

		return { value: (object.value as Record<PropertyKey, unknown>)[key as PropertyKey], owner: object.value };
	}

	if (node.type === "CallExpression") {
		const callee = evaluateChain(node.callee as AnyNode, names);
		if (callee.short) return callee;
		if ((callee.value === null || callee.value === undefined) && node.optional) return { value: undefined, short: true };
		if (typeof callee.value !== "function") throw new TypeError(`${describe(node.callee as AnyNode)} is not a function`);
		const name = (node.callee as AnyNode).type === "MemberExpression" ? ((node.callee as AnyNode).property as AnyNode).name : undefined;
		if (typeof name === "string" && mutating.has(name)) throw new ExpressionUnknown(`${name} runs in a test`);
		const owner = callee.owner;
		const allowed = owner === undefined ? Object.values(globals).includes(callee.value) || isArrow(node.callee as AnyNode, names) : callableOwners.has(owner) || ["string", "number", "boolean"].includes(typeof owner) || Array.isArray(owner) || (owner !== null && typeof owner === "object" && Object.getPrototypeOf(owner) === Object.prototype) || owner instanceof Date;
		if (!allowed || callee.value === Function || callee.value === globalThis.eval) throw new ExpressionUnknown("This call runs in a test");
		const args = (node.arguments as AnyNode[]).flatMap((argument) => (argument.type === "SpreadElement" ? [...(evaluate(argument.argument as AnyNode, names) as unknown[])] : [evaluate(argument, names)]));

		return { value: (callee.value as (...args: unknown[]) => unknown).apply(owner, args) };
	}

	if (node.type === "ChainExpression") return evaluateChain(node.expression as AnyNode, names);

	return { value: evaluate(node, names) };
}

const isArrow = (node: AnyNode, names: Map<string, unknown>) => node.type === "Identifier" && names.has(node.name as string) && typeof names.get(node.name as string) === "function";

function describe(node: AnyNode): string {
	if (node.type === "Identifier") return node.name as string;
	if (node.type === "MemberExpression") return `${describe(node.object as AnyNode)}.${node.computed ? "[…]" : ((node.property as AnyNode).name as string)}`;

	return "It";
}
