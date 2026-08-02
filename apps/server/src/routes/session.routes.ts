import { type Static, Type } from "@sinclair/typebox";

import type { App } from "../app.js";
import type { Session } from "../domain/types.js";
import { ErrorResponse, commonErrorResponses } from "../schemas/common.schema.js";
import {
  CreateSessionBody,
  SessionIdParams,
  SessionListQuery,
  SessionListResponse,
  SessionResponse,
} from "../schemas/session.schema.js";
import type { SessionService } from "../services/session.service.js";

/**
 * Domain type to wire type. Dates become ISO strings here rather than being
 * left to the serialiser, so the contract is explicit and visible.
 *
 * Typed against the schema, so changing one without the other fails to compile.
 */
function present(session: Session): Static<typeof SessionResponse> {
  return {
    id: session.id,
    title: session.title,
    systemPrompt: session.systemPrompt,
    model: session.model,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
    lastMessageAt: session.lastMessageAt.toISOString(),
  };
}

/**
 * Routes stay thin on purpose: validate, delegate, serialise. Any logic that
 * appears here belongs in the service instead.
 */
export function createSessionRoutes(service: SessionService) {
  return async function sessionRoutes(app: App): Promise<void> {
    app.post(
      "/sessions",
      {
        schema: {
          summary: "Create a session",
          tags: ["sessions"],
          body: CreateSessionBody,
          response: { 201: SessionResponse, ...commonErrorResponses },
        },
      },
      async (request, reply) => {
        const session = await service.create(request.body);
        return reply.status(201).send(present(session));
      },
    );

    app.get(
      "/sessions",
      {
        schema: {
          summary: "List sessions, most recently active first",
          tags: ["sessions"],
          querystring: SessionListQuery,
          response: { 200: SessionListResponse, ...commonErrorResponses },
        },
      },
      async (request) => {
        const page = await service.list(request.query.limit, request.query.cursor ?? null);
        return { data: page.data.map(present), nextCursor: page.nextCursor };
      },
    );

    app.get(
      "/sessions/:id",
      {
        schema: {
          summary: "Fetch a session",
          tags: ["sessions"],
          params: SessionIdParams,
          response: { 200: SessionResponse, 404: ErrorResponse, ...commonErrorResponses },
        },
      },
      async (request) => present(await service.get(request.params.id)),
    );

    app.delete(
      "/sessions/:id",
      {
        schema: {
          summary: "Delete a session and its messages",
          description: "Messages are removed by a foreign key cascade.",
          tags: ["sessions"],
          params: SessionIdParams,
          response: { 204: Type.Null(), 404: ErrorResponse, ...commonErrorResponses },
        },
      },
      async (request, reply) => {
        await service.delete(request.params.id);
        return reply.status(204).send(null);
      },
    );
  };
}
