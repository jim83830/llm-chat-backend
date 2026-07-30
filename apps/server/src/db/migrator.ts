import { migrate } from "drizzle-orm/postgres-js/migrator";
import { resolve } from "node:path";

import type { Database } from "./client.js";

/**
 * Where the generated SQL lives.
 *
 * Resolved from the working directory rather than from `import.meta.url`
 * because the two differ in depth between source and build: `src/db/` in
 * development, `dist/` in the image. Both run with `drizzle/` sitting directly
 * in the working directory, so this one expression covers development, the
 * test suite, and the container.
 */
export const migrationsFolder = resolve(process.cwd(), "drizzle");

export async function runMigrations(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder });
}
