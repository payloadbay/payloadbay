/** Run with other target address settings; the test runner allows private targets for every suite. */
export async function withTargetEnv(values: Record<string, string>, run: () => Promise<void>) {
	const env = process.env;
	const previous = Object.fromEntries(Object.keys(values).map((key) => [key, env[key]]));
	Object.assign(env, values);
	try {
		await run();
	} finally {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete env[key];
			else env[key] = value;
		}
	}
}
