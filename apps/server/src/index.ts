import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDatabase } from "./db/client.js";
import { createLlmProvider } from "./llm/index.js";

const config = loadConfig();
const { db, close } = createDatabase(config.DATABASE_URL);
const app = buildApp({ config, db, llm: createLlmProvider(config) });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, "shutting down");
    // Stop accepting requests before dropping the pool, so in-flight work can
    // finish rather than failing on a closed connection.
    void app
      .close()
      .then(close)
      .then(
        () => process.exit(0),
        () => process.exit(1),
      );
  });
}

try {
  // 0.0.0.0 rather than localhost: inside a container, binding the loopback
  // interface would make the service unreachable from outside it.
  await app.listen({ port: config.PORT, host: "0.0.0.0" });
} catch (error) {
  app.log.error(error, "failed to start");
  await close();
  process.exit(1);
}
