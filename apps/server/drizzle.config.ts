import { defineConfig } from "drizzle-kit";

/**
 * Build-tool configuration for `drizzle-kit generate`, which diffs the schema
 * against the existing migrations and emits SQL. It needs no database
 * connection, so no credentials are declared here — migrations are applied by
 * `src/db/migrate.ts`, which reads the validated application config.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  strict: true,
  verbose: true,
});
