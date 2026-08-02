import { loadConfig } from "../config.js";
import { createDatabase } from "./client.js";
import { migrationsFolder, runMigrations } from "./migrator.js";

/**
 * Standalone migration entrypoint.
 *
 * Kept out of application startup on purpose: under Compose this runs as a
 * one-shot service that must exit successfully before the API starts, so a
 * failed migration stops the deploy loudly instead of leaving a half-working
 * server accepting traffic against the wrong schema.
 */
const config = loadConfig();
const { db, close } = createDatabase(config.DATABASE_URL, { max: 1 });

try {
  process.stdout.write(`applying migrations from ${migrationsFolder}\n`);
  await runMigrations(db);
  process.stdout.write("migrations applied\n");
} catch (error) {
  process.stderr.write(
    `migration failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
} finally {
  await close();
}
