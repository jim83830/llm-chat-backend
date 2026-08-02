import { Type } from "@sinclair/typebox";

export const MessageResponse = Type.Object(
  {
    id: Type.String({ format: "uuid" }),
    sessionId: Type.String({ format: "uuid" }),
    role: Type.Union([Type.Literal("system"), Type.Literal("user"), Type.Literal("assistant")]),
    content: Type.String(),
    model: Type.Union([Type.String(), Type.Null()], {
      description: "Which model produced this. Set on assistant messages only.",
    }),
    createdAt: Type.String({ format: "date-time" }),
  },
  { title: "Message" },
);

export const SendMessageBody = Type.Object(
  {
    content: Type.String({ minLength: 1, maxLength: 32_000 }),
  },
  { additionalProperties: false, title: "SendMessage" },
);

export const SendMessageResponse = Type.Object(
  {
    userMessage: MessageResponse,
    assistantMessage: MessageResponse,
  },
  { title: "SendMessageResult" },
);

export const MessageListQuery = Type.Object({
  limit: Type.Integer({ minimum: 1, maximum: 100, default: 50 }),
  before: Type.Optional(
    Type.String({
      description:
        "The nextCursor from a previous page. Returns the messages immediately preceding it.",
    }),
  ),
});

export const MessageListResponse = Type.Object(
  {
    /** Oldest first within a page, so it reads top to bottom. */
    data: Type.Array(MessageResponse),
    nextCursor: Type.Union([Type.String(), Type.Null()], {
      description: "Pass as `before` to fetch the preceding (older) page. Null at the start.",
    }),
  },
  { title: "MessageList" },
);
