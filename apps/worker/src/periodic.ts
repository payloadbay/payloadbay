/** Runs a check now and then again and again, one at a time. A failed round is reported and doesn't stop the next one. */
export function startPeriodic(check: () => Promise<unknown>, failure: string, intervalMs: number) {
	let active: Promise<unknown> | undefined;

	const tick = () => {
		active ??= check()
			.catch(() => console.error(failure))
			.finally(() => {
				active = undefined;
			});
	};

	const timer = setInterval(tick, intervalMs);
	timer.unref();
	tick();

	return {
		async stop() {
			clearInterval(timer);
			await active;
		},
	};
}
