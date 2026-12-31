import { expect, test } from "bun:test";
import { deliverySharing } from "../../apps/worker/src/runner-lanes.ts";
import { readLimited } from "../../packages/domain/src/target-fetch.ts";

type Task = Parameters<ReturnType<typeof deliverySharing>["track"]>[0];

const helpers = (organization?: string) => ({ job: { flags: organization ? { ["organization:" + organization]: true } : null } }) as unknown as Parameters<Task>[1];

function heldTasks(sharing: ReturnType<typeof deliverySharing>) {
	const release: (() => void)[] = [];
	const task = sharing.track(() => new Promise<void>((resolve) => release.push(resolve)));

	return { start: (organization?: string) => task({}, helpers(organization)), release };
}

test("one organization leaves delivery slots for the others and gets them back", async () => {
	const sharing = deliverySharing(async () => 2, 16);
	const { start, release } = heldTasks(sharing);
	expect(await sharing.forbiddenFlags()).toEqual([]);
	const running = Array.from({ length: 12 }, () => start("a"));
	expect(await sharing.forbiddenFlags()).toEqual(["organization:a"]);
	running.push(start("b") as Promise<void>);
	expect(await sharing.forbiddenFlags()).toEqual(["organization:a"]);
	release.forEach((done) => done());
	await Promise.all(running);
	expect(await sharing.forbiddenFlags()).toEqual([]);
});

test("a single organization keeps the whole lane, and jobs from before the change still run", async () => {
	const sharing = deliverySharing(async () => 1, 2);
	const { start, release } = heldTasks(sharing);
	const running = [start("a"), start("a"), start()];
	expect(await sharing.forbiddenFlags()).toEqual([]);
	release.forEach((done) => done());
	await Promise.all(running);
});

test("an answer that never ends is read only up to the limit", async () => {
	let cancelled = false;
	let sent = 0;
	const endless = new Response(
		new ReadableStream({
			pull(controller) {
				sent++;
				controller.enqueue(new Uint8Array(1000));
			},
			cancel() {
				cancelled = true;
			},
		}),
	);
	expect((await readLimited(endless, 2500)).byteLength).toBe(2500);
	expect(cancelled).toBe(true);
	expect(sent).toBeLessThan(6);
	expect((await readLimited(new Response("short"), 2500)).toString()).toBe("short");
	expect((await readLimited(new Response(null), 2500)).byteLength).toBe(0);
});
