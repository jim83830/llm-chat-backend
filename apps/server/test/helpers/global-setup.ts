import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";

import { createDatabase } from "../../src/db/client.js";
import { runMigrations } from "../../src/db/migrator.js";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

let container: StartedPostgreSqlContainer | undefined;

/**
 * Start one PostgreSQL container for the whole run and migrate it.
 *
 * A real database rather than a mock, because most of what can go wrong in the
 * repository layer *is* SQL — cascade behaviour, index-backed ordering, keyset
 * boundaries. Mocking the database would mock away the thing under test.
 *
 * One container for the whole run, not one per file: startup dominates the
 * suite's runtime. Test files run sequentially (`fileParallelism: false`) so
 * they can share it without one file's truncation wiping another's fixtures.
 */
export async function setup(project: TestProject): Promise<void> {
  try {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
  } catch (error) {
    // Without this, a stopped Docker daemon surfaces as an opaque socket error
    // several frames deep in Testcontainers.
    throw new Error(
      "Could not start the PostgreSQL test container. Is the Docker daemon running?\n" +
        `Underlying error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const databaseUrl = container.getConnectionUri();

  const { db, close } = createDatabase(databaseUrl, { max: 1 });
  try {
    await runMigrations(db);
  } finally {
    await close();
  }

  project.provide("databaseUrl", databaseUrl);
}

export async function teardown(): Promise<void> {
  await container?.stop();
}
