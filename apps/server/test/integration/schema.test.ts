import { eq, sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Database, DatabaseHandle } from "../../src/db/client.js";
import { messages, sessions } from "../../src/db/schema.js";
import { connectTestDatabase, truncateAll } from "../helpers/db.js";

describe("database schema", () => {
  let handle: DatabaseHandle;
  let db: Database;

  beforeAll(() => {
    handle = connectTestDatabase();
    db = handle.db;
  });

  afterAll(async () => {
    await handle.close();
  });

  beforeEach(async () => {
    await truncateAll(db);
  });

  async function insertSession(): Promise<string> {
    const id = uuidv7();
    await db.insert(sessions).values({ id, model: "test-model" });
    return id;
  }

  it("applies column defaults on insert", async () => {
    const id = await insertSession();
    const [row] = await db.select().from(sessions).where(eq(sessions.id, id));

    expect(row).toMatchObject({ id, model: "test-model", title: null, systemPrompt: null });
    expect(row?.createdAt).toBeInstanceOf(Date);
    expect(row?.updatedAt).toBeInstanceOf(Date);
    // Defaults to creation time rather than NULL: a nullable sort key cannot
    // participate in a correct keyset cursor, and a session you just made
    // belongs at the top of the list.
    expect(row?.lastMessageAt).toBeInstanceOf(Date);
  });

  it("deletes a session's messages along with it", async () => {
    const sessionId = await insertSession();
    await db.insert(messages).values([
      { id: uuidv7(), sessionId, role: "user", content: "Hello" },
      { id: uuidv7(), sessionId, role: "assistant", content: "Hi", model: "test-model" },
    ]);

    await db.delete(sessions).where(eq(sessions.id, sessionId));

    // The FK cascade is what makes DELETE a single statement with no
    // application-side cleanup to forget.
    expect(await db.select().from(messages)).toHaveLength(0);
  });

  it("refuses a message whose session does not exist", async () => {
    await expect(
      db
        .insert(messages)
        .values({ id: uuidv7(), sessionId: uuidv7(), role: "user", content: "orphan" }),
    ).rejects.toThrow();
  });

  it("refuses a role outside the enum", async () => {
    const sessionId = await insertSession();

    await expect(
      db.execute(
        sql`INSERT INTO messages (id, session_id, role, content)
            VALUES (${uuidv7()}, ${sessionId}, 'moderator', 'nope')`,
      ),
    ).rejects.toThrow();
  });

  it("serves a session's history from the composite index, in insertion order", async () => {
    const sessionId = await insertSession();
    const other = await insertSession();
    const ids = [uuidv7(), uuidv7(), uuidv7()];

    for (const id of ids) {
      await db.insert(messages).values({ id, sessionId, role: "user", content: id });
    }
    await db
      .insert(messages)
      .values({ id: uuidv7(), sessionId: other, role: "user", content: "x" });

    const history = await db
      .select()
      .from(messages)
      .where(eq(messages.sessionId, sessionId))
      .orderBy(messages.id);

    expect(history.map((message) => message.id)).toEqual(ids);
  });

  it("plans the history query as an index scan rather than a sequential scan", async () => {
    const sessionId = await insertSession();

    const plan = await db.execute(
      sql`EXPLAIN SELECT * FROM messages WHERE session_id = ${sessionId} ORDER BY id`,
    );
    const text = plan.map((row) => String(Object.values(row)[0])).join("\n");

    // The index is the entire reason this data model answers the required
    // queries cheaply; asserting on the plan keeps that claim honest.
    expect(text).toContain("messages_session_id_id_idx");
  });
});
