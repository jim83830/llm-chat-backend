import { and, desc, eq, lt } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";

import type { Database } from "../db/client.js";
import { messages } from "../db/schema.js";
import type { Message, Page, Role } from "../domain/types.js";
import { toPage } from "./cursor.js";

export interface CreateMessageInput {
  sessionId: string;
  role: Role;
  content: string;
  /** Recorded on assistant messages; null everywhere else. */
  model?: string | null;
}

type MessageRow = typeof messages.$inferSelect;

function toDomain(row: MessageRow): Message {
  return {
    id: row.id,
    sessionId: row.sessionId,
    role: row.role,
    content: row.content,
    model: row.model,
    createdAt: row.createdAt,
  };
}

/**
 * All SQL touching `messages`.
 *
 * Every read here scans `messages_session_id_id_idx` descending and reverses in
 * memory, so callers always receive chronological order while the database
 * still does an index-ordered scan with no sort step.
 *
 * Ordering is by `id`, never `created_at`. Ids are UUIDv7 and therefore both
 * time-sortable and unique; two messages in one exchange can land in the same
 * millisecond, which leaves ordering by timestamp undefined.
 */
export class MessageRepository {
  constructor(private readonly db: Database) {}

  async create(input: CreateMessageInput): Promise<Message> {
    const [row] = await this.db
      .insert(messages)
      .values({
        id: uuidv7(),
        sessionId: input.sessionId,
        role: input.role,
        content: input.content,
        model: input.model ?? null,
      })
      .returning();

    if (row === undefined) {
      throw new Error("Insert returned no row.");
    }
    return toDomain(row);
  }

  /**
   * One page of history, oldest first, with `before` fetching the page
   * immediately preceding it.
   *
   * Paging backwards is how a chat client actually loads history — scroll up,
   * fetch older — while reading a page top to bottom is how a human reads it.
   * Reversing here means the caller gets both and never has to think about it.
   *
   * `nextCursor` is the id of the oldest message on this page.
   */
  async listBySession(
    sessionId: string,
    limit: number,
    before: string | null,
  ): Promise<Page<Message>> {
    const rows = await this.db
      .select()
      .from(messages)
      .where(
        before === null
          ? eq(messages.sessionId, sessionId)
          : and(eq(messages.sessionId, sessionId), lt(messages.id, before)),
      )
      .orderBy(desc(messages.id))
      .limit(limit + 1);

    const page = toPage(rows, limit, (row) => row.id);

    return { data: page.data.toReversed().map(toDomain), nextCursor: page.nextCursor };
  }

  /** The tail of the conversation, chronological, for assembling model context. */
  async listRecent(sessionId: string, limit: number): Promise<Message[]> {
    const rows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.sessionId, sessionId))
      .orderBy(desc(messages.id))
      .limit(limit);

    return rows.toReversed().map(toDomain);
  }
}
