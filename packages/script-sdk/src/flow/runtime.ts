/**
 * Helpers the flow compiler pastes into a generated stage script. They run inside the sandbox next to the user's own
 * code, so they use only what a script may use: the context, `crypto.subtle` and the text codecs. Each helper is
 * emitted once and only when a step needs it.
 */
export const flowRuntime = {
	header: `function __header(headers: Record<string, string>, name: string): string | undefined {
	const wanted = name.toLowerCase();
	for (const key of Object.keys(headers)) if (key.toLowerCase() === wanted) return headers[key];

	return undefined;
}`,
	json: `function __json(body: Uint8Array): unknown {
	try {
		return JSON.parse(new TextDecoder().decode(body));
	} catch {
		return undefined;
	}
}`,
	field: `function __field(document: unknown, path: string): unknown {
	let current: unknown = document;
	for (const segment of path.split(/[.[\\]]+/).filter(Boolean)) {
		if (Array.isArray(current)) {
			if (!/^[0-9]+$/.test(segment)) return undefined;
			current = current[Number(segment)];
		} else {
			if (current === null || typeof current !== "object" || !Object.hasOwn(current, segment)) return undefined;
			current = (current as Record<string, unknown>)[segment];
		}
	}

	return current;
}`,
	matches: `function __matches(operator: string, found: unknown, expected?: string): boolean {
	const actual = found === undefined || found === null ? undefined : Array.isArray(found) ? found.map((item) => (typeof item === "string" ? item : JSON.stringify(item))) : typeof found === "string" ? found : typeof found === "object" ? JSON.stringify(found) : String(found);
	if (operator === "exists") return actual !== undefined;
	if (actual === undefined || expected === undefined) return operator === "not_equals";
	if (operator === "equals") return Array.isArray(actual) ? actual.includes(expected) : actual === expected;
	if (operator === "not_equals") return Array.isArray(actual) ? !actual.includes(expected) : actual !== expected;

	return Array.isArray(actual) ? actual.some((item) => item.includes(expected)) : actual.includes(expected);
}`,
	hmac: `async function __hmac(secret: string, payload: Uint8Array, signatureHex: string): Promise<boolean> {
	if (!/^[0-9a-f]{64}$/i.test(signatureHex)) return false;
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
	const signature = Uint8Array.from(signatureHex.match(/../g)!, (byte) => parseInt(byte, 16));

	return crypto.subtle.verify("HMAC", key, signature, new Uint8Array(payload));
}`,
	signature: `type __Signature = { kind: "verified" } | { kind: "failed" } | { kind: "respond"; response: ProviderResponse };`,
	verifyStripe: `async function __verifyStripe(request: { headers: Record<string, string>; body: Uint8Array }, secret: string): Promise<__Signature> {
	const entries = (__header(request.headers, "stripe-signature") ?? "").split(",").map((entry) => entry.trim().split("="));
	const timestamps = entries.filter(([key]) => key === "t");
	const timestamp = timestamps[0]?.[1] ?? "";
	if (timestamps.length !== 1 || !/^[0-9]+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return { kind: "failed" };
	const prefix = new TextEncoder().encode(timestamp + ".");
	const payload = new Uint8Array(prefix.length + request.body.length);
	payload.set(prefix);
	payload.set(request.body, prefix.length);
	for (const [scheme, value] of entries) if (scheme === "v1" && (await __hmac(secret, payload, value ?? ""))) return { kind: "verified" };

	return { kind: "failed" };
}`,
	verifyTwitch: `async function __verifyTwitch(request: { headers: Record<string, string>; body: Uint8Array }, secret: string): Promise<__Signature> {
	const id = __header(request.headers, "twitch-eventsub-message-id") ?? "";
	const timestamp = __header(request.headers, "twitch-eventsub-message-timestamp") ?? "";
	const signature = __header(request.headers, "twitch-eventsub-message-signature") ?? "";
	const age = Date.now() - Date.parse(timestamp);
	if (!id || !Number.isFinite(age) || age < -60000 || age > 600000 || !/^sha256=/i.test(signature)) return { kind: "failed" };
	const prefix = new TextEncoder().encode(id + timestamp);
	const payload = new Uint8Array(prefix.length + request.body.length);
	payload.set(prefix);
	payload.set(request.body, prefix.length);
	if (!(await __hmac(secret, payload, signature.slice(7)))) return { kind: "failed" };
	const type = __header(request.headers, "twitch-eventsub-message-type");
	if (type === "webhook_callback_verification") {
		const challenge = __field(__json(request.body), "challenge");
		if (typeof challenge !== "string") return { kind: "respond", response: { status: 400, headers: { "content-type": "text/plain" }, body: "Invalid challenge" } };

		return { kind: "respond", response: { status: 200, headers: { "content-type": "text/plain" }, body: challenge } };
	}

	if (type !== "notification" && type !== "revocation") return { kind: "respond", response: { status: 400, headers: { "content-type": "text/plain" }, body: "Unknown message type" } };

	return { kind: "verified" };
}`,
	verifyHmac: `async function __verifyHmac(request: { headers: Record<string, string>; body: Uint8Array }, secret: string, header: string): Promise<__Signature> {
	return (await __hmac(secret, request.body, __header(request.headers, header) ?? "")) ? { kind: "verified" } : { kind: "failed" };
}`,
	patchRequest: `function __patchRequest(ctx: IngressContext, patch?: IngressMiddlewarePatch): IngressContext {
	if (!patch?.request) return ctx;

	return { ...ctx, request: { ...ctx.request, headers: { ...ctx.request.headers, ...patch.request.headers }, contentType: patch.request.contentType ?? ctx.request.contentType } };
}`,
	patchEvent: `function __patchEvent(ctx: ProcessingContext, patch?: ProcessingMiddlewarePatch): ProcessingContext {
	if (!patch?.event) return ctx;
	const body = patch.event.body === undefined ? ctx.event.body : typeof patch.event.body === "string" ? new TextEncoder().encode(patch.event.body) : patch.event.body;

	return { ...ctx, event: { ...ctx.event, body, contentType: patch.event.contentType ?? ctx.event.contentType, metadata: { ...ctx.event.metadata, ...patch.event.metadata } } };
}`,
} as const;

export type FlowRuntimeHelper = keyof typeof flowRuntime;

/** Helpers in dependency order, so a helper is defined before one that calls it. */
export const flowRuntimeOrder: FlowRuntimeHelper[] = ["header", "json", "field", "matches", "hmac", "signature", "verifyStripe", "verifyTwitch", "verifyHmac", "patchRequest", "patchEvent"];

export const flowRuntimeDependencies: Partial<Record<FlowRuntimeHelper, FlowRuntimeHelper[]>> = {
	verifyStripe: ["header", "hmac", "signature"],
	verifyTwitch: ["header", "hmac", "json", "field", "signature"],
	verifyHmac: ["header", "hmac", "signature"],
};
