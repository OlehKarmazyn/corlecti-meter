import type { SegmentReading } from "./limits.js";
import type { TokenSums } from "./pricing.js";
import type { Reader } from "./sources.js";

// The read queries of `meter window`: the readings of the 5-hour limit, and what the sessions sent in each minute of a window.

export interface FiveHourReading extends SegmentReading {
  resetsAt: string;
}

/** Every reading of the 5-hour limit that names its reset, oldest first; none on a store without the limits. */
export function readFiveHourReadings(reader: Reader): FiveHourReading[] {
  const columns = reader.db.prepare("PRAGMA table_info(limit_snapshots)").all();
  if (columns.length === 0) return [];
  const source = columns.some((column) => column.name === "source") ? "source" : "NULL AS source";
  return reader.db
    .prepare(
      `SELECT fetched_at, utilization, resets_at, ${source} FROM limit_snapshots
       WHERE window = 'five_hour' AND resets_at IS NOT NULL ORDER BY fetched_at`,
    )
    .all()
    .map((row) => ({
      at: String(row.fetched_at),
      pct: Number(row.utilization),
      source: row.source === "statusline" || row.source === "manual" ? row.source : "oauth",
      resetsAt: String(row.resets_at),
    }));
}

/** What one session sent in one minute with one model, its main thread and its sub-agents apart. */
export interface MinuteUse extends TokenSums {
  sessionId: string;
  projectRoot: string | null;
  model: string;
  /** ISO start of the minute */
  minute: string;
  subagent: boolean;
  requests: number;
}

/** The requests of `[from, to)` folded to minutes, oldest first. */
export function readMinuteUse(reader: Reader, from: string, to: string): MinuteUse[] {
  return reader.db
    .prepare(
      `SELECT session_id, project_root, model, substr(ts_utc, 1, 16) AS minute, agent_id IS NOT NULL AS subagent,
         count(*) AS requests, sum(input) AS input, sum(output) AS output, sum(cache_read) AS cache_read,
         sum(cache_w5m) AS cache_w5m, sum(cache_w1h) AS cache_w1h
       FROM requests WHERE ts_utc >= ? AND ts_utc < ?
       GROUP BY session_id, project_root, model, minute, subagent ORDER BY minute, session_id, model, subagent`,
    )
    .all(from, to)
    .map((r) => ({
      sessionId: String(r.session_id),
      projectRoot: r.project_root === null ? null : String(r.project_root),
      model: String(r.model),
      minute: `${String(r.minute)}:00.000Z`,
      subagent: Number(r.subagent) === 1,
      requests: Number(r.requests),
      input: Number(r.input),
      output: Number(r.output),
      cacheRead: Number(r.cache_read),
      cacheW5m: Number(r.cache_w5m),
      cacheW1h: Number(r.cache_w1h),
    }));
}

/** Where and when a session began. */
export interface SessionHead {
  startedAt: string | null;
  projectRoot: string | null;
}

/** The heads of the sessions among `ids` that the store holds. */
export function readSessionHeads(reader: Reader, ids: readonly string[]): Map<string, SessionHead> {
  const statement = reader.db.prepare(
    "SELECT first_ts, project_root FROM sessions WHERE session_id = ? ORDER BY first_ts LIMIT 1",
  );
  const heads = new Map<string, SessionHead>();
  for (const id of ids) {
    const row = statement.get(id);
    if (row === undefined) continue;
    heads.set(id, {
      startedAt: row.first_ts === null ? null : String(row.first_ts),
      projectRoot: row.project_root === null ? null : String(row.project_root),
    });
  }
  return heads;
}
