import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { type Config, loadConfig } from "../../src/config.js";
import type { DatabaseHandle } from "../../src/db/client.js";
import { LlmUpstreamError, NotFoundError } from "../../src/domain/errors.js";
import { FakeProvider } from "../../src/llm/fake.provider.js";
import { MessageRepository } from "../../src/repositories/message.repository.js";
import { SessionRepository } from "../../src/repositories/session.repository.js";
import { ChatService } from "../../src/services/chat.service.js";
import { connectTestDatabase, truncateAll } from "../helpers/db.js";

/**
 * Repositories are real and the provider is fake.
 *
 * That split is the whole point of the port: the parts that can go wrong here
 * are SQL and orchestration, both worth exercising for real, while the model
 * call is an external dependency this layer only needs to have *made*
 * correctly. Its HTTP behaviour has its own unit tests.
 */
function configWith(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: "postgres://unused",
    LLM_BASE_URL: "https://unused",
    LLM_API_KEY: "unused",
    LLM_MODEL: "config-default-model",
    ...overrides,
  });
}

describe("ChatService", () => {
  let handle: DatabaseHandle;
  let sessions: SessionRepository;
  let messages: MessageRepository;
  let llm: FakeProvider;

  beforeAll(() => {
    handle = connectTestDatabase();
    sessions = new SessionRepository(handle.db);
    messages = new MessageRepository(handle.db);
  });

  afterAll(async () => {
    await handle.close();
  });

  beforeEach(async () => {
    await truncateAll(handle.db);
    llm = new FakeProvider();
  });

  function serviceWith(config = configWith()): ChatService {
    return new ChatService(sessions, messages, llm, config);
  }

  async function newSession(input: Parameters<SessionRepository["create"]>[0] = { model: "m" }) {
    return sessions.create(input);
  }

  describe("send", () => {
    it("persists the user turn and the reply, in that order", async () => {
      const session = await newSession();
      llm.reply = "Hello back.";

      const result = await serviceWith().send(session.id, "Hello");

      expect(result.userMessage).toMatchObject({ role: "user", content: "Hello" });
      expect(result.assistantMessage).toMatchObject({
        role: "assistant",
        content: "Hello back.",
      });

      const history = await messages.listBySession(session.id, 10, null);
      expect(history.data.map((message) => [message.role, message.content])).toEqual([
        ["user", "Hello"],
        ["assistant", "Hello back."],
      ]);
    });

    it("keeps the user's message when the model fails", async () => {
      const session = await newSession();
      llm.failWith = new LlmUpstreamError("provider exploded");

      await expect(serviceWith().send(session.id, "Please remember this")).rejects.toBeInstanceOf(
        LlmUpstreamError,
      );

      // The reason the user turn is committed before the model is called. A
      // transaction spanning both would roll this away, discarding what the
      // user typed — and would hold a pooled connection open across a
      // multi-second network call.
      const history = await messages.listBySession(session.id, 10, null);
      expect(history.data).toHaveLength(1);
      expect(history.data[0]).toMatchObject({ role: "user", content: "Please remember this" });
    });

    it("writes no partial assistant row when the model fails", async () => {
      const session = await newSession();
      llm.failWith = new LlmUpstreamError("provider exploded");

      await expect(serviceWith().send(session.id, "Hi")).rejects.toThrow();

      const history = await messages.listBySession(session.id, 10, null);
      expect(history.data.filter((message) => message.role === "assistant")).toEqual([]);
    });

    it("carries the persisted user message on the failure, so a client can retry", async () => {
      const session = await newSession();
      llm.failWith = new LlmUpstreamError("provider exploded");

      const thrown: unknown = await serviceWith()
        .send(session.id, "Hi")
        .catch((error: unknown) => error);

      expect(thrown).toMatchObject({ details: { userMessageId: expect.any(String) } });
    });

    it("prepends the session's system prompt to the model context", async () => {
      const session = await newSession({ model: "m", systemPrompt: "You are terse." });

      await serviceWith().send(session.id, "Hello");

      expect(llm.lastCall?.messages[0]).toEqual({ role: "system", content: "You are terse." });
    });

    it("sends no system turn when the session has no prompt", async () => {
      const session = await newSession();

      await serviceWith().send(session.id, "Hello");

      expect(llm.lastCall?.messages).toEqual([{ role: "user", content: "Hello" }]);
    });

    it("includes the prior conversation, oldest first", async () => {
      const session = await newSession();
      const service = serviceWith();
      llm.reply = "First reply.";
      await service.send(session.id, "First");

      await service.send(session.id, "Second");

      expect(llm.lastCall?.messages).toEqual([
        { role: "user", content: "First" },
        { role: "assistant", content: "First reply." },
        { role: "user", content: "Second" },
      ]);
    });

    it("truncates the context to CHAT_HISTORY_LIMIT, keeping the most recent", async () => {
      const session = await newSession();
      const service = serviceWith(configWith({ CHAT_HISTORY_LIMIT: "3" }));

      await service.send(session.id, "one");
      await service.send(session.id, "two");
      await service.send(session.id, "three");

      const sent = llm.lastCall?.messages ?? [];
      expect(sent).toHaveLength(3);
      // Still chronological: a reversed conversation is a subtly wrong prompt
      // rather than an outright error, so ordering has to be asserted.
      expect(sent.at(-1)).toEqual({ role: "user", content: "three" });
    });

    it("asks the model the session named, not the server default", async () => {
      const session = await newSession({ model: "session-specific-model" });

      await serviceWith().send(session.id, "Hello");

      expect(llm.lastCall?.options.model).toBe("session-specific-model");
    });

    it("records which model produced the reply", async () => {
      const session = await newSession({ model: "session-specific-model" });

      const result = await serviceWith().send(session.id, "Hello");

      expect(result.assistantMessage.model).toBe("session-specific-model");
    });

    it("names an untitled session after its first user message", async () => {
      const session = await newSession();

      await serviceWith().send(session.id, "How do keyset cursors work?");

      await expect(sessions.findById(session.id)).resolves.toMatchObject({
        title: "How do keyset cursors work?",
      });
    });

    it("does not rename the session on later messages", async () => {
      const session = await newSession();
      const service = serviceWith();
      await service.send(session.id, "First question");

      await service.send(session.id, "Completely different second question");

      await expect(sessions.findById(session.id)).resolves.toMatchObject({
        title: "First question",
      });
    });

    it("truncates a long first message when deriving the title", async () => {
      const session = await newSession();

      await serviceWith().send(session.id, "x".repeat(500));

      const updated = await sessions.findById(session.id);
      expect(updated?.title).toHaveLength(80);
    });

    it("keeps a title the user chose", async () => {
      const session = await newSession({ model: "m", title: "My title" });

      await serviceWith().send(session.id, "Some message");

      await expect(sessions.findById(session.id)).resolves.toMatchObject({ title: "My title" });
    });

    it("moves the session up the activity ordering", async () => {
      const older = await newSession();
      const newer = await newSession();

      await serviceWith().send(older.id, "Hello");

      const page = await sessions.list(10, null);
      expect(page.data.map((session) => session.id)).toEqual([older.id, newer.id]);
    });

    it("rejects an unknown session without calling the model", async () => {
      await expect(
        serviceWith().send("00000000-0000-7000-8000-000000000000", "Hello"),
      ).rejects.toBeInstanceOf(NotFoundError);

      expect(llm.calls).toHaveLength(0);
    });
  });

  describe("history", () => {
    it("returns the session's messages oldest first", async () => {
      const session = await newSession();
      await serviceWith().send(session.id, "Hello");

      const page = await serviceWith().history(session.id, 10, null);

      expect(page.data.map((message) => message.role)).toEqual(["user", "assistant"]);
    });

    it("rejects an unknown session rather than returning an empty list", async () => {
      // An empty list would tell a client the session exists and is quiet,
      // which is a different thing from it not existing.
      await expect(
        serviceWith().history("00000000-0000-7000-8000-000000000000", 10, null),
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });
});
