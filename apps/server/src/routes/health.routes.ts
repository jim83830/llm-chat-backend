import { Type } from "@sinclair/typebox";
import { sql } from "drizzle-orm";

import type { App } from "../app.js";
import type { Database } from "../db/client.js";

export function createHealthRoutes(db: Database) {
  return async function healthRoutes(app: App): Promise<void> {
    /**
     * Liveness: is the process up?
     *
     * Deliberately touches nothing. If this checked the database, a brief
     * database outage would make an orchestrator kill and restart perfectly
     * healthy processes — turning a recoverable blip into a restart storm.
     */
    app.get(
      "/healthz",
      {
        schema: {
          summary: "Liveness probe",
          tags: ["health"],
          response: { 200: Type.Object({ status: Type.Literal("ok") }) },
        },
      },
      async () => ({ status: "ok" }) as const,
    );

    /** Readiness: can this instance serve traffic? That needs the database. */
    app.get(
      "/readyz",
      {
        schema: {
          summary: "Readiness probe",
          tags: ["health"],
          response: {
            200: Type.Object({ status: Type.Literal("ok") }),
            503: Type.Object({ status: Type.Literal("unavailable") }),
          },
        },
      },
      async (request, reply) => {
        try {
          await db.execute(sql`SELECT 1`);
          return { status: "ok" } as const;
        } catch (error) {
          request.log.error({ err: error }, "readiness check failed");
          return reply.status(503).send({ status: "unavailable" } as const);
        }
      },
    );
  };
}
