import { test } from "node:test";
import assert from "node:assert/strict";
import "../helpers/component.ts";
import { bindApiCacheToUser, peekApiCache, resetApiCache, useApiResource } from "@lib/use-api-resource";
import { cleanup, render, act } from "../helpers/component.ts";

async function load(path: string) {
	const original = globalThis.fetch;
	globalThis.fetch = (async () => new Response(JSON.stringify({ path }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

	function Probe() {
		useApiResource(path);

		return null;
	}

	await render(<Probe />);
	await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
	globalThis.fetch = original;
	await cleanup();
}

test("the cache is forgotten on sign-out and when another account takes over", async () => {
	bindApiCacheToUser("first");
	await load("/overview");
	assert.ok(peekApiCache("/overview"));
	bindApiCacheToUser("first");
	assert.ok(peekApiCache("/overview"));
	bindApiCacheToUser("second");
	assert.equal(peekApiCache("/overview"), undefined);

	await load("/overview");
	assert.ok(peekApiCache("/overview"));
	resetApiCache();
	assert.equal(peekApiCache("/overview"), undefined);
});

test("a change of account drops the cache even from no account, and late reads never repopulate it", async () => {
	resetApiCache();
	await load("/early");
	bindApiCacheToUser("first");
	assert.equal(peekApiCache("/early"), undefined);
	await load("/members");
	bindApiCacheToUser("second");
	assert.equal(peekApiCache("/members"), undefined);

	let release: (() => void) | undefined;
	const original = globalThis.fetch;
	globalThis.fetch = (async () => {
		await new Promise<void>((resolve) => (release = resolve));

		return new Response(JSON.stringify({ owner: "second" }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;

	function Probe() {
		useApiResource("/slow");

		return null;
	}

	await render(<Probe />);
	resetApiCache();
	await act(async () => {
		release?.();
		await new Promise((resolve) => setTimeout(resolve, 20));
	});
	globalThis.fetch = original;
	await cleanup();
	assert.equal(peekApiCache("/slow"), undefined);
});
