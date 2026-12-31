import { AppError } from "../../contracts/src/errors.ts";

/** How many requests of one person run at the same time, and how many more may wait. */
const limits = { running: 5, waiting: 100 };

type Turns = { running: number; waiting: (() => void)[] };

const people = new Map<string, Turns>();

/**
 * Runs a request when it's this person's turn. Everybody shares one set of database connections, so without turns a single
 * person could keep all of them busy. Opening a page with many parts only waits a moment; nobody else notices.
 */
export async function takeTurn<T>(userId: string, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
	let turns = people.get(userId);
	if (!turns) people.set(userId, (turns = { running: 0, waiting: [] }));
	if (turns.running < limits.running) turns.running++;
	else {
		if (turns.waiting.length >= limits.waiting) throw new AppError("too_many_requests", 429, "Too many requests at once. Try again in a moment");
		await waitForTurn(turns, signal);
	}

	try {
		return await run();
	} finally {
		// The next one takes over this turn, so the number of running requests stays the same.
		const next = turns.waiting.shift();
		if (next) next();
		else if (--turns.running === 0) people.delete(userId);
	}
}

function waitForTurn(turns: Turns, signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		const leave = () => {
			turns.waiting.splice(turns.waiting.indexOf(start), 1);
			reject(new AppError("request_aborted", 499, "Request disconnected"));
		};

		const start = () => {
			signal.removeEventListener("abort", leave);
			resolve();
		};

		turns.waiting.push(start);
		signal.addEventListener("abort", leave, { once: true });
		if (signal.aborted) leave();
	});
}
