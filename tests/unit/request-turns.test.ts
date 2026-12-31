import { expect, test } from "bun:test";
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
	expect(busy.release.length).toBe(5);
	expect(await takeTurn("other", signal, async () => "answer")).toBe("answer");
	busy.release[0]();
	await settle();
	expect(busy.release.length).toBe(6);
	busy.release[1]();
	await settle();
	busy.release.forEach((done) => done());
	await Promise.all(all);
});

test("a failed request gives its turn back", async () => {
	for (let index = 0; index < 6; index++) await expect(takeTurn("failing", signal, () => Promise.reject(Error("failed")))).rejects.toThrow("failed");
	expect(await takeTurn("failing", signal, async () => "answer")).toBe("answer");
});

test("somebody who disconnects leaves the queue, and an endless queue is refused", async () => {
	const { open, release } = heldRequests("queue");
	const running = Array.from({ length: 5 }, () => open());
	const gone = new AbortController();
	const left = open(gone.signal);
	gone.abort();
	await expect(left).rejects.toMatchObject({ code: "request_aborted" });
	await expect(open(gone.signal)).rejects.toMatchObject({ code: "request_aborted" });
	const waiting = Array.from({ length: 100 }, () => open());
	await expect(open()).rejects.toMatchObject({ code: "too_many_requests", status: 429 });
	const everybody = Promise.all([...running, ...waiting]);
	for (let index = 0; index < 105; index++) {
		await settle();
		release[index]();
	}

	await everybody;
	expect(release.length).toBe(105);
});
