import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle } from "../../src/db/client.js";
import { sessions } from "../../src/db/schema.js";
import { SessionRepository } from "../../src/repositories/session.repository.js";
import { connectTestDatabase, truncateAll } from "../helpers/db.js";

describe("SessionRepository", () => {
  let handle: DatabaseHandle;
  let repository: SessionRepository;

  beforeAll(() => {
    handle = connectTestDatabase();
    repository = new SessionRepository(handle.db);
  });

  afterAll(async () => {
    await handle.close();
  });

  beforeEach(async () => {
    await truncateAll(handle.db);
  });

  describe("create and findById", () => {
    it("round-trips a session with every field set", async () => {
      const created = await repository.create({
        title: "Trip planning",
        systemPrompt: "You are a travel agent.",
        model: "meta/llama-3.1-8b-instruct",
      });

      await expect(repository.findById(created.id)).resolves.toEqual(created);
    });

    it("leaves the optional fields null when they are omitted", async () => {
      const created = await repository.create({ model: "test-model" });

      expect(created).toMatchObject({ title: null, systemPrompt: null, model: "test-model" });
    });

    it("gives a new session a defined position in the list ordering", async () => {
      const created = await repository.create({ model: "test-model" });

      expect(created.lastMessageAt).toBeInstanceOf(Date);
      expect(created.lastMessageAt.getTime()).toBe(created.createdAt.getTime());
    });

    it("returns null rather than throwing for an unknown id", async () => {
      await expect(repository.findById("00000000-0000-7000-8000-000000000000")).resolves.toBeNull();
    });
  });

  describe("list", () => {
    /** Creates sessions with controlled, distinct activity times. */
    async function seed(count: number): Promise<string[]> {
      const ids: string[] = [];
      for (let index = 0; index < count; index += 1) {
        const session = await repository.create({ model: "test-model" });
        await repository.markActivity(session.id, new Date(Date.UTC(2026, 0, index + 1)), null);
        ids.push(session.id);
      }
      return ids;
    }

    it("orders by activity, most recent first", async () => {
      const ids = await seed(3);

      const page = await repository.list(10, null);

      expect(page.data.map((session) => session.id)).toEqual([...ids].reverse());
      expect(page.nextCursor).toBeNull();
    });

    it("walks every session exactly once across pages", async () => {
      const ids = await seed(5);

      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await repository.list(2, cursor);
        seen.push(...page.data.map((session) => session.id));
        cursor = page.nextCursor;
      } while (cursor !== null);

      // The property that matters for keyset pagination: no gaps, no repeats.
      expect(seen).toEqual([...ids].reverse());
      expect(new Set(seen).size).toBe(5);
    });

    it("keeps pagination exact when sessions share an activity timestamp", async () => {
      const sameInstant = new Date(Date.UTC(2026, 0, 1));
      const ids: string[] = [];
      for (let index = 0; index < 4; index += 1) {
        const session = await repository.create({ model: "test-model" });
        await repository.markActivity(session.id, sameInstant, null);
        ids.push(session.id);
      }

      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await repository.list(2, cursor);
        seen.push(...page.data.map((session) => session.id));
        cursor = page.nextCursor;
      } while (cursor !== null);

      // last_message_at alone is not unique, so the cursor has to carry the id
      // as a tiebreaker or this page boundary silently drops rows.
      expect(new Set(seen).size).toBe(4);
      expect([...seen].sort()).toEqual([...ids].sort());
    });

    it("reports no cursor when the last page is exactly full", async () => {
      await seed(2);

      const page = await repository.list(2, null);

      expect(page.data).toHaveLength(2);
      expect(page.nextCursor).toBeNull();
    });

    it("returns an empty page for an empty table", async () => {
      await expect(repository.list(10, null)).resolves.toEqual({ data: [], nextCursor: null });
    });
  });

  describe("delete", () => {
    it("removes the session and reports that it did", async () => {
      const created = await repository.create({ model: "test-model" });

      await expect(repository.delete(created.id)).resolves.toBe(true);
      await expect(repository.findById(created.id)).resolves.toBeNull();
    });

    it("reports false for an unknown id so the route can answer 404", async () => {
      await expect(repository.delete("00000000-0000-7000-8000-000000000000")).resolves.toBe(false);
    });
  });

  describe("markActivity", () => {
    it("moves the session to the top of the list", async () => {
      const first = await repository.create({ model: "test-model" });
      const second = await repository.create({ model: "test-model" });

      await repository.markActivity(first.id, new Date(Date.UTC(2027, 0, 1)), null);

      const page = await repository.list(10, null);
      expect(page.data.map((session) => session.id)).toEqual([first.id, second.id]);
    });

    it("sets the title when the session has none", async () => {
      const created = await repository.create({ model: "test-model" });

      await repository.markActivity(created.id, new Date(), "What is a keyset cursor?");

      await expect(repository.findById(created.id)).resolves.toMatchObject({
        title: "What is a keyset cursor?",
      });
    });

    it("never overwrites a title that already exists", async () => {
      const created = await repository.create({ title: "Chosen by the user", model: "test-model" });

      await repository.markActivity(created.id, new Date(), "First message content");

      await expect(repository.findById(created.id)).resolves.toMatchObject({
        title: "Chosen by the user",
      });
    });

    it("leaves the title alone when none is offered", async () => {
      const created = await repository.create({ model: "test-model" });

      await repository.markActivity(created.id, new Date(), null);

      await expect(repository.findById(created.id)).resolves.toMatchObject({ title: null });
    });

    it("does not touch updatedAt, so renaming and chatting stay distinct", async () => {
      const created = await repository.create({ model: "test-model" });

      await repository.markActivity(created.id, new Date(Date.UTC(2027, 0, 1)), null);

      const [row] = await handle.db.select().from(sessions).where(eq(sessions.id, created.id));
      expect(row?.updatedAt.getTime()).toBe(created.updatedAt.getTime());
    });
  });
});
