/**
 * Keyset cursors.
 *
 * A cursor is an opaque string standing for "the row the previous page ended
 * at". Encoding rather than exposing raw column values keeps the sort key an
 * implementation detail: changing how a collection is ordered does not change
 * the shape of the API.
 */

/**
 * Sessions are ordered by `(last_message_at DESC, id DESC)`. The timestamp
 * alone is not unique, so the cursor has to carry the id too — without the
 * tiebreaker, sessions sharing an instant straddle a page boundary and some are
 * silently dropped.
 */
export interface ActivityCursor {
  lastMessageAt: Date;
  id: string;
}

export function encodeActivityCursor(cursor: ActivityCursor): string {
  return Buffer.from(`${cursor.lastMessageAt.toISOString()}|${cursor.id}`).toString("base64url");
}

/** Returns null for anything unparseable, so a bad cursor yields the first page
 * rather than a 500. */
export function decodeActivityCursor(cursor: string): ActivityCursor | null {
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  const separator = decoded.lastIndexOf("|");
  if (separator === -1) {
    return null;
  }

  const lastMessageAt = new Date(decoded.slice(0, separator));
  const id = decoded.slice(separator + 1);
  if (Number.isNaN(lastMessageAt.getTime()) || id.length === 0) {
    return null;
  }

  return { lastMessageAt, id };
}

/**
 * Split a fetched batch into the page and its cursor.
 *
 * Reads `limit + 1` rows and returns at most `limit`: the presence of the extra
 * row is what tells us another page exists, without a second COUNT query and
 * without reporting a cursor for a final page that happened to be exactly full.
 */
export function toPage<T>(
  rows: T[],
  limit: number,
  cursorOf: (row: T) => string,
): { data: T[]; nextCursor: string | null } {
  if (rows.length <= limit) {
    return { data: rows, nextCursor: null };
  }

  const data = rows.slice(0, limit);
  const last = data.at(-1);

  return { data, nextCursor: last === undefined ? null : cursorOf(last) };
}
