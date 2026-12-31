import assert from "node:assert/strict";
import { test } from "node:test";
import { takeTurn } from "../../packages/domain/src/request-turns.ts";

const signal = new AbortController().signal;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function heldRequests(person: string) {
	const release: (() => void)[] = [];

	return { release, open: (own = signal) => takeTurn(person, own, () => new Promise<void>((resolve) => release.push(resolve))) };
}

test("one person's requests take turns while another person starts at once", async () => {
	const busy = heldRequests("busy");
	const all = Array.from({ length: 7 }, () => busy.open());
	await settle();
	assert.equal(busy.release.length, 5);
	assert.equal(await takeTurn("other", signal, async () => "answer"), "answer");
	busy.release[0]();
	await settle();
	assert.equal(busy.release.length, 6);
	busy.release[1]();
	await settle();
	busy.release.forEach((done) => done());
	await Promise.all(all);
});

test("a failed request gives its turn back", async () => {
	for (let index = 0; index < 6; index++)
		await assert.rejects(
			takeTurn("failing", signal, () => Promise.reject(Error("failed"))),
			/failed/,
		);
	assert.equal(await takeTurn("failing", signal, async () => "answer"), "answer");
});

test("somebody who disconnects leaves the queue, and an endless queue is refused", async () => {
	const { open, release } = heldRequests("queue");
	const running = Array.from({ length: 5 }, () => open());
	const gone = new AbortController();
	const left = open(gone.signal);
	gone.abort();
	await assert.rejects(left, { code: "request_aborted" });
	await assert.rejects(open(gone.signal), { code: "request_aborted" });
	const waiting = Array.from({ length: 100 }, () => open());
	await assert.rejects(open(), { code: "too_many_requests", status: 429 });
	const everybody = Promise.all([...running, ...waiting]);
	for (let index = 0; index < 105; index++) {
		await settle();
		release[index]();
	}

	await everybody;
	assert.equal(release.length, 105);
});
