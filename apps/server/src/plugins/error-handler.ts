import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";

import type { App } from "../app.js";
import { AppError } from "../domain/errors.js";

function envelope(
  code: string,
  message: string,
  requestId: string,
  details?: Record<string, unknown>,
): Record<string, unknown> {
  return { error: { code, message, requestId, ...(details === undefined ? {} : { details }) } };
}

/**
 * Install the single place that turns a thrown value into a response.
 *
 * Registered as a plain function rather than a Fastify plugin on purpose:
 * `setErrorHandler` is scoped to the encapsulation context it is called in, so
 * wrapping it in an un-hoisted plugin would silently leave the root context
 * using Fastify's default handler.
 */
export function registerErrorHandler(app: App): void {
  app.setErrorHandler((error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    // Deliberate, and already carries everything the response needs.
    if (error instanceof AppError) {
      request.log.info({ err: error, code: error.code }, "request rejected");
      void reply
        .status(error.status)
        .send(envelope(error.code, error.message, request.id, error.details));
      return;
    }

    // Schema validation. Fastify's message names the offending field, which is
    // useful to the caller and safe to expose.
    if (error.validation !== undefined) {
      void reply.status(400).send(envelope("VALIDATION_ERROR", error.message, request.id));
      return;
    }

    // Other client-side faults Fastify raises itself — malformed JSON, an
    // unsupported content type. Its codes and messages are safe to pass on.
    const status = error.statusCode ?? 500;
    if (status < 500) {
      void reply
        .status(status)
        .send(envelope(error.code ?? "BAD_REQUEST", error.message, request.id));
      return;
    }

    // Anything reaching here is a bug. The detail goes to the log; the client
    // gets a generic message, because exception text routinely contains
    // connection strings, file paths, and internal identifiers.
    request.log.error({ err: error }, "unhandled error");
    void reply
      .status(500)
      .send(envelope("INTERNAL_ERROR", "An unexpected error occurred.", request.id));
  });

  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    void reply
      .status(404)
      .send(envelope("NOT_FOUND", `Route ${request.method} ${request.url} not found.`, request.id));
  });
}
