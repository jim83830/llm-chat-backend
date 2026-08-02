import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle } from "../../src/db/client.js";
import { messages } from "../../src/db/schema.js";
import { MessageRepository } from "../../src/repositories/message.repository.js";
import { SessionRepository } from "../../src/repositories/session.repository.js";
import { connectTestDatabase, truncateAll } from "../helpers/db.js";

describe("MessageRepository", () => {
  let handle: DatabaseHandle;
  let repository: MessageRepository;
  let sessionRepository: SessionRepository;
  let sessionId: string;

  beforeAll(() => {
    handle = connectTestDatabase();
    repository = new MessageRepository(handle.db);
    sessionRepository = new SessionRepository(handle.db);
  });

  afterAll(async () => {
    await handle.close();
  });

  beforeEach(async () => {
    await truncateAll(handle.db);
    sessionId = (await sessionRepository.create({ model: "test-model" })).id;
  });

  async function seed(count: number, session = sessionId): Promise<string[]> {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const message = await repository.create({
        sessionId: session,
        role: index % 2 === 0 ? "user" : "assistant",
        content: `message ${index}`,
      });
      ids.push(message.id);
    }
    return ids;
  }

  describe("create", () => {
    it("round-trips an assistant message including the model that produced it", async () => {
      const created = await repository.create({
        sessionId,
        role: "assistant",
        content: "Hello there.",
        model: "meta/llama-3.1-8b-instruct",
      });

      expect(created).toMatchObject({
        sessionId,
        role: "assistant",
        content: "Hello there.",
        model: "meta/llama-3.1-8b-instruct",
      });
      expect(created.createdAt).toBeInstanceOf(Date);
    });

    it("leaves model null on a user message", async () => {
      const created = await repository.create({ sessionId, role: "user", content: "Hi" });

      expect(created.model).toBeNull();
    });
  });

  describe("listBySession", () => {
    it("returns a page oldest-first", async () => {
      const ids = await seed(3);

      const page = await repository.listBySession(sessionId, 10, null);

      expect(page.data.map((message) => message.id)).toEqual(ids);
      expect(page.nextCursor).toBeNull();
    });

    it("orders by id even when created_at disagrees", async () => {
      const ids = [uuidv7(), uuidv7(), uuidv7()];

      // Timestamps run backwards relative to the ids. Ordering by created_at
      // would return the exact reverse of what this asserts, so the two
      // implementations cannot both pass — which is the point. A test that
      // merely gave both columns the same value would rely on the stability of
      // Postgres's sort for ties and pass either way.
      for (const [index, id] of ids.entries()) {
        await handle.db.insert(messages).values({
          id,
          sessionId,
          role: "user",
          content: id,
          createdAt: new Date(Date.UTC(2026, 0, 10 - index)),
        });
      }

      const page = await repository.listBySession(sessionId, 10, null);

      expect(page.data.map((message) => message.id)).toEqual(ids);
    });

    it("keeps insertion order when messages share a created_at", async () => {
      // The realistic case the invariant exists for: a user message and its
      // reply written in the same millisecond.
      const sharedInstant = new Date(Date.UTC(2026, 0, 1));
      const ids = [uuidv7(), uuidv7(), uuidv7()];

      for (const id of ids) {
        await handle.db
          .insert(messages)
          .values({ id, sessionId, role: "user", content: id, createdAt: sharedInstant });
      }

      const page = await repository.listBySession(sessionId, 10, null);

      expect(page.data.map((message) => message.id)).toEqual(ids);
    });

    it("walks the whole history exactly once, paging backwards", async () => {
      const ids = await seed(5);

      const seen: string[] = [];
      let before: string | null = null;
      do {
        const page = await repository.listBySession(sessionId, 2, before);
        // Pages arrive oldest-first, and each page precedes the previous one.
        seen.unshift(...page.data.map((message) => message.id));
        before = page.nextCursor;
      } while (before !== null);

      expect(seen).toEqual(ids);
    });

    it("returns strictly older messages for a cursor", async () => {
      const ids = await seed(4);

      const page = await repository.listBySession(sessionId, 2, ids[2]);

      expect(page.data.map((message) => message.id)).toEqual([ids[0], ids[1]]);
    });

    it("reports no cursor when the last page is exactly full", async () => {
      await seed(2);

      const page = await repository.listBySession(sessionId, 2, null);

      expect(page.data).toHaveLength(2);
      expect(page.nextCursor).toBeNull();
    });

    it("never leaks messages from another session", async () => {
      const other = (await sessionRepository.create({ model: "test-model" })).id;
      const mine = await seed(2);
      await seed(3, other);

      const page = await repository.listBySession(sessionId, 10, null);

      expect(page.data.map((message) => message.id)).toEqual(mine);
    });

    it("returns an empty page for a session with no messages", async () => {
      await expect(repository.listBySession(sessionId, 10, null)).resolves.toEqual({
        data: [],
        nextCursor: null,
      });
    });
  });

  describe("listRecent", () => {
    it("returns the newest N, still oldest-first", async () => {
      const ids = await seed(5);

      const recent = await repository.listRecent(sessionId, 3);

      // Chronological order matters: this feeds the model's context, and a
      // reversed conversation is a subtly wrong prompt rather than an error.
      expect(recent.map((message) => message.id)).toEqual(ids.slice(2));
    });

    it("returns everything when the history is shorter than the limit", async () => {
      const ids = await seed(2);

      const recent = await repository.listRecent(sessionId, 20);

      expect(recent.map((message) => message.id)).toEqual(ids);
    });

    it("never leaks messages from another session", async () => {
      const other = (await sessionRepository.create({ model: "test-model" })).id;
      await seed(2, other);

      await expect(repository.listRecent(sessionId, 10)).resolves.toEqual([]);
    });
  });
});
