import { defaultFlow, defaultResponse, flowDefinition, upgradeFlow, flowProblems, httpMethods, type FlowDefinition, type FlowNode, type FlowResponse, type HttpMethod } from "../../../contracts/src/flow.ts";
import { hmacTemplate } from "../templates/hmac.ts";
import { stripeTemplate } from "../templates/stripe.ts";
import { twitchTemplate } from "../templates/twitch.ts";
import { unverifiedTemplate } from "../templates/unverified.ts";

/**
 * Turns a route written as two stage scripts into flow nodes, without changing what the route does.
 *
 * Only shapes whose behavior the nodes reproduce are converted: the built-in ingress templates, plain answers and
 * deliveries, and code that runs before a plain answer or delivery (it becomes a Code node). Anything else stays a
 * Script node, which runs the script exactly as written.
 */

/** How a stage came out: as nodes, as a Code node plus nodes, kept as a Script node, or empty. */
export type StageConversion = "nodes" | "code" | "script" | "empty";

export type ScriptConversion = { flow: FlowDefinition; ingress: StageConversion; processing: StageConversion };

// ---------------------------------------------------------------------------------------------------------------------
// Reading the source

/** Skips a string, template literal, regular expression or comment starting at `at`; returns the index after it, or `at`. */
function skipLiteral(source: string, at: number) {
	const char = source[at];
	if (char === "/" && source[at + 1] === "/") {
		const end = source.indexOf("\n", at);

		return end < 0 ? source.length : end;
	}

	if (char === "/" && source[at + 1] === "*") {
		const end = source.indexOf("*/", at + 2);

		return end < 0 ? source.length : end + 2;
	}

	if (char === '"' || char === "'" || char === "`") {
		let index = at + 1;
		while (index < source.length && source[index] !== char) index += source[index] === "\\" ? 2 : 1;

		return index + 1;
	}

	// A regular expression literal: a slash after an operator or an opening bracket.
	if (char === "/") {
		const before = source.slice(0, at).trimEnd().at(-1) ?? "";
		if (!before || "(,=:[!&|?{};".includes(before)) {
			let index = at + 1;
			let inClass = false;
			while (index < source.length && source[index] !== "\n") {
				const current = source[index];
				if (current === "\\") index += 2;
				else {
					if (current === "[") inClass = true;
					else if (current === "]") inClass = false;
					else if (current === "/" && !inClass) break;
					index += 1;
				}
			}

			return index + 1;
		}
	}

	return at;
}

/** The index of the `}` that closes the `{` at `open`, skipping strings and comments; -1 when it doesn't close. */
function closingBrace(source: string, open: number) {
	let depth = 0;
	for (let index = open; index < source.length;) {
		const skipped = skipLiteral(source, index);
		if (skipped !== index) {
			index = skipped;
			continue;
		}

		if (source[index] === "{") depth += 1;
		else if (source[index] === "}") {
			depth -= 1;
			if (depth === 0) return index;
		}

		index += 1;
	}

	return -1;
}

/** Drops comments, collapses whitespace and quotes, so two spellings of the same code compare equal. Literals keep their text. */
export function normalize(code: string) {
	const literals: string[] = [];
	let out = "";
	for (let index = 0; index < code.length;) {
		const skipped = skipLiteral(code, index);
		if (skipped !== index) {
			const literal = code.slice(index, skipped);
			if (literal.startsWith("//") || literal.startsWith("/*")) out += " ";
			else {
				const plain = (literal.startsWith("'") || literal.startsWith("`")) && !literal.includes('"') && !literal.includes("${");
				literals.push(plain ? '"' + literal.slice(1, -1) + '"' : literal);
				out += `\u0000${literals.length - 1}\u0000`;
			}

			index = skipped;
			continue;
		}

		out += code[index];
		index += 1;
	}

	return (
		out
			.replace(/\s+/g, " ")
			// No space next to punctuation, except inside words such as `return ctx`.
			.replace(/\s*([{}()[\],;:=?!&|<>+\-*/.])\s*/g, "$1")
			// Trailing commas.
			.replace(/,([}\])])/g, "$1")
			.trim()
			.replace(/\u0000(\d+)\u0000/g, (_, index: string) => literals[Number(index)])
			// `ctx.secrets["NAME"]` is `ctx.secrets.NAME`.
			.replace(/ctx\.secrets\["([A-Za-z_][A-Za-z0-9_]*)"\]/g, "ctx.secrets.$1")
	);
}

type Handler = { name: string; param: string; body: string };

/** The exported functions of a script: HTTP method handlers for ingress, the default export for processing. */
function functionsOf(source: string, kind: "ingress" | "processing"): Handler[] | null {
	const pattern = kind === "ingress" ? /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s*\(\s*([A-Za-z_$][\w$]*)[^)]*\)[^{]*\{/g : /export\s+default\s+(?:async\s+)?function\s*([A-Za-z_$][\w$]*)?\s*\(\s*([A-Za-z_$][\w$]*)[^)]*\)[^{]*\{/g;
	const handlers: Handler[] = [];
	let rest = "";
	let last = 0;
	for (const match of source.matchAll(pattern)) {
		const open = match.index + match[0].length - 1;
		const close = closingBrace(source, open);
		if (close < 0) return null;
		handlers.push({ name: match[1] ?? "default", param: match[2], body: source.slice(open + 1, close) });
		rest += source.slice(last, match.index);
		last = close + 1;
	}

	rest += source.slice(last);
	// Anything besides the functions (imports, helpers, constants) may be used by them: such scripts stay as they are.
	if (!handlers.length || normalize(rest) !== "") return null;

	return handlers;
}

/** A body that only calls another handler, `return await POST(ctx);`. */
function delegateOf(handler: Handler) {
	const match = new RegExp(`^return(?: await)? (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\\(${handler.param}\\);$`).exec(normalize(handler.body));

	return match?.[1];
}

/** Renames the handler's parameter to `ctx`, which the patterns and Code nodes use. */
function withCtx(handler: Handler) {
	return handler.param === "ctx" ? handler.body : handler.body.replace(new RegExp(`(?<![\\w$.])${handler.param.replace(/\$/g, "\\$")}(?![\\w$])`, "g"), "ctx");
}

// ---------------------------------------------------------------------------------------------------------------------
// Patterns

const string = `"((?:[^"\\\\]|\\\\.)*)"`;

const slots: Record<string, string> = {
	SECRET: "([A-Za-z_][A-Za-z0-9_]*)",
	HEADER: string,
	STATUS: "([1-5][0-9][0-9])",
	BODY: string,
	TYPE: string,
	DELAY: "([0-9]{1,7})",
};

/** A regular expression for normalized code, from a sample in which `__SLOT_NAME__` marks the parts that may vary. */
function pattern(sample: string) {
	const escaped = normalize(sample).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
	const names: string[] = [];
	const source = escaped.replace(/__SLOT_([A-Z]+)__/g, (_, name: string) => {
		names.push(name);

		return slots[name];
	});

	return { regex: new RegExp(`^${source}$`), names };
}

function read(compiled: ReturnType<typeof pattern>, code: string) {
	const match = compiled.regex.exec(code);
	if (!match) return null;
	const values: Record<string, string> = {};
	compiled.names.forEach((name, index) => {
		const raw = match[index + 1];
		values[name] = slots[name] === string ? (JSON.parse(`"${raw}"`) as string) : raw;
	});

	return values;
}

const accept = {
	plain: pattern(`return ctx.accept({ event: { body: ctx.request.body, contentType: ctx.request.contentType }, response: { status: __SLOT_STATUS__, body: __SLOT_BODY__ } });`),
	typed: pattern(`return ctx.accept({ event: { body: ctx.request.body, contentType: ctx.request.contentType }, response: { status: __SLOT_STATUS__, headers: { "content-type": __SLOT_TYPE__ }, body: __SLOT_BODY__ } });`),
};

/** The answer of a plain `ctx.accept`, which stores the event as received. */
function readAccept(code: string): FlowResponse | null {
	const values = read(accept.plain, code) ?? read(accept.typed, code);

	return values && { status: Number(values.STATUS), contentType: values.TYPE ?? "text/plain", body: values.BODY };
}

/** A built-in template with the secret, header and answer as slots. */
function templatePattern(source: string, secret: string) {
	const sample = source
		.replace(`ctx.secrets.${secret}`, "ctx.secrets.__SLOT_SECRET__")
		.replace('"x-payloadbay-signature"', "__SLOT_HEADER__")
		.replace(/response: \{ status: \d+, body: "[^"]*" \}/, "response: { status: __SLOT_STATUS__, body: __SLOT_BODY__ }");

	return pattern(sample);
}

const unwrap = (source: string) => source.slice(source.indexOf("{") + 1, source.lastIndexOf("}"));

const verifyTemplates = [
	{ provider: "hmac" as const, compiled: templatePattern(hmacTemplate.body, "SIGNING_SECRET"), metadata: undefined },
	{ provider: "stripe" as const, compiled: templatePattern(unwrap(stripeTemplate.source), "STRIPE_WEBHOOK_SECRET"), metadata: undefined },
	{
		provider: "twitch" as const,
		compiled: templatePattern(unwrap(twitchTemplate.source), "TWITCH_WEBHOOK_SECRET"),
		// The template stores these two headers; Respond renders them from the request.
		metadata: { providerMessageId: "{{ headers.twitch-eventsub-message-id }}", messageType: "{{ headers.twitch-eventsub-message-type }}" },
	},
];

const unverified = pattern(unverifiedTemplate.body.replace(/status: \d+, body: "[^"]*"/, "status: __SLOT_STATUS__, body: __SLOT_BODY__"));

const processingPatterns = {
	complete: pattern(`return ctx.complete();`),
	fail: pattern(`return ctx.fail({ reason: __SLOT_BODY__ });`),
	retry: pattern(`return ctx.retry({ reason: __SLOT_BODY__ });`),
	retryDelayed: pattern(`return ctx.retry({ reason: __SLOT_BODY__, delayMs: __SLOT_DELAY__ });`),
};

const targetCall = new RegExp(`^ctx\\.setTarget\\((${string}(?:,${string})*)\\);`);

/**
 * Code before a final statement that the flow reproduces: the code may not return or answer on its own, so it runs
 * to the end each time. Returns the code (as written) and the final statement (normalized).
 */
function splitTail(body: string, final: RegExp, forbidden: RegExp) {
	const starts = [...body.matchAll(final)];
	const start = starts.at(-1)?.index;
	if (start === undefined) return null;
	const code = body.slice(0, start);
	const plain = normalize(code);
	if (!plain || /(^|[^\w$.])return([^\w$]|$)/.test(plain) || forbidden.test(plain)) return null;

	return { code: dedent(code), tail: normalize(body.slice(start)) };
}

function dedent(code: string) {
	const lines = code
		.replace(/^\s*\n/, "")
		.trimEnd()
		.split("\n");
	const indent = Math.min(...lines.filter((line) => line.trim()).map((line) => /^\s*/.exec(line)![0].length));

	return lines.map((line) => line.slice(indent)).join("\n");
}

// ---------------------------------------------------------------------------------------------------------------------
// Stages

type Chain = { nodes: FlowNode[]; edges: FlowDefinition["edges"] };

type IngressResult = { kind: StageConversion; methods: HttpMethod[] } & Chain;

const defaultAnswer = (): FlowNode => ({
	id: "respond",
	type: "respond",
	store: true,
	response: { ...defaultResponse },
});

/** A row of nodes, each connected to the next by its way on. */
function row(...nodes: FlowNode[]): Chain {
	return { nodes, edges: nodes.slice(1).map((node, index) => ({ from: nodes[index].id, port: nodes[index].type === "verify" ? "verified" : "next", to: node.id })) };
}

function convertIngress(source: string, convert = true): IngressResult {
	const all = [...httpMethods];
	if (!source.trim()) return { kind: "empty", methods: all, ...row(defaultAnswer()) };

	const keep = (): IngressResult => ({
		kind: "script",
		methods: all,
		...row({
			id: "ingress_script",
			type: "script",
			stage: "ingress",
			body: source,
		}),
	});

	const handlers = convert ? functionsOf(source, "ingress") : null;
	if (!handlers) return keep();
	const own = handlers.filter((handler) => !delegateOf(handler));
	// Every method has to run the same code: one handler with a body, the others calling it.
	if (own.length !== 1 || handlers.some((handler) => delegateOf(handler) && delegateOf(handler) !== own[0].name)) return keep();
	const methods = httpMethods.filter((method) => handlers.some((handler) => handler.name === method));
	const body = withCtx(own[0]);
	const plain = normalize(body);

	const simple = read(unverified, plain);
	const answer = simple ? { status: Number(simple.STATUS), contentType: "text/plain", body: simple.BODY } : readAccept(plain);
	if (answer)
		return {
			kind: "nodes",
			methods,
			...row({
				id: "respond",
				type: "respond",
				store: true,
				response: answer,
			}),
		};

	for (const template of verifyTemplates) {
		const values = read(template.compiled, plain);
		if (!values) continue;

		return {
			kind: "nodes",
			methods,
			...row(
				{
					id: "verify",
					type: "verify",
					provider: template.provider,
					secret: values.SECRET,
					...(template.provider === "hmac" ? { header: values.HEADER } : {}),
				},
				{
					id: "respond",
					type: "respond",
					store: true,
					response: { status: Number(values.STATUS), contentType: "text/plain", body: values.BODY },
					...(template.metadata ? { metadata: template.metadata } : {}),
				},
			),
		};
	}

	const split = splitTail(body, /return\s+ctx\.accept\s*\(/g, /ctx\.(accept|reject|respondOnly|setTarget)\(/);
	const response = split && readAccept(split.tail);
	if (split && response)
		return {
			kind: "code",
			methods,
			...row(
				{ id: "ingress_code", type: "code", body: split.code },
				{
					id: "respond",
					type: "respond",
					store: true,
					response,
				},
			),
		};

	return keep();
}

function convertProcessing(source: string, convert = true): { kind: StageConversion } & Chain {
	const send = (targets?: string[]): FlowNode => ({
		id: "send",
		type: "send",
		body: "event",
		...(targets ? { targets } : {}),
	});

	if (!source.trim()) return { kind: "empty", ...row(send()) };
	const keep = {
		kind: "script" as const,
		...row({
			id: "processing_script",
			type: "script",
			stage: "processing",
			body: source,
		}),
	};

	const handlers = convert ? functionsOf(source, "processing") : null;
	if (handlers?.length !== 1) return keep;
	const body = withCtx(handlers[0]);
	const plain = normalize(body);

	const targeted = targetCall.exec(plain);
	const targets = targeted ? (JSON.parse(`[${targeted[1]}]`) as string[]) : undefined;
	const rest = targeted ? plain.slice(targeted[0].length) : plain;
	if (read(processingPatterns.complete, rest)) return { kind: "nodes", ...row(send(targets)) };
	if (!targeted) {
		const failed = read(processingPatterns.fail, plain);
		if (failed) return { kind: "nodes", ...row({ id: "drop", type: "drop", reason: failed.BODY }) };
		const retry = read(processingPatterns.retry, plain) ?? read(processingPatterns.retryDelayed, plain);
		if (retry)
			return {
				kind: "nodes",
				...row({
					id: "retry",
					type: "retry",
					reason: retry.BODY,
					...(retry.DELAY ? { delayMs: Number(retry.DELAY) } : {}),
				}),
			};
	}

	const split = splitTail(body, /return\s+ctx\.complete\s*\(\s*\)\s*;?/g, /ctx\.(complete|retry|fail|setTarget)\(/);
	if (split && read(processingPatterns.complete, split.tail)) return { kind: "code", ...row({ id: "processing_code", type: "code", body: split.code }, send()) };

	return keep;
}

function assemble(ingress: IngressResult, processing: ReturnType<typeof convertProcessing>): ScriptConversion {
	// No code at all: the route does what a new one does.
	if (ingress.kind === "empty" && processing.kind === "empty") return { flow: defaultFlow(), ingress: "empty", processing: "empty" };
	const webhook: FlowNode = { id: "webhook", type: "webhook", methods: ingress.methods };
	const answer = ingress.nodes[ingress.nodes.length - 1];

	return {
		flow: {
			version: 1,
			nodes: [webhook, ...ingress.nodes, ...processing.nodes],
			edges: [{ from: webhook.id, port: "next", to: ingress.nodes[0].id }, ...ingress.edges, { from: answer.id, port: "next", to: processing.nodes[0].id }, ...processing.edges],
		},
		ingress: ingress.kind,
		processing: processing.kind,
	};
}

/** Whether the flow is valid and complete; answers that look like templates (`{{`) would be rendered, so they don't count. */
function sound(conversion: ScriptConversion) {
	const literal = conversion.flow.nodes.every((node) => !(node.type === "respond" && node.response.body.includes("{{")));

	return literal && flowDefinition.safeParse(conversion.flow).success && flowProblems(conversion.flow).length === 0;
}

/** The flow of a route written as two stage scripts, with each stage turned into nodes where that keeps its behavior. */
export function convertScripts(scripts: { ingress: string; processing: string }): ScriptConversion {
	// The best result first; a stage whose nodes don't hold up stays a Script node.
	for (const [ingress, processing] of [
		[true, true],
		[false, true],
		[true, false],
		[false, false],
	]) {
		const assembled = assemble(convertIngress(scripts.ingress, ingress), convertProcessing(scripts.processing, processing));
		// What a failed signature answered becomes a Respond node of its own, like in every flow saved before.
		const conversion = { ...assembled, flow: upgradeFlow(assembled.flow) };
		if (sound(conversion) || (!ingress && !processing)) return conversion;
	}

	throw new Error("unreachable");
}
