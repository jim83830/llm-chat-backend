import { type PostgresJsDatabase, drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "./schema.js";

export type Database = PostgresJsDatabase<typeof schema>;

export interface DatabaseHandle {
  db: Database;
  close: () => Promise<void>;
}

export interface CreateDatabaseOptions {
  /** Pool size. One-shot processes like the migrator should use 1. */
  max?: number;
}

/**
 * Open a connection pool and wrap it in Drizzle.
 *
 * Returns `close` alongside the handle so the caller owns the lifetime — a
 * module-level singleton would leak a pool in tests and make shutdown ordering
 * impossible to reason about.
 */
export function createDatabase(url: string, options: CreateDatabaseOptions = {}): DatabaseHandle {
  const client = postgres(url, { max: options.max ?? 10 });

  return {
    db: drizzle(client, { schema }),
    close: async () => {
      await client.end();
    },
  };
}
