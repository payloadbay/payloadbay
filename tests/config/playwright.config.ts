import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

const port = process.env.PAB_TEST_PORT ?? "43179";
const artifact = process.env.PAB_TEST_ARTIFACT_DIR ?? "test-results/browser";

export default defineConfig({
	outputDir: resolve(artifact, "traces"),
	testDir: "../acceptance",
	fullyParallel: false,
	workers: 1,
	retries: 0,
	reporter: [["list"], ["junit", { outputFile: resolve(artifact, "junit.xml") }]],
	use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure" },
	webServer: {
		command: "bun run web:start",
		url: `http://localhost:${port}`,
		reuseExistingServer: false,
		gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
		// Node closes idle connections after a few seconds; a test that stays in the UI that long would then lose its next API call.
		env: { PORT: port, HOSTNAME: "127.0.0.1", KEEP_ALIVE_TIMEOUT: "120000" },
		timeout: 60000,
	},
});
