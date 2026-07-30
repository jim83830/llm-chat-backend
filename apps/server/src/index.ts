import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const app = buildApp({ config });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, "shutting down");
    void app.close().then(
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
  process.exit(1);
}
