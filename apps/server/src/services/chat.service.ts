import type { Config } from "../config.js";
import { AppError, LlmUpstreamError } from "../domain/errors.js";
import type { Message, Page } from "../domain/types.js";
import type { LlmMessage, LlmProvider } from "../llm/provider.js";
import type { MessageRepository } from "../repositories/message.repository.js";
import type { SessionRepository } from "../repositories/session.repository.js";
import { sessionNotFound } from "./session.service.js";

/** How much of a first message becomes the session's title. */
const TITLE_MAX_LENGTH = 80;

export interface SendResult {
  userMessage: Message;
  assistantMessage: Message;
}

/**
 * The conversation workflow: read history, ask the model, record both turns.
 */
export class ChatService {
  constructor(
    private readonly sessions: SessionRepository,
    private readonly messages: MessageRepository,
    private readonly llm: LlmProvider,
    private readonly config: Config,
  ) {}

  async history(sessionId: string, limit: number, before: string | null): Promise<Page<Message>> {
    // Checked rather than assumed: returning an empty page for a session that
    // does not exist would tell a client it exists and is simply quiet.
    await this.requireSession(sessionId);
    return this.messages.listBySession(sessionId, limit, before);
  }

  /**
   * Append a user message and return the model's reply.
   *
   * The user's message is committed on its own, before the model is called.
   * Wrapping both in one transaction is the obvious alternative and is wrong
   * twice over: a rollback would discard what the user just typed, and holding
   * a pooled connection and its locks across a call that takes seconds to tens
   * of seconds exhausts the pool under any real concurrency.
   *
   * The accepted consequence is that history can contain a user message with no
   * reply. That reads correctly — it is an ordinary user turn, and it is
   * included in context on the next attempt.
   */
  async send(sessionId: string, content: string): Promise<SendResult> {
    const session = await this.requireSession(sessionId);

    const userMessage = await this.messages.create({ sessionId, role: "user", content });
    await this.sessions.markActivity(
      sessionId,
      userMessage.createdAt,
      content.slice(0, TITLE_MAX_LENGTH),
    );

    const prompt = await this.buildPrompt(sessionId, session.systemPrompt);

    let completion;
    try {
      completion = await this.llm.complete(prompt, {
        model: session.model,
        timeoutMs: this.config.LLM_TIMEOUT_MS,
      });
    } catch (error) {
      // Attaching the id is what makes the retained message useful: the client
      // learns the call failed *and* which of its messages survived, so it can
      // offer a retry instead of guessing at the state.
      if (error instanceof AppError) {
        throw error.withDetails({ userMessageId: userMessage.id });
      }
      throw new LlmUpstreamError("The model provider failed.", { userMessageId: userMessage.id });
    }

    const assistantMessage = await this.messages.create({
      sessionId,
      role: "assistant",
      content: completion.content,
      model: completion.model,
    });
    await this.sessions.markActivity(sessionId, assistantMessage.createdAt, null);

    return { userMessage, assistantMessage };
  }

  private async requireSession(sessionId: string) {
    const session = await this.sessions.findById(sessionId);
    if (session === null) {
      throw sessionNotFound(sessionId);
    }
    return session;
  }

  /**
   * The system prompt, then the tail of the conversation in chronological
   * order. The user's new message is already in the history at this point,
   * having just been committed.
   */
  private async buildPrompt(sessionId: string, systemPrompt: string | null): Promise<LlmMessage[]> {
    const recent = await this.messages.listRecent(sessionId, this.config.CHAT_HISTORY_LIMIT);

    const turns: LlmMessage[] = recent.map((message) => ({
      role: message.role,
      content: message.content,
    }));

    return systemPrompt === null ? turns : [{ role: "system", content: systemPrompt }, ...turns];
  }
}
