import type { Static } from "@sinclair/typebox";

import type { App } from "../app.js";
import type { Message } from "../domain/types.js";
import { ErrorResponse, commonErrorResponses } from "../schemas/common.schema.js";
import {
  MessageListQuery,
  MessageListResponse,
  MessageResponse,
  SendMessageBody,
  SendMessageResponse,
} from "../schemas/message.schema.js";
import { SessionIdParams } from "../schemas/session.schema.js";
import type { ChatService } from "../services/chat.service.js";

function present(message: Message): Static<typeof MessageResponse> {
  return {
    id: message.id,
    sessionId: message.sessionId,
    role: message.role,
    content: message.content,
    model: message.model,
    createdAt: message.createdAt.toISOString(),
  };
}

export function createMessageRoutes(service: ChatService) {
  return async function messageRoutes(app: App): Promise<void> {
    app.get(
      "/sessions/:id/messages",
      {
        schema: {
          summary: "Read a session's message history",
          description:
            "Pages are ordered oldest first. Pass `before` to walk backwards through history.",
          tags: ["messages"],
          params: SessionIdParams,
          querystring: MessageListQuery,
          response: { 200: MessageListResponse, 404: ErrorResponse, ...commonErrorResponses },
        },
      },
      async (request) => {
        const page = await service.history(
          request.params.id,
          request.query.limit,
          request.query.before ?? null,
        );
        return { data: page.data.map(present), nextCursor: page.nextCursor };
      },
    );

    app.post(
      "/sessions/:id/messages",
      {
        schema: {
          summary: "Send a message and receive the model's reply",
          description:
            "The user message is persisted before the model is called. If the model fails, " +
            "the response is 502 or 504 and `error.details.userMessageId` names the message " +
            "that was kept, so the client can retry without losing what was typed.",
          tags: ["messages"],
          params: SessionIdParams,
          body: SendMessageBody,
          response: {
            201: SendMessageResponse,
            404: ErrorResponse,
            502: ErrorResponse,
            504: ErrorResponse,
            ...commonErrorResponses,
          },
        },
      },
      async (request, reply) => {
        const { userMessage, assistantMessage } = await service.send(
          request.params.id,
          request.body.content,
        );

        return reply.status(201).send({
          userMessage: present(userMessage),
          assistantMessage: present(assistantMessage),
        });
      },
    );
  };
}
