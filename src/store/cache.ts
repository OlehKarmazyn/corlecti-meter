import type { Reader } from "./sources.js";

// The one query of the notice about a cache that expires.

/**
 * The last request of a session's main thread, and the tokens of the one-hour cache it read and wrote. Which cache the
 * thread has is told by its last write: a request that only reads does not say. 0 tokens for the five-minute one; null: the
 * store has no request of the session.
 */
export function readCacheUse(
  reader: Reader,
  sessionId: string,
): { at: string; model: string; hourTokens: number } | null {
  const newest = (more: string) =>
    reader.db
      .prepare(
        `SELECT r.ts_utc AS at, m.text AS model, r.cache_read AS cache_read, r.cache_w5m AS w5m, r.cache_w1h AS w1h
         FROM request_rows r JOIN texts m ON m.id = r.model_text
         WHERE r.session_text = (SELECT id FROM texts WHERE text = ?) AND r.agent_text IS NULL ${more}
         ORDER BY r.ts_utc DESC, r.id DESC LIMIT 1`,
      )
      .get(sessionId);
  const last = newest("");
  if (last === undefined) return null;
  const write = newest("AND (r.cache_w5m > 0 OR r.cache_w1h > 0)");
  const hour = write !== undefined && Number(write.w5m) === 0;
  return {
    at: String(last.at),
    model: String(last.model),
    hourTokens: hour ? Number(last.cache_read) + Number(last.w1h) : 0,
  };
}
