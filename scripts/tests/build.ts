import { ensureNextBuild } from "./next-build.ts";

// Build the instrumented web app once so parallel browser jobs can reuse it instead of each building it.
ensureNextBuild(true);
