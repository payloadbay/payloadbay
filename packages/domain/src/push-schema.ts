import { pgSchema } from "drizzle-orm/pg-core";

/**
 * drizzle-kit only treats a schema as wanted when a module it loads exports the pgSchema object itself. src/schema.ts keeps
 * its schema private on purpose: exporting it there would make db:generate emit CREATE SCHEMA into release migrations that
 * already run against databases holding the schema. The development push config loads this file as well, so the schema that
 * scripts/database/push.ts creates is not planned for DROP SCHEMA.
 */
export const payloadbay = pgSchema("payloadbay");
