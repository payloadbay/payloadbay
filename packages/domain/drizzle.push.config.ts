import { defineConfig } from "drizzle-kit";
import base from "./drizzle.config.ts";

// Development push only; release migrations come from drizzle.config.ts.
export default defineConfig({ ...base, schema: ["./src/schema.ts", "./src/push-schema.ts"] });
