/**
 * The vocabulary of the domain.
 *
 * These are the only shapes that cross the repository boundary. Repositories
 * translate database rows into them, so services and routes never see a
 * Drizzle row and the ORM stays replaceable.
 */

export type Role = "system" | "user" | "assistant";

export interface Session {
  id: string;
  /** Derived from the first user message; null until one arrives. */
  title: string | null;
  systemPrompt: string | null;
  model: string;
  createdAt: Date;
  /** Mutations of the session record itself, not conversation activity. */
  updatedAt: Date;
  /**
   * Conversation activity. The session list sorts on this. Defaults to the
   * creation time, so a session with no messages yet still has a defined
   * position — at the top, where a user just created it.
   */
  lastMessageAt: Date;
}

export interface Message {
  id: string;
  sessionId: string;
  role: Role;
  content: string;
  /** Which model produced this; set on assistant messages only. */
  model: string | null;
  createdAt: Date;
}

/**
 * One page of a keyset-paginated collection.
 *
 * `nextCursor` is the id to pass back to fetch the following page, or null at
 * the end of the collection. Keyset rather than offset: offset degrades
 * linearly with depth and skips or repeats rows when the underlying data
 * shifts between requests, which a message log being appended to does
 * constantly.
 */
export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}
