import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";

import type { Database } from "../db/client.js";
import { sessions } from "../db/schema.js";
import type { Page, Session } from "../domain/types.js";
import { decodeActivityCursor, encodeActivityCursor, toPage } from "./cursor.js";

export interface CreateSessionInput {
  title?: string;
  systemPrompt?: string;
  model: string;
}

type SessionRow = typeof sessions.$inferSelect;

function toDomain(row: SessionRow): Session {
  return {
    id: row.id,
    title: row.title,
    systemPrompt: row.systemPrompt,
    model: row.model,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastMessageAt: row.lastMessageAt,
  };
}

/**
 * All SQL touching `sessions`.
 *
 * Returns domain types rather than Drizzle rows so that services and routes
 * never see the persistence shape, and swapping the ORM stays a change
 * confined to this layer.
 */
export class SessionRepository {
  constructor(private readonly db: Database) {}

  async create(input: CreateSessionInput): Promise<Session> {
    const [row] = await this.db
      .insert(sessions)
      .values({
        id: uuidv7(),
        title: input.title ?? null,
        systemPrompt: input.systemPrompt ?? null,
        model: input.model,
      })
      .returning();

    if (row === undefined) {
      throw new Error("Insert returned no row.");
    }
    return toDomain(row);
  }

  async findById(id: string): Promise<Session | null> {
    const [row] = await this.db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
    return row === undefined ? null : toDomain(row);
  }

  /**
   * One page of sessions, most recently active first.
   *
   * The `(last_message_at, id) < (cursor…)` row comparison is exactly the
   * inverse of the `DESC, DESC` ordering, and matches `sessions_activity_idx`,
   * so paging deep into the list costs the same as paging into the front of it.
   */
  async list(limit: number, cursor: string | null): Promise<Page<Session>> {
    const decoded = cursor === null ? null : decodeActivityCursor(cursor);

    const rows = await this.db
      .select()
      .from(sessions)
      .where(
        decoded === null
          ? undefined
          : or(
              lt(sessions.lastMessageAt, decoded.lastMessageAt),
              and(eq(sessions.lastMessageAt, decoded.lastMessageAt), lt(sessions.id, decoded.id)),
            ),
      )
      .orderBy(desc(sessions.lastMessageAt), desc(sessions.id))
      .limit(limit + 1);

    const page = toPage(rows, limit, (row) =>
      encodeActivityCursor({ lastMessageAt: row.lastMessageAt, id: row.id }),
    );

    return { data: page.data.map(toDomain), nextCursor: page.nextCursor };
  }

  /** Returns false when nothing matched, so the route can answer 404 without a
   * preceding SELECT. Messages go with it via ON DELETE CASCADE. */
  async delete(id: string): Promise<boolean> {
    const deleted = await this.db.delete(sessions).where(eq(sessions.id, id)).returning({
      id: sessions.id,
    });
    return deleted.length > 0;
  }

  /**
   * Record that the conversation moved, and name it if it has no name yet.
   *
   * One statement rather than two: this sits on the hot path of every message
   * sent. `COALESCE` means passing a title is a suggestion, not an
   * overwrite — a title the user chose always wins.
   *
   * Deliberately does not touch `updated_at`, which tracks edits to the session
   * record itself. Renaming a session should not reorder the list, and chatting
   * in one should not look like an edit.
   */
  async markActivity(id: string, at: Date, titleIfUnset: string | null): Promise<void> {
    await this.db
      .update(sessions)
      .set({
        lastMessageAt: at,
        title: sql`COALESCE(${sessions.title}, ${titleIfUnset})`,
      })
      .where(eq(sessions.id, id));
  }
}
