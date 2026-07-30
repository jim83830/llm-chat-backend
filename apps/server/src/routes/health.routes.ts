import { Type } from "@sinclair/typebox";

import type { App } from "../app.js";

/**
 * Liveness probe.
 *
 * Answers "is the process up?" and nothing more — it must not touch the
 * database, or a database blip would cause an orchestrator to kill an otherwise
 * healthy process. Readiness is a separate concern, added alongside the database
 * client.
 */
export async function healthRoutes(app: App): Promise<void> {
  app.get(
    "/healthz",
    {
      schema: {
        summary: "Liveness probe",
        tags: ["health"],
        response: {
          200: Type.Object({ status: Type.Literal("ok") }),
        },
      },
    },
    async () => ({ status: "ok" }) as const,
  );
}
