import { getMeta, type Store, setMeta } from "./index.js";
import type { Reader } from "./sources.js";
import { buildSummary, compareSummary } from "./summary.js";

// The summary is written with the requests it is made of, so it is right. That is still looked at: a full sync compares the two
// once a week and builds it again when they differ, `meter doctor` compares each time, `meter ingest --rebuild-summary` does it
// on request.

const CHECKED_KEY = "summary_checked_at";
const MENDED_KEY = "summary_mended";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** What a weekly look found wrong, and when. */
export interface SummaryMended {
  at: string;
  rows: number;
}

function write<T>(store: Store, work: () => T): T {
  store.db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    store.db.exec("COMMIT");
    return result;
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }
}

/** Builds the summary again, whether it was right or not; how many rows differed before. */
export function rebuildSummary(store: Store, now: string): number {
  return write(store, () => {
    const rows = compareSummary(store.db);
    buildSummary(store.db);
    setMeta(store, CHECKED_KEY, now);
    return rows;
  });
}

/**
 * The weekly look of a full sync: nothing within a week of the last one, else the rows that differed (0: it is right). Rows that
 * differ are built again, and `meter doctor` says so for a week.
 */
export function weeklySummaryCheck(store: Store, now: string): number {
  const last = getMeta(store, CHECKED_KEY);
  const age = last === null ? Number.NaN : Date.parse(now) - Date.parse(last);
  if (age >= 0 && age < WEEK_MS) return 0;
  return write(store, () => {
    const rows = compareSummary(store.db);
    if (rows !== 0) {
      buildSummary(store.db);
      setMeta(store, MENDED_KEY, JSON.stringify({ at: now, rows } satisfies SummaryMended));
    }
    setMeta(store, CHECKED_KEY, now);
    return rows;
  });
}

/** The last mending of the weekly look, when it was within a week of `now`; else null. */
export function readSummaryMended(reader: Reader, now: string): SummaryMended | null {
  const value = getMeta(reader, MENDED_KEY);
  if (value === null) return null;
  const { at, rows } = JSON.parse(value) as SummaryMended;
  return Date.parse(now) - Date.parse(at) < WEEK_MS ? { at, rows } : null;
}
