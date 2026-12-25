import { HttpError } from './errors.ts'

/**
 * Keyset pagination: "rows before this one", not "skip N rows". It stays fast on
 * deep pages, and new events arriving at the top don't shift or repeat rows.
 * The timestamp travels as text because a JS Date would drop its microseconds.
 */
export function decodeCursor(cursor: string | undefined): { at: string; id: string } | null {
  if (!cursor) return null
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|')
  if (!at || !id || Number.isNaN(Date.parse(at)) || !/^[0-9a-f-]{36}$/.test(id)) {
    throw new HttpError(400, 'invalid_cursor', 'Invalid cursor')
  }
  return { at, id }
}

/** Expects limit + 1 rows; the extra one only tells us whether another page exists. */
export function page<T extends { id: string; cursorAt: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit)
  const last = items.at(-1)
  return {
    items: items.map(({ cursorAt: _, ...item }) => item),
    nextCursor: rows.length > limit && last ? Buffer.from(`${last.cursorAt}|${last.id}`).toString('base64url') : null,
  }
}
