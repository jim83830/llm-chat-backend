import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["./test/helpers/global-setup.ts"],
    // Integration tests share one PostgreSQL container (see test/helpers/db.ts).
    // Running files in parallel against a single database would let one file's
    // truncation wipe another's fixtures mid-test, so files run sequentially.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000, // pulling and starting the postgres image on a cold cache
  },
});
