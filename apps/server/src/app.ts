import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type RawReplyDefaultExpression,
  type RawRequestDefaultExpression,
  type RawServerDefault,
} from "fastify";
import { randomUUID } from "node:crypto";

import type { Config } from "./config.js";
import { registerErrorHandler } from "./plugins/error-handler.js";
import { healthRoutes } from "./routes/health.routes.js";

/**
 * The Fastify instance shape used throughout this service, with the TypeBox
 * type provider applied so route schemas double as TypeScript types.
 */
export type App = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression<RawServerDefault>,
  RawReplyDefaultExpression<RawServerDefault>,
  FastifyBaseLogger,
  TypeBoxTypeProvider
>;

export interface AppDeps {
  config: Config;
}

/**
 * Assemble the application.
 *
 * This is the composition root: it wires dependencies into routes and returns a
 * ready instance. It deliberately never calls `listen()` — binding a port is
 * `index.ts`'s job — so tests can drive the full route stack through
 * `app.inject()` without touching the network.
 */
export function buildApp(deps: AppDeps): App {
  const app = Fastify({
    // Tests assert on responses, not logs; a logger here only adds noise.
    logger: deps.config.NODE_ENV === "test" ? false : { level: "info" },
    // Honour an upstream request id when one is supplied, so a trace survives
    // across service boundaries. This value is echoed in every error response.
    genReqId: (request) => {
      const header = request.headers["x-request-id"];
      return typeof header === "string" && header.length > 0 ? header : randomUUID();
    },
  }).withTypeProvider<TypeBoxTypeProvider>();

  // Surface the request id on every response. Error bodies carry it too, but a
  // header means a client can correlate a successful-looking response with a
  // server log without parsing the body.
  app.addHook("onSend", async (request, reply) => {
    void reply.header("x-request-id", request.id);
  });

  registerErrorHandler(app);

  void app.register(healthRoutes);

  return app;
}
