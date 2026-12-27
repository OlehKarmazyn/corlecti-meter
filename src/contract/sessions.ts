import type { SessionName } from "./session.js";

// `corlecti-meter/sessions@1`: the sessions of a period, as `meter query --by session --json` prints them. It stays on this Mac:
// no publisher reads it. Evolution is additive; a reader ignores fields it does not know.

export const SESSIONS_SCHEMA = "corlecti-meter/sessions@1";

export interface ListedSession extends SessionName {
  /** API-equivalent, to the cent, of its work inside the period; null when nothing of that has a price */
  cost_usd: number | null;
  /**
   * its part of the 5-hour limits whose windows have a reading, inside the period, to 0.1: an estimate. 100 is one whole
   * window, so it can be more. Null when nothing of it was measured
   */
  points: number | null;
  requests: number;
}

/** A session and everything it started from a program (`claude -p`), at every level. The fields of the root, the use of all. */
export interface ListedFamily extends ListedSession {
  /** every session of it with work in the period, the root included when it had some; the most cost first */
  sessions: ListedSession[];
}

export interface SessionsObject {
  schema: typeof SESSIONS_SCHEMA;
  generated_at: string;
  timezone: string;
  /** `start` and `end`: the first and the last local day, both included */
  period: { kind: string; start: string; end: string };
  /** `cost_usd` is the total of `meter query` for the period; the families add up to it */
  totals: { cost_usd: number | null; sessions: number };
  /** the most cost first */
  families: ListedFamily[];
}
