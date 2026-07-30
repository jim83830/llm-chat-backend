import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";

import type { App } from "../app.js";

/**
 * Generate the OpenAPI document from the route schemas and serve it.
 *
 * Two constraints, both easy to get wrong:
 *
 * Called directly rather than through `app.register`. Wrapping this in a plugin
 * would put it in its own encapsulation context, where it can see only routes
 * registered inside that context — which is none of them — and the document
 * comes out with an empty `paths`.
 *
 * Called before any route is added, because @fastify/swagger collects schemas
 * as routes register.
 */
export function registerSwagger(app: App): void {
  void app.register(fastifySwagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Chat Backend API",
        version: "1.0.0",
        description:
          "Multi-session chat backed by an LLM.\n\n" +
          "Collections are keyset-paginated: pass the `nextCursor` from a response as the " +
          "next request's cursor. Cursors are opaque — do not construct or parse them.\n\n" +
          "Every error shares one envelope: `{ error: { code, message, requestId } }`. " +
          "The same request id is returned as the `x-request-id` header.",
      },
      tags: [
        { name: "sessions", description: "Conversation sessions" },
        { name: "messages", description: "Messages within a session" },
        { name: "health", description: "Liveness and readiness probes" },
      ],
    },
  });

  void app.register(fastifySwaggerUi, {
    routePrefix: "/docs",
    uiConfig: { docExpansion: "list", deepLinking: true },
  });
}
