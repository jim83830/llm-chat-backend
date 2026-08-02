import { sql } from "drizzle-orm";
import { inject } from "vitest";

import { type Database, type DatabaseHandle, createDatabase } from "../../src/db/client.js";

/**
 * Connect to the shared test container started in `global-setup.ts`.
 *
 * Each test file opens its own small pool and closes it in `afterAll`, so a
 * leaked connection fails that file rather than hanging the whole run.
 */
export function connectTestDatabase(): DatabaseHandle {
  return createDatabase(inject("databaseUrl"), { max: 4 });
}

/**
 * Reset to an empty schema between tests.
 *
 * TRUNCATE rather than DELETE: it does not scan, and CASCADE handles the
 * foreign key without depending on statement order.
 */
export async function truncateAll(db: Database): Promise<void> {
  await db.execute(sql`TRUNCATE TABLE messages, sessions CASCADE`);
}
