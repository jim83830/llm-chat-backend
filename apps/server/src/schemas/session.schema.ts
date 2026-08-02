import { Type } from "@sinclair/typebox";

/**
 * Wire shapes for the session endpoints.
 *
 * Each definition serves three purposes at once: Fastify validates requests
 * against it, TypeScript derives handler types from it, and @fastify/swagger
 * renders it into the OpenAPI document. A separately maintained spec file would
 * start drifting from the implementation on the first field change, with
 * nothing to catch it.
 */

const Nullable = <T extends ReturnType<typeof Type.String>>(schema: T) =>
  Type.Union([schema, Type.Null()]);

export const SessionResponse = Type.Object(
  {
    id: Type.String({ format: "uuid" }),
    title: Nullable(Type.String()),
    systemPrompt: Nullable(Type.String()),
    model: Type.String(),
    createdAt: Type.String({ format: "date-time" }),
    updatedAt: Type.String({ format: "date-time" }),
    lastMessageAt: Type.String({
      format: "date-time",
      description: "Last conversation activity. Defaults to creation time. The list sorts on this.",
    }),
  },
  { title: "Session" },
);

export const CreateSessionBody = Type.Object(
  {
    title: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 200,
        description: "Omit to have it derived from the first user message.",
      }),
    ),
    systemPrompt: Type.Optional(Type.String({ minLength: 1, maxLength: 8000 })),
    model: Type.Optional(
      Type.String({
        minLength: 1,
        description: "Defaults to the server's LLM_MODEL, resolved now and fixed for this session.",
      }),
    ),
  },
  { additionalProperties: false, title: "CreateSession" },
);

export const SessionIdParams = Type.Object({
  id: Type.String({ format: "uuid" }),
});

export const SessionListQuery = Type.Object({
  limit: Type.Integer({ minimum: 1, maximum: 100, default: 20 }),
  cursor: Type.Optional(
    Type.String({ description: "The nextCursor from a previous page. Opaque; do not construct." }),
  ),
});

export const SessionListResponse = Type.Object(
  {
    data: Type.Array(SessionResponse),
    nextCursor: Nullable(Type.String()),
  },
  { title: "SessionList" },
);
