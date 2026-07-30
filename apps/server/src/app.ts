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
import type { Database } from "./db/client.js";
import type { LlmProvider } from "./llm/provider.js";
import { registerErrorHandler } from "./plugins/error-handler.js";
import { registerSwagger } from "./plugins/swagger.js";
import { MessageRepository } from "./repositories/message.repository.js";
import { SessionRepository } from "./repositories/session.repository.js";
import { createHealthRoutes } from "./routes/health.routes.js";
import { createMessageRoutes } from "./routes/message.routes.js";
import { createSessionRoutes } from "./routes/session.routes.js";
import { ChatService } from "./services/chat.service.js";
import { SessionService } from "./services/session.service.js";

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
  db: Database;
  llm: LlmProvider;
}

/**
 * The composition root: build the object graph and wire it into routes.
 *
 * Never calls `listen()`. Binding a port is `index.ts`'s job, which is what
 * lets tests drive the full route stack through `app.inject()` with no network
 * and no port allocation.
 */
export function buildApp(deps: AppDeps): App {
  const app = Fastify({
    // Tests assert on responses, not logs; a logger here only adds noise.
    logger: deps.config.NODE_ENV === "test" ? false : { level: "info" },
    ajv: {
      customOptions: {
        // Fastify defaults this to true, which makes `additionalProperties:
        // false` strip unknown fields instead of rejecting them. A client that
        // misspells `title` would get a 201 and a session with no title, and
        // nothing would tell them why. Failing loudly is the kinder contract.
        removeAdditional: false,
      },
    },
    // Honour an upstream request id when one is supplied, so a trace survives
    // across service boundaries. This value is echoed in every error response.
    genReqId: (request) => {
      const header = request.headers["x-request-id"];
      return typeof header === "string" && header.length > 0 ? header : randomUUID();
    },
  }).withTypeProvider<TypeBoxTypeProvider>();

  registerErrorHandler(app);

  // Surface the request id on every response. Error bodies carry it too, but a
  // header means a client can correlate a successful-looking response with a
  // server log without parsing the body.
  app.addHook("onSend", async (request, reply) => {
    void reply.header("x-request-id", request.id);
  });

  const sessionRepository = new SessionRepository(deps.db);
  const messageRepository = new MessageRepository(deps.db);
  const sessionService = new SessionService(sessionRepository, deps.config);
  const chatService = new ChatService(sessionRepository, messageRepository, deps.llm, deps.config);

  // Swagger first: it collects schemas as routes are registered, so anything
  // added before it would be missing from the generated document.
  registerSwagger(app);

  void app.register(createHealthRoutes(deps.db));
  void app.register(createSessionRoutes(sessionService), { prefix: "/v1" });
  void app.register(createMessageRoutes(chatService), { prefix: "/v1" });

  return app;
}
