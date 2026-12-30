import type { NextConfig } from "next";

const testCoverage = process.env.PAB_TEST_SOURCE_COVERAGE === "true";
const nextConfig: NextConfig = {
	output: "standalone",
	// Fixed at build time, so setting the variable on a published image changes nothing.
	env: { PAYLOADBAY_DEVELOPMENT_LICENSES: String(process.env.PAYLOADBAY_DEVELOPMENT_LICENSES === "true") },
	productionBrowserSourceMaps: testCoverage,
	experimental: { serverSourceMaps: testCoverage },
	// The static CI lane type-checks everything; a test build only needs the compiled app.
	typescript: { ignoreBuildErrors: testCoverage },
	// The dashboard calls target groups "Destinations"; their page lives at /targets.
	async redirects() {
		return [
			{ source: "/projects/:projectId/destinations", destination: "/projects/:projectId/targets", permanent: true },
			{ source: "/projects/:projectId/destinations/:rest*", destination: "/projects/:projectId/targets", permanent: true },
		];
	},
	webpack(config) {
		// Minification can inline imported bodies across source boundaries, leaving
		// executed handlers without a remappable V8 function range. Coverage builds
		// retain those boundaries; ordinary release builds keep Next's defaults.
		if (testCoverage) config.optimization.minimize = false;

		return config;
	},
};

export default nextConfig;
