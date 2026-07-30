import { type App, buildApp } from "../../src/app.js";
import { type Config, loadConfig } from "../../src/config.js";
import type { Database } from "../../src/db/client.js";
import { FakeProvider } from "../../src/llm/fake.provider.js";
import { connectTestDatabase, truncateAll } from "./db.js";

export interface TestApp {
  app: App;
  /** The provider the app is wired to; mutate it to steer a test. */
  llm: FakeProvider;
  db: Database;
  config: Config;
  reset: () => Promise<void>;
  close: () => Promise<void>;
}

export interface BuildTestAppOptions {
  /** Extra routes, for exercising behaviour no real endpoint reaches. */
  extraRoutes?: (app: App) => Promise<void>;
  configOverrides?: Record<string, string>;
}

/**
 * A fully wired app pointed at the shared test database, with a FakeProvider
 * in place of the real LLM.
 *
 * The database is real because most of what can break below the routes is SQL.
 * The LLM is faked because nothing about the HTTP conversation with a model
 * provider is under test here — that has its own unit tests — and because the
 * suite must stay offline, deterministic, and free of API keys.
 */
export async function buildTestApp(options: BuildTestAppOptions = {}): Promise<TestApp> {
  const handle = connectTestDatabase();

  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: "postgres://unused",
    LLM_BASE_URL: "https://unused",
    LLM_API_KEY: "unused",
    LLM_MODEL: "test-model",
    ...options.configOverrides,
  });

  const llm = new FakeProvider();
  const app = buildApp({ config, db: handle.db, llm });

  if (options.extraRoutes !== undefined) {
    await app.register(options.extraRoutes);
  }
  await app.ready();

  return {
    app,
    llm,
    db: handle.db,
    config,
    reset: async () => {
      await truncateAll(handle.db);
      llm.calls.length = 0;
      llm.failWith = null;
    },
    close: async () => {
      await app.close();
      await handle.close();
    },
  };
}
